import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { getCookie, setCookie } from "hono/cookie";
import { config, ROOT } from "../config";
import { esc } from "../html";
import { sameSite } from "../ui/settings";

// /bypass/timeline: the birthday photo timeline, for friends. It is NOT behind the dashboard login. It asks for one shared
// password (TIMELINE_PASSWORD in .env) and remembers it in a signed cookie for 30 days. Without TIMELINE_PASSWORD it is off (404).
// The page and its media are in data/timeline/ (not in git): index.html, data.js, other.js (photos left off the timeline), thumbs/NNN.jpg, view/NNN.jpg|mp4

const DIR = path.join(ROOT, "data", "timeline");
const BASE = "/bypass/timeline";
const COOKIE = "timeline_session";
const DAYS_30 = 30 * 24 * 3600;

export const timelineRoutes = new Hono();

const sha = (s: string) => createHash("sha256").update(s).digest();
const sameText = (a: string, b: string) => timingSafeEqual(sha(a), sha(b));

/** The cookie is "<expiry>.<signature>"; changing the password logs everyone out. */
const sign = (expires: number): string => createHmac("sha256", `${config.TIMELINE_PASSWORD}|${config.WEBHOOK_SECRET}`).update(`timeline ${expires}`).digest("hex");
function loggedIn(c: Context): boolean {
  const [expires, signature] = (getCookie(c, COOKIE) ?? "").split(".");
  return Boolean(config.TIMELINE_PASSWORD && expires && signature && Number(expires) > Date.now() / 1000 && sameText(signature, sign(Number(expires))));
}

// Wrong guesses are limited to 10 per 10 minutes per visitor.
const wrong = new Map<string, number[]>();
function tooManyWrong(visitor: string): boolean {
  const since = Date.now() - 10 * 60_000;
  const mine = (wrong.get(visitor) ?? []).filter((t) => t > since);
  mine.push(Date.now());
  wrong.set(visitor, mine);
  return mine.length > 10;
}

const loginPage = (error: string): string => `<!doctype html><html lang="en-AU"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex, nofollow"><title>The birthday weekend</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;font:16px -apple-system,system-ui,sans-serif;background:#0D0A12;color:#F5EFE6}form{width:min(340px,90vw);display:flex;flex-direction:column;gap:12px;text-align:center}h1{margin:0 0 6px;font:400 34px Georgia,serif}h1 em{color:#FFB547}input,button{font:inherit;padding:12px;border-radius:12px}input{background:#17121F;color:#F5EFE6;border:1px solid #2A2234}button{background:#FFB547;color:#1A1206;border:0;font-weight:600;cursor:pointer}p{color:#FF8A80;margin:0;min-height:1.2em}</style></head>
<body><form method="post" action="${BASE}/login"><h1>The birthday weekend, <em>frame by frame</em></h1><input type="password" name="password" placeholder="Password" aria-label="Password" autocomplete="current-password" autofocus required><button type="submit">Let me in</button><p role="alert">${esc(error)}</p></form></body></html>`;

timelineRoutes.get("/", (c) => {
  if (!config.TIMELINE_PASSWORD) return c.text("Not found", 404);
  c.header("Cache-Control", "no-store");
  if (!loggedIn(c)) return c.html(loginPage(""));
  const file = path.join(DIR, "index.html");
  if (!fs.existsSync(file)) return c.text("Not found", 404);
  // The page uses relative addresses (data.js, thumbs/...), so point them at /files/.
  return c.html(fs.readFileSync(file, "utf8").replace("<head>", `<head>\n<base href="${BASE}/files/">`));
});

timelineRoutes.post("/login", bodyLimit({ maxSize: 2048 }), async (c) => {
  if (!config.TIMELINE_PASSWORD) return c.text("Not found", 404);
  if (!sameSite({ origin: c.req.header("origin"), host: c.req.header("host"), secFetchSite: c.req.header("sec-fetch-site") })) return c.text("Forbidden", 403);
  const form = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
  const guess = typeof form.password === "string" ? form.password : "";
  if (!sameText(guess, config.TIMELINE_PASSWORD)) {
    if (tooManyWrong(c.req.header("cf-connecting-ip") ?? "local")) return c.html(loginPage("Too many tries. Wait a few minutes."), 429);
    return c.html(loginPage("Wrong password."), 401);
  }
  const expires = Math.floor(Date.now() / 1000) + DAYS_30;
  const secure = c.req.header("host") === config.PUBLIC_HOST;
  setCookie(c, COOKIE, `${expires}.${sign(expires)}`, { path: BASE, httpOnly: true, sameSite: "Lax", secure, maxAge: DAYS_30 });
  return c.redirect(BASE, 303);
});

const TYPES: Record<string, string> = {
  ".js": "text/javascript; charset=utf-8",
  ".jpg": "image/jpeg",
  ".mp4": "video/mp4",
};

/** Sends one file to a logged-in visitor, honouring a Range header (Safari will not play video without it). */
function send(c: Context, name: string) {
  if (!loggedIn(c)) return c.text("Please log in.", 401);
  const file = path.join(DIR, name);
  if (!fs.existsSync(file)) return c.text("Not found", 404);
  const size = fs.statSync(file).size;
  const headers: Record<string, string> = {
    "Content-Type": TYPES[path.extname(file)],
    // "private" stops Cloudflare keeping a copy that it would hand to someone without the password.
    "Cache-Control": file.endsWith(".js") ? "private, no-cache" : "private, max-age=3600",
    "Accept-Ranges": "bytes",
    "X-Content-Type-Options": "nosniff",
  };
  let start = 0;
  let end = size - 1;
  let status = 200;
  const range = /^bytes=(\d*)-(\d*)$/.exec(c.req.header("range") ?? "");
  if (range && (range[1] || range[2])) {
    if (range[1]) {
      start = Number(range[1]);
      if (range[2]) end = Math.min(Number(range[2]), size - 1);
    } else start = Math.max(0, size - Number(range[2]));
    if (start > end) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
    status = 206;
    headers["Content-Range"] = `bytes ${start}-${end}/${size}`;
  }
  headers["Content-Length"] = String(end - start + 1);
  const body = Readable.toWeb(fs.createReadStream(file, { start, end })) as ReadableStream;
  return new Response(body, { status, headers });
}

// Only these exact names can be asked for.
timelineRoutes.get("/files/:file{(data|other)\\.js}", (c) => send(c, c.req.param("file")));
timelineRoutes.get("/files/:dir{(thumbs|view)}/:file{\\d{3}\\.(jpg|mp4)}", (c) => send(c, path.join(c.req.param("dir"), c.req.param("file"))));
