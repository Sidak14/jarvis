import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { WebSocket } from "ws";
import { accessChecker } from "./access";
import { createScreenServer } from "./server";

const NOW = Date.parse("2026-12-29T00:00:00Z");
const AUD = "a".repeat(64);
const TEAM = "team.cloudflareaccess.com";
const mine = generateKeyPairSync("rsa", { modulusLength: 2048 });
const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const token = (claims: Record<string, unknown> = {}, key = mine.privateKey, head: Record<string, unknown> = { alg: "RS256", kid: "k1" }) => {
  const body = `${b64(head)}.${b64({ iss: `https://${TEAM}`, aud: [AUD], exp: NOW / 1000 + 600, ...claims })}`;
  return `${body}.${sign("RSA-SHA256", Buffer.from(body), key).toString("base64url")}`;
};
const checker = () => accessChecker({ team: TEAM, aud: AUD, now: () => NOW, fetchKeys: async () => [{ ...mine.publicKey.export({ format: "jwk" }), kid: "k1" }] });

describe("the screen's login check", () => {
  it("accepts a login Cloudflare signed for this application", async () => {
    assert.equal(await checker()(token()), true);
  });
  it("refuses everything else", async () => {
    const bad: Record<string, string | undefined> = {
      none: undefined,
      empty: "",
      rubbish: "a.b.c",
      "another key": token({}, other.privateKey),
      "another application": token({ aud: ["b".repeat(64)] }),
      "another team": token({ iss: "https://evil.cloudflareaccess.com" }),
      expired: token({ exp: NOW / 1000 - 1 }),
      "no expiry": token({ exp: undefined }),
      "unknown key id": token({}, mine.privateKey, { alg: "RS256", kid: "k2" }),
      unsigned: `${b64({ alg: "none", kid: "k1" })}.${b64({ iss: `https://${TEAM}`, aud: AUD, exp: NOW })}.x`,
      "changed after signing": token().replace(/\.[^.]+\./, `.${b64({ iss: `https://${TEAM}`, aud: [AUD], exp: NOW, email: "x" })}.`),
    };
    for (const [why, t] of Object.entries(bad)) assert.equal(await checker()(t), false, why);
  });
  it("refuses, rather than fails, when Cloudflare's keys can't be read", async () => {
    assert.equal(await accessChecker({ team: TEAM, aud: AUD, fetchKeys: async () => { throw new Error("down"); } })(token()), false);
  });
});

describe("the screen's web server", () => {
  const HOST = "server.example.com";
  let server: http.Server;
  let vnc: net.Server;
  let port = 0;
  let connections = 0;
  before(async () => {
    vnc = net.createServer((s) => { connections++; s.write("RFB 003.008\n"); s.on("data", (d) => s.write(d)); s.on("error", () => {}); });
    await new Promise<void>((r) => vnc.listen(0, "127.0.0.1", r));
    const root = path.resolve(__dirname, "..", "..");
    server = createScreenServer({ origin: `https://${HOST}`, checkLogin: checker(), vncPort: (vnc.address() as AddressInfo).port, publicDir: path.join(root, "public", "screen"), novncDir: path.join(root, "node_modules", "@novnc", "novnc") });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    port = (server.address() as AddressInfo).port;
  });
  after(() => { server.closeAllConnections(); server.close(); vnc.close(); });

  const get = (url: string, headers: Record<string, string>) =>
    new Promise<number>((resolve, reject) => http.get({ port, host: "127.0.0.1", path: url, headers }, (r) => { r.resume(); resolve(r.statusCode ?? 0); }).on("error", reject));
  const login = () => ({ host: HOST, "cf-access-jwt-assertion": token() });
  const open = (url: string, headers: Record<string, string>) =>
    new Promise<string>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}${url}`, { headers });
      ws.on("message", (d) => { resolve(String(d)); ws.close(); });
      ws.on("error", () => resolve("refused"));
    });

  it("serves the page and noVNC only, and only after a login", async () => {
    for (const p of ["/", "/screen.js", "/screen.css", "/novnc/core/rfb.js"]) {
      assert.equal(await get(p, login()), 200, p);
      assert.equal(await get(p, { host: HOST }), 403, `${p} without a login`);
      assert.equal(await get(p, { ...login(), host: "127.0.0.1" }), 403, `${p} on another hostname`);
    }
    for (const p of ["/novnc/package.json", "/novnc/core/../package.json", "/novnc/core/..%2f..%2fx.js", "/.env", "/constructor", "/novnc/core/nope.js"]) assert.equal(await get(p, login()), 404, p);
  });
  it("joins the screen only for our own page, with a login", async () => {
    const origin = `https://${HOST}`;
    assert.equal(await open("/ws", { ...login(), origin }), "RFB 003.008\n");
    const was = connections;
    assert.equal(await open("/ws", { ...login(), origin: "https://evil.example" }), "refused", "another website, with my cookies");
    assert.equal(await open("/ws", login()), "refused", "no origin");
    assert.equal(await open("/ws", { host: HOST, origin }), "refused", "no login");
    assert.equal(await open("/other", { ...login(), origin }), "refused");
    assert.equal(connections, was, "x11vnc was never reached");
  });
});
