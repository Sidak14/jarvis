import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { getCookie, setCookie } from "hono/cookie";
import { config } from "../config";
import { db } from "../db";
import { esc } from "../html";
import { sameSite } from "../ui/settings";
import { addMember, closedReason, flagVisitor, isFlagged, logPr, logWorkout, prankGate, prankNeeds, react, removeItem, restoreItem } from "./gym";
import { gymPage } from "./page";
import { MAX_PHOTO_BYTES, PHOTO_DIR, isPhotoFile, savePhoto } from "./photos";

// /bypass/gym-challenge: a page for friends. It is NOT behind the dashboard login (they have no account). Instead it asks for one shared
// password (GYM_PASSWORD in .env) and remembers it in a signed cookie for 30 days. Without GYM_PASSWORD the page is off (404).
// Writes are same-site only and rate limited per visitor. Cloudflare Access must let this path through (see README).

export const gymRoutes = new Hono();
const BASE = "/bypass/gym-challenge";
const COOKIE = "gym_session";
const DAYS_30 = 30 * 24 * 3600;

const sha = (s: string) => createHash("sha256").update(s).digest();
const sameText = (a: string, b: string) => timingSafeEqual(sha(a), sha(b)); // hashed first, so lengths match and nothing leaks

/** The cookie is "<expiry>.<signature>"; the signature changes if the password changes, so changing it logs everyone out. */
const sign = (expires: number): string => createHmac("sha256", `${config.GYM_PASSWORD}|${config.WEBHOOK_SECRET}`).update(`gym ${expires}`).digest("hex");
const makeToken = (): string => { const expires = Math.floor(Date.now() / 1000) + DAYS_30; return `${expires}.${sign(expires)}`; };
function loggedIn(c: Context): boolean {
  const [expires, signature] = (getCookie(c, COOKIE) ?? "").split(".");
  return Boolean(config.GYM_PASSWORD && expires && signature && Number(expires) > Date.now() / 1000 && sameText(signature, sign(Number(expires))));
}

// Recent attempts per visitor (key "login:<ip>" for wrong passwords, otherwise the ip for changes).
const recent = new Map<string, { at: number; photo: boolean }[]>();
function tooMany(key: string, limit: number, photo = false, photoLimit = Infinity): boolean {
  const since = Date.now() - 10 * 60_000;
  const mine = (recent.get(key) ?? []).filter((r) => r.at > since);
  const over = mine.length >= limit || (photo && mine.filter((r) => r.photo).length >= photoLimit);
  if (!over) mine.push({ at: Date.now(), photo });
  recent.set(key, mine);
  return over;
}
const visitor = (c: Context) => c.req.header("cf-connecting-ip") ?? "local";

/** For a signed-in write: answers with an error and returns it, or returns null when the request may go ahead. */
function refuseWrite(c: Context, photo = false): Response | null {
  if (!config.GYM_PASSWORD) return c.text("Not found", 404);
  if (!loggedIn(c)) return c.json({ ok: false, error: "Please log in again." }, 401);
  if (!sameSite({ origin: c.req.header("origin"), host: c.req.header("host"), secFetchSite: c.req.header("sec-fetch-site") })) return c.text("Forbidden", 403);
  if (tooMany(visitor(c), 60, photo, 10)) return c.json({ ok: false, error: "Slow down a little, then try again." }, 429);
  const closed = closedReason(new Date());
  if (closed) return c.json({ ok: false, error: closed }, 400);
  return null;
}

const loginPage = (error: string): string => `<!doctype html><html lang="en-AU"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark"><meta name="robots" content="noindex, nofollow"><title>Gym Challenge</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;font:16px -apple-system,system-ui,sans-serif;background:#f6f7f9;color:#16181d}@media(prefers-color-scheme:dark){body{background:#0f1115;color:#eceef2}input{background:#0f1115;color:#eceef2;border-color:#2a2f3a}}
form{width:min(340px,90vw);display:flex;flex-direction:column;gap:10px;text-align:center}h1{margin:0 0 6px}input,button{font:inherit;padding:11px;border-radius:9px;border:1px solid #ccd;}button{background:#2563eb;color:#fff;border:0;font-weight:600;cursor:pointer}.err{color:#c2261f;margin:0;min-height:1.2em}</style></head>
<body><form method="post" action="${BASE}/login"><h1>🏋️ Gym Challenge</h1><input type="password" name="password" placeholder="Password" aria-label="Password" autocomplete="current-password" autofocus required><button type="submit">Let me in</button><p class="err" role="alert">${esc(error)}</p></form></body></html>`;

