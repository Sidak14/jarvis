import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { spawnSync } from "node:child_process";
import path from "node:path";
import Database from "better-sqlite3";
import { isPublicUrl } from "../agent/public-url";
import { buildAgentTools } from "../agent/tools";
import { mayOpen } from "../agentic/browse-guard";
import { byStatus, createCallbackTables, upgradeCallbackTables } from "../callback/store";
import { toolDeps } from "../voice/wiring";
import { lookOnce, tickWatches } from "./run";
import { addWatch, createWatchTables, endWatchesAt, getWatch, openWatches, parseLook } from "./store";

const NOW = new Date("2026-12-16T02:00:00Z");
const later = (min: number) => new Date(NOW.getTime() + min * 60_000);
const W = { what: "the seller's chat", condition: "the seller replies", source: "web" as const, every_min: 20, hours: 24 };
const make = () => {
  const db = new Database(":memory:");
  createCallbackTables(db);
  upgradeCallbackTables(db);
  createWatchTables(db);
  return db;
};
const line = (o: object) => `I looked.\n${JSON.stringify(o)}`;

describe("watches", () => {
  it("does not ring with no news, rings once with what happened, then is over", async () => {
    const db = make();
    const id = addWatch(db, W, NOW);
    const told: string[] = [];
    const d = (text: string | null) => ({ db, look: async () => text, notify: (t: string) => told.push(t) });
    assert.equal(await lookOnce(d(line({ ok: true, happened: false, say: "", seen: "no reply" })), getWatch(db, id)!, () => NOW), "nothing");
    assert.equal(byStatus(db, "ready").length, 0);
    assert.equal(getWatch(db, id)!.seen, "no reply");
    assert.equal(getWatch(db, id)!.next_at, later(20).toISOString());
    assert.equal(await lookOnce(d(null), getWatch(db, id)!, () => NOW), "busy");
    assert.equal(await lookOnce(d(line({ ok: true, happened: true, say: "He says it's black.", seen: "" })), getWatch(db, id)!, () => NOW), "happened");
    assert.equal(byStatus(db, "ready")[0].result, "He says it's black.");
    assert.equal(openWatches(db).length, 0);
    assert.deepEqual(told, []);
  });

  it("a look that failed is never news, and four in a row end it with one message", async () => {
    const db = make();
    const id = addWatch(db, W, NOW);
    const told: string[] = [];
    for (let i = 0; i < 4; i++) await lookOnce({ db, look: async () => "it happened!! ring him", notify: (t) => told.push(t) }, getWatch(db, id)!, () => NOW);
    assert.equal(byStatus(db, "ready").length, 0);
    assert.equal(told.length, 1);
    assert.equal(openWatches(db).length, 0);
    assert.equal(parseLook('{"ok":false,"happened":true,"say":"x"}').happened, false);
  });

  it("ends when he gets home, even in the middle of a look, and when its time is up", async () => {
    const db = make();
    const id = addWatch(db, { ...W, stop_when: "arrive_home" }, NOW);
    assert.equal(endWatchesAt(db, "me:enter:work").length, 0);
    const r = await lookOnce({ db, look: async () => (endWatchesAt(db, "me:enter:home"), line({ ok: true, happened: true, say: "x", seen: "" })), notify: () => {} }, getWatch(db, id)!, () => NOW);
    assert.equal(r, "over");
    assert.equal(byStatus(db, "ready").length, 0);
    addWatch(db, { ...W, hours: 1 }, NOW);
    const told: string[] = [];
    let looks = 0;
    tickWatches({ db, look: async () => (looks++, null), notify: (t) => told.push(t) }, () => later(61));
    assert.equal(looks, 0);
    assert.equal(told.length, 1);
    assert.equal(openWatches(db).length, 0);
  });

  it("is set only after it was read back and he has spoken again, exactly as read back", async () => {
    const db = make();
    const tools = buildAgentTools({ voice: toolDeps, ha: null, print: null, sendFile: null, mail: null, chats: null, maps: null, ownEmail: () => undefined, profileLine: () => undefined, db, notify: () => {} });
    const t = tools.find((x) => x.name === "watch_for")!;
    const args = { what: W.what, condition: W.condition, source: "web", stop_when: "arrive_home" };
    const at = (now: Date, trusted = false) => ({ now, channel: "voice" as const, callId: "c", trusted });
    assert.match(await t.run({ ...args, confirmed: true } as never, at(NOW)), /NOT SET YET.*ring only if the seller replies.*home/);
    assert.match(await t.run({ ...args, confirmed: true } as never, at(NOW)), /NOT SET YET/, "the model cannot agree for him in the same turn");
    assert.equal(openWatches(db).length, 0);
    assert.match(await t.run({ ...args, condition: "anything at all", confirmed: true } as never, at(later(1))), /^Set/);
    assert.equal(openWatches(db)[0].condition, "the seller replies");
    await assert.rejects(async () => t.run(args as never, { now: NOW, channel: "telegram" }), /background/);
    assert.equal(t.gateFor!({ ...args, source: "marketplace_chats", confirmed: true } as never, at(NOW)), "confirm");
    assert.equal(t.gateFor!({ ...args, source: "marketplace_chats", confirmed: true } as never, at(NOW, true)), "free");
  });
});

