import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { gzipSync } from "node:zlib";
import { Hono } from "hono";
import { config } from "../config";
import { createHouseRoutes, housePage } from "./house";

const base = fs.mkdtempSync(path.join(os.tmpdir(), "house-"));
const dir = path.join(base, "public");
fs.mkdirSync(path.join(dir, "tex"), { recursive: true });
fs.writeFileSync(path.join(dir, "index.html"), "<p>walk</p>");
fs.writeFileSync(path.join(dir, "room.glb"), "model");
fs.writeFileSync(path.join(dir, "room.glb.gz"), gzipSync("model"));
fs.writeFileSync(path.join(dir, "tex", "a.webp"), "img");
fs.writeFileSync(path.join(base, "secret.json"), "secret");
after(() => fs.rmSync(base, { recursive: true, force: true }));

const app = new Hono().route("/house", createHouseRoutes(dir));
const local = { host: `127.0.0.1:${config.PORT}` };
const get = (p: string, headers: Record<string, string> = local) => app.request(`http://127.0.0.1:${config.PORT}${p}`, { headers });

describe("house walk-through", () => {
  it("needs the dashboard login for the page and for every file", async () => {
    for (const p of ["/house", "/house/view/", "/house/view/room.glb"]) {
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
  it("never leaves its folder", async () => {
    for (const p of ["/house/view/%2e%2e%2fsecret.json", "/house/view/..%2fsecret.json", "/house/view/tex/%2e%2e/%2e%2e/secret.json", "/house/view/%2fetc%2fpasswd", "/house/view/room.glb.gz", "/house/view/%E0%A4%A"]) {
      assert.equal((await get(p)).status, 404, p);
    }
  });
  it("shows the viewer, or a note when the files are missing", () => {
    assert.match(housePage(new Date(), true), /<iframe[^>]+src="\/house\/view\/"/);
    assert.doesNotMatch(housePage(new Date(), false), /<iframe/);
  });
});
