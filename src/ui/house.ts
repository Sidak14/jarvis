import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { dashboardAccess } from "../access";
import { EmptyState, PageLayout } from "./components";
import { h } from "./html";

// The 3D walk-through of the house. Its files live outside this repo (they come from a private floor plan), so they are never
// committed. Behind dashboardAccess like every other dashboard page.
export const HOUSE_DIR = path.join(os.homedir(), "home3d", "web", "public");

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".webp": "image/webp",
  ".glb": "model/gltf-binary",
};

export const houseReady = (dir = HOUSE_DIR): boolean => fs.existsSync(path.join(dir, "index.html"));

export function housePage(now: Date, ready: boolean): string {
  const body = ready
    ? h`<iframe id="house-view" src="/house/view/" title="3D walk-through of the house" allow="fullscreen" allowfullscreen style="display:block;width:100%;height:min(74vh,820px);min-height:420px;border:0;border-radius:16px;background:#1d1915"></iframe>
      <p class="note"><a href="/house/view/" target="_blank" rel="noopener">Open it on its own</a> for more room, especially on a phone.</p>`
    : EmptyState("The walk-through files are not on this computer yet");
  return PageLayout({ title: "House", active: "house", subtitle: "Kitchen, dining and living", body, now });
}

export function createHouseRoutes(dir = HOUSE_DIR): Hono {
  const app = new Hono();
  app.use("*", dashboardAccess);
  app.get("/", (c) => c.html(housePage(new Date(), houseReady(dir))));
  app.get("/view", (c) => c.redirect("/house/view/"));
  app.get("/view/*", async (c) => {
    let name: string;
    try {
      name = decodeURIComponent(new URL(c.req.url).pathname.replace(/^.*?\/view\//, "")) || "index.html";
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
    return c.body(new Uint8Array(await fs.promises.readFile(file)), 200, headers);
  });
  return app;
}