gymRoutes.get("/", (c) => {
  if (!config.GYM_PASSWORD) return c.text("Not found", 404);
  c.header("Cache-Control", "no-store");
  return loggedIn(c) ? c.html(gymPage(db, new Date(), BASE, isFlagged(db, visitor(c)))) : c.html(loginPage(""));
});

gymRoutes.post("/login", bodyLimit({ maxSize: 2048 }), async (c) => {
  if (!config.GYM_PASSWORD) return c.text("Not found", 404);
  if (!sameSite({ origin: c.req.header("origin"), host: c.req.header("host"), secFetchSite: c.req.header("sec-fetch-site") })) return c.text("Forbidden", 403);
  const form = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
  const guess = typeof form.password === "string" ? form.password : "";
  if (!sameText(guess, config.GYM_PASSWORD)) {
    // Only wrong guesses count: 10 per 10 minutes per visitor.
    if (tooMany(`login:${visitor(c)}`, 10)) return c.html(loginPage("Too many tries. Wait a few minutes."), 429);
    return c.html(loginPage("Wrong password."), 401);
  }
  const secure = c.req.header("host") === config.PUBLIC_HOST;
  setCookie(c, COOKIE, makeToken(), { path: BASE, httpOnly: true, sameSite: "Lax", secure, maxAge: DAYS_30 });
  return c.redirect(BASE, 303);
});

gymRoutes.get("/photo/:file", (c) => {
  if (!config.GYM_PASSWORD) return c.text("Not found", 404);
  if (!loggedIn(c)) return c.text("Please log in.", 401);
  const file = c.req.param("file");
  if (!isPhotoFile(file) || !fs.existsSync(path.join(PHOTO_DIR, file))) return c.text("Not found", 404);
  c.header("Content-Type", "image/jpeg");
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Cache-Control", "private, max-age=86400");
  return c.body(fs.readFileSync(path.join(PHOTO_DIR, file)));
});

// A workout, with an optional photo (multipart form).
gymRoutes.post("/log", bodyLimit({ maxSize: MAX_PHOTO_BYTES + 100_000, onError: (c) => c.json({ ok: false, error: "That photo is too big (12 MB max)." }, 413) }), async (c) => {
  const form = await c.req.parseBody().catch(() => null);
  const file = form?.photo;
  const no = refuseWrite(c, file instanceof File);
  if (no) return no;
  if (!form) return c.json({ ok: false, error: "Bad request." }, 400);
  const now = new Date();
  flagVisitor(db, visitor(c), Number(form.memberId), now); // pressing Log workout as Saju or Nav marks this address
  const needs = prankNeeds(db, Number(form.memberId), form.note, file instanceof File && file.size > 0, now);
  if (needs) return c.json({ ok: false, error: needs }, 400);
  const gate = prankGate(db, Number(form.memberId), "workout", now);
  if (gate?.block) return c.json({ ok: false, error: gate.text, modal: true }, 400);
  let photo: { file: string; kind: unknown } | undefined;
  if (file instanceof File && file.size > 0) {
    try {
      photo = { file: await savePhoto(Buffer.from(await file.arrayBuffer())), kind: form.kind };
    } catch (e) {
      return c.json({ ok: false, error: (e as Error).message }, 400);
    }
  }
  const result = logWorkout(db, { memberId: Number(form.memberId), day: form.day, note: form.note, photo }, new Date());
  if (!result.ok && photo) fs.rmSync(path.join(PHOTO_DIR, photo.file), { force: true });
  return c.json(result.ok && gate ? { ...result, prank: gate.text } : result, result.ok ? 200 : 400);
});

// Everything else is a small JSON request.
gymRoutes.post("/api/:action", bodyLimit({ maxSize: 4096 }), async (c) => {
  const no = refuseWrite(c);
  if (no) return no;
  const b = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  const now = new Date();
  if (c.req.param("action") === "lift") flagVisitor(db, visitor(c), b.memberId, now);
  const gate = c.req.param("action") === "lift" ? prankGate(db, b.memberId, "pr", now) : null;
  if (gate?.block) return c.json({ ok: false, error: gate.text, modal: true }, 400);
  const result = (() => {
    switch (c.req.param("action")) {
      case "add-member": return addMember(db, b.name, now);
      case "lift": return logPr(db, { memberId: b.memberId, exercise: b.exercise, weight: b.weight, reps: b.reps }, now);
      case "react": return react(db, b.id, b.emoji);
      case "remove": return removeItem(db, b.kind, b.id, now);
      case "restore": return restoreItem(db, b.kind, b.id, now);
      default: return { ok: false as const, error: "Unknown action." };
    }
  })();
  return c.json(result.ok && gate ? { ...result, prank: gate.text } : result, result.ok ? 200 : 400);
});