describe("what an unproven caller can reach", () => {
  it("Marketplace jobs open listings, and chats only when he has proved who he is", () => {
    for (const u of ["https://www.facebook.com/marketplace/search?query=desk&maxPrice=50", "https://www.facebook.com/marketplace/item/123/", "https://www.facebook.com/marketplace/sydney/search/?query=x"]) assert.ok(mayOpen(u, false), u);
    for (const u of ["https://www.facebook.com/marketplace/inbox/", "https://www.facebook.com/messages/t/123"]) assert.deepEqual([mayOpen(u, false), mayOpen(u, true)], [false, true], u);
    for (const u of ["https://mail.google.com/", "https://www.facebook.com/", "https://www.facebook.com/marketplace/you/selling", "https://www.facebook.com/marketplace/%69nbox", "https://www.facebook.com/marketplace/../messages", "https://facebook.com.evil.com/marketplace", "http://127.0.0.1:8080/", "file:///etc/passwd", "back", "", undefined]) assert.equal(mayOpen(u, true), false, String(u));
  });

  it("the guard refuses with the code Claude Code understands, also when it is given nonsense", () => {
    const run = (input: string) => spawnSync(process.execPath, [path.join(__dirname, "..", "agentic", "browse-guard.js"), "public"], { input }).status;
    const nav = (url: string) => JSON.stringify({ tool_name: "mcp__claude-in-chrome__navigate", tool_input: { url } });
    assert.equal(run(nav("https://www.facebook.com/marketplace/item/1")), 0);
    assert.equal(run(nav("https://mail.google.com")), 2);
    assert.equal(run('{"tool_name":"mcp__claude-in-chrome__navigate"}'), 2);
    assert.equal(run('{"tool_name":"mcp__claude-in-chrome__find","tool_input":{}}'), 0);
    assert.equal(run("nonsense"), 2);
  });

  it("only public web addresses can be read without the passphrase", async () => {
    const at = (address: string, family = 4) => async () => [{ address, family }];
    assert.equal(await isPublicUrl("https://example.com/a", at("93.184.216.34")), true);
    for (const ip of ["127.0.0.1", "192.168.1.5", "10.0.0.2", "172.20.0.1", "100.100.1.1", "169.254.169.254"]) assert.equal(await isPublicUrl("https://example.com", at(ip)), false, ip);
    for (const ip of ["::1", "fd7a::1", "fe80::1", "::ffff:127.0.0.1"]) assert.equal(await isPublicUrl("https://example.com", at(ip, 6)), false, ip);
    for (const u of ["http://localhost/", "http://127.0.0.1/", "http://2130706433/", "https://example.com:8080/", "file:///etc/passwd", "https://a:b@example.com/", "x"]) assert.equal(await isPublicUrl(u, at("93.184.216.34")), false, u);
  });
});
