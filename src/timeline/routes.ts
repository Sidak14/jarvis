import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { Hono, type Context } from "hono";
import { dashboardAccess } from "../access";
import { ROOT } from "../config";
import { PageLayout } from "../ui/components";
import { h, raw } from "../ui/html";

// The birthday photo timeline. A self-contained page plus its media, all in data/timeline/ (not in git):
//   index.html, data.js, thumbs/NNN.jpg, view/NNN.jpg|mp4
// Same access rules as the other dashboards.

const DIR = path.join(ROOT, "data", "timeline");

export const timelineRoutes = new Hono();

timelineRoutes.get("/", dashboardAccess, (c) =>
  c.html(
    PageLayout({
      title: "Timeline",
      active: "timeline",
      now: new Date(),
      bare: true,
      body: h`${raw(`<iframe src="/timeline/files/index.html" title="Photo timeline" allow="fullscreen; autoplay" style="width:100%;height:calc(100vh - 110px);min-height:520px;border:0;border-radius:8px;background:#111"></iframe>`)}`,
    }),
  ),
);

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".jpg": "image/jpeg",
  ".mp4": "video/mp4",
};

/** Sends one file, honouring a Range header (Safari will not play video without it). */
function send(c: Context, name: string) {
  const file = path.join(DIR, name);
  if (!fs.existsSync(file)) return c.text("Not found", 404);
  const size = fs.statSync(file).size;
  const headers: Record<string, string> = {
    "Content-Type": TYPES[path.extname(file)],
    "Cache-Control": /\.(html|js)$/.test(file) ? "private, no-cache" : "private, max-age=3600",
    "Accept-Ranges": "bytes",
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
timelineRoutes.get("/files/:file{(index\\.html|data\\.js)}", dashboardAccess, (c) => send(c, c.req.param("file")));
timelineRoutes.get("/files/:dir{(thumbs|view)}/:file{\\d{3}\\.(jpg|mp4)}", dashboardAccess, (c) =>
  send(c, path.join(c.req.param("dir"), c.req.param("file"))),
);
