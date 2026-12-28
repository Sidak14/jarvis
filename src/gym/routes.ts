import fs from "node:fs";
import path from "node:path";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { db } from "../db";
import { sameSite } from "../ui/settings";
import { addMember, closedReason, logPr, logWorkout, react, removeItem, restoreItem } from "./gym";
import { gymPage } from "./page";
import { MAX_PHOTO_BYTES, PHOTO_DIR, isPhotoFile, savePhoto } from "./photos";

// The page and photos are public. Changes are same-site only and rate limited per visitor.
export const gymRoutes = new Hono();
const BASE = "/bypass/gym-challenge";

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

/** For a write: answers with an error and returns it, or returns null when the request may go ahead. */
function refuseWrite(c: Context, photo = false): Response | null {
  if (!sameSite({ origin: c.req.header("origin"), host: c.req.header("host"), secFetchSite: c.req.header("sec-fetch-site") })) return c.text("Forbidden", 403);
  if (tooMany(visitor(c), 60, photo, 10)) return c.json({ ok: false, error: "Slow down a little, then try again." }, 429);
  const closed = closedReason(new Date());
  if (closed) return c.json({ ok: false, error: closed }, 400);
  return null;
}

gymRoutes.get("/", (c) => {
  c.header("Cache-Control", "no-store");
  return c.html(gymPage(db, new Date(), BASE));
});

gymRoutes.get("/photo/:file", (c) => {
  const file = c.req.param("file");
  if (!isPhotoFile(file) || !fs.existsSync(path.join(PHOTO_DIR, file))) return c.text("Not found", 404);
  c.header("X-Robots-Tag", "noindex");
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
  return c.json(result, result.ok ? 200 : 400);
});

// Everything else is a small JSON request.
gymRoutes.post("/api/:action", bodyLimit({ maxSize: 4096 }), async (c) => {
  const no = refuseWrite(c);
  if (no) return no;
  const b = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  const now = new Date();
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
  return c.json(result, result.ok ? 200 : 400);
});
