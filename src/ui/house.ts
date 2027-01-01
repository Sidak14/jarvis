import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono, type Context } from "hono";
import { dashboardAccess } from "../access";
import { EmptyState, PageLayout } from "./components";
import { h } from "./html";

// The 3D walk-through of the house. Its files live outside this repo (they come from a private floor plan), so they are never
// committed. Behind dashboardAccess like every other dashboard page.
export const HOUSE_DIR = path.join(os.homedir(), "home3d", "web", "public");
// A second house, only ever shown at its own public link.
export const RIJUL_HOUSE_DIR = path.join(os.homedir(), "home3d", "house2", "web", "public");

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".webp": "image/webp",
  ".glb": "model/gltf-binary",
  ".mp4": "video/mp4",
};

export const houseReady = (dir = HOUSE_DIR): boolean => fs.existsSync(path.join(dir, "index.html"));

export const filmReady = (dir = HOUSE_DIR): boolean => fs.existsSync(path.join(dir, "film.mp4"));

export function housePage(now: Date, ready: boolean, film = false): string {
  const body = ready
    ? h`<iframe id="house-view" src="/house/view/" title="3D walk-through of the house" allow="fullscreen" allowfullscreen style="display:block;width:100%;height:min(74vh,820px);min-height:420px;border:0;border-radius:16px;background:#1d1915"></iframe>
      <p class="note"><a href="/house/view/" target="_blank" rel="noopener">Open it on its own</a> for more room, especially on a phone. White rings on the floor mark the 360° photos.</p>
      ${film ? h`<h2>Film</h2><video id="house-film" src="/house/view/film.mp4" controls playsinline preload="metadata" style="display:block;width:100%;max-height:74vh;border-radius:16px;background:#1d1915"></video>` : ""}`
    : EmptyState("The walk-through files are not on this computer yet");
  return PageLayout({ title: "House", active: "house", subtitle: "Walk through both floors", body, now });
}

/** One file of the walk-through. `rest` is the still-encoded path below the folder; "" is the page itself. */
async function sendFile(c: Context, dir: string, rest: string): Promise<Response> {
  let name: string;
  try {
    name = decodeURIComponent(rest) || "index.html";
  } catch {
    return c.text("Not found", 404);
  }
  const type = TYPES[path.extname(name)];
  // Plain names only: no "..", no hidden files, nothing outside the folder.
  if (!type || !/^[\w-]+(\.[\w-]+)*(\/[\w-]+(\.[\w-]+)*)*$/.test(name)) return c.text("Not found", 404);
  const plain = path.join(dir, name);
  const zipped = /\bgzip\b/.test(c.req.header("accept-encoding") ?? "") && fs.existsSync(`${plain}.gz`);
  const file = zipped ? `${plain}.gz` : plain;
  const stat = await fs.promises.stat(file).catch(() => null);
  if (!stat?.isFile()) return c.text("Not found", 404);
  const etag = `"${stat.size}-${Math.round(stat.mtimeMs)}"`;
  const headers: Record<string, string> = { "Content-Type": type, "Cache-Control": "private, no-cache", ETag: etag, Vary: "Accept-Encoding", "X-Content-Type-Options": "nosniff" };
  if (c.req.header("if-none-match") === etag) return c.body(null, 304, headers);
  if (zipped) headers["Content-Encoding"] = "gzip";
  // Phones only play video from a server that can send part of a file.
  if (type === "video/mp4") {
    headers["Accept-Ranges"] = "bytes";
    const m = /^bytes=(\d*)-(\d*)$/.exec(c.req.header("range") ?? "");
    if (m && (m[1] || m[2])) {
      const from = m[1] ? Number(m[1]) : Math.max(0, stat.size - Number(m[2]));
      const to = m[1] && m[2] ? Math.min(Number(m[2]), stat.size - 1) : stat.size - 1;
      if (from > to) return c.body(null, 416, { ...headers, "Content-Range": `bytes */${stat.size}` });
      const part = (await fs.promises.readFile(file)).subarray(from, to + 1);
      return c.body(new Uint8Array(part), 206, { ...headers, "Content-Range": `bytes ${from}-${to}/${stat.size}` });
    }
  }
  return c.body(new Uint8Array(await fs.promises.readFile(file)), 200, headers);
}

export function createHouseRoutes(dir = HOUSE_DIR): Hono {
  const app = new Hono();
  app.use("*", dashboardAccess);
  app.get("/", (c) => c.html(housePage(new Date(), houseReady(dir), filmReady(dir))));
  app.get("/view", (c) => c.redirect("/house/view/"));
  app.get("/view/*", (c) => sendFile(c, dir, new URL(c.req.url).pathname.replace(/^.*?\/view\//, "")));
  return app;
}

/** A walk-through for anyone with the link, no login, served at `base`. Only its own files, read-only, and never the film. */
export function createPublicHouseRoutes(dir = HOUSE_DIR, base = "/bypass/house"): Hono {
  const app = new Hono();
  app.get("/*", async (c) => {
    c.header("X-Robots-Tag", "noindex, nofollow");
    const { pathname } = new URL(c.req.url);
    if (!pathname.startsWith(`${base}/`)) return c.redirect(`${base}/`); // the page's own links are relative, so it needs the slash
    const rest = pathname.slice(base.length + 1);
    if (/\.mp4$|%/i.test(rest)) return c.text("Not found", 404);
    return sendFile(c, dir, rest);
  });
  return app;
}
