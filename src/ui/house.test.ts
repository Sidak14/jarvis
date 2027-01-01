import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { gzipSync } from "node:zlib";
import { Hono } from "hono";
import { config } from "../config";
import { createHouseRoutes, createPublicHouseRoutes, housePage } from "./house";

const base = fs.mkdtempSync(path.join(os.tmpdir(), "house-"));
const dir = path.join(base, "public");
fs.mkdirSync(path.join(dir, "tex"), { recursive: true });
fs.writeFileSync(path.join(dir, "index.html"), "<p>walk</p>");
fs.writeFileSync(path.join(dir, "room.glb"), "model");
fs.writeFileSync(path.join(dir, "room.glb.gz"), gzipSync("model"));
fs.writeFileSync(path.join(dir, "tex", "a.webp"), "img");
fs.writeFileSync(path.join(dir, "film.mp4"), "0123456789");
fs.writeFileSync(path.join(base, "secret.json"), "secret");
after(() => fs.rmSync(base, { recursive: true, force: true }));

const dir2 = path.join(base, "second");
fs.mkdirSync(dir2);
fs.writeFileSync(path.join(dir2, "index.html"), "<p>second</p>");
fs.writeFileSync(path.join(dir2, "film.mp4"), "no");

const app = new Hono()
  .route("/house", createHouseRoutes(dir))
  .route("/bypass/house", createPublicHouseRoutes(dir))
  .route("/bypass/rijul-house", createPublicHouseRoutes(dir2, "/bypass/rijul-house"));
const local = { host: `127.0.0.1:${config.PORT}` };
const get = (p: string, headers: Record<string, string> = local) => app.request(`http://127.0.0.1:${config.PORT}${p}`, { headers });

describe("house walk-through", () => {
  it("needs the dashboard login for the page and for every file", async () => {
    for (const p of ["/house", "/house/view/", "/house/view/room.glb", "/house/view/film.mp4"]) {
      assert.equal((await get(p, { host: "192.168.4.54:8080" })).status, 403);
      assert.equal((await get(p, { ...local, "cf-ray": "x" })).status, 403);
      assert.equal((await get(p)).status, 200);
    }
  });
  it("serves the files, zipped when the browser takes it, and 304 when unchanged", async () => {
    assert.equal(await (await get("/house/view/")).text(), "<p>walk</p>");
    assert.equal((await get("/house/view/tex/a.webp")).headers.get("content-type"), "image/webp");
    assert.equal(await (await get("/house/view/room.glb")).text(), "model");
    const zipped = await get("/house/view/room.glb", { ...local, "accept-encoding": "gzip" });
    assert.equal(zipped.headers.get("content-encoding"), "gzip");
    assert.equal((await get("/house/view/room.glb", { ...local, "accept-encoding": "gzip", "if-none-match": zipped.headers.get("etag")! })).status, 304);
  });
  it("sends the film whole or in parts", async () => {
    const part = (range: string) => get("/house/view/film.mp4", { ...local, range });
    assert.equal(await (await get("/house/view/film.mp4")).text(), "0123456789");
    const first = await part("bytes=0-1");
    assert.equal(first.status, 206);
    assert.equal(first.headers.get("content-range"), "bytes 0-1/10");
    assert.equal(await first.text(), "01");
    assert.equal(await (await part("bytes=7-")).text(), "789");
    assert.equal(await (await part("bytes=-2")).text(), "89");
    assert.equal((await part("bytes=20-")).status, 416);
  });
  it("shows the film only when there is one", () => {
    assert.match(housePage(new Date(), true, true), /<video[^>]+film\.mp4/);
    assert.doesNotMatch(housePage(new Date(), true), /<video/);
  });
  it("never leaves its folder", async () => {
    for (const p of ["/house/view/%2e%2e%2fsecret.json", "/house/view/..%2fsecret.json", "/house/view/tex/%2e%2e/%2e%2e/secret.json", "/house/view/%2fetc%2fpasswd", "/house/view/room.glb.gz", "/house/view/%E0%A4%A"]) {
      assert.equal((await get(p)).status, 404, p);
    }
  });
  it("shows the viewer, or a note when the files are missing", () => {
    assert.match(housePage(new Date(), true), /<iframe[^>]+src="\/house\/view\/"/);
    assert.doesNotMatch(housePage(new Date(), false), /<iframe/);
  });
  it("opens the walk-through, and nothing else, without a login at /bypass/house", async () => {
    const out = { host: "example.com", "cf-ray": "x" };
    const redirect = await get("/bypass/house", out);
    assert.equal(redirect.status, 302);
    assert.equal(redirect.headers.get("location"), "/bypass/house/");
    const page = await get("/bypass/house/", out);
    assert.equal(await page.text(), "<p>walk</p>");
    assert.match(page.headers.get("x-robots-tag") ?? "", /noindex/);
    assert.equal((await get("/bypass/house/tex/a.webp", out)).status, 200);
    assert.equal((await get("/bypass/house/room.glb", { ...out, "accept-encoding": "gzip" })).headers.get("content-encoding"), "gzip");
    for (const p of ["film.mp4", "%2e%2e%2fsecret.json", "..%2fsecret.json", "room.glb.gz", "tex/", "nope.json"]) assert.equal((await get(`/bypass/house/${p}`, out)).status, 404, p);
    assert.equal((await get("/house/view/", out)).status, 403);
  });
  it("keeps a second house at its own link, with the same rules", async () => {
    const out = { host: "example.com", "cf-ray": "x" };
    const redirect = await get("/bypass/rijul-house", out);
    assert.equal(redirect.status, 302);
    assert.equal(redirect.headers.get("location"), "/bypass/rijul-house/");
    const page = await get("/bypass/rijul-house/", out);
    assert.equal(await page.text(), "<p>second</p>");
    assert.match(page.headers.get("x-robots-tag") ?? "", /noindex/);
    assert.equal(await (await get("/bypass/house/", out)).text(), "<p>walk</p>");
    for (const p of ["film.mp4", "room.glb", "%2e%2e%2fsecret.json", "..%2fpublic%2findex.html"]) assert.equal((await get(`/bypass/rijul-house/${p}`, out)).status, 404, p);
  });
});
