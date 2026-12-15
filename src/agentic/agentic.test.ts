import assert from "node:assert/strict";
import { describe, it } from "node:test";
import Database from "better-sqlite3";
import { buildAgentTools } from "../agent/tools";
import { addCallback, armOnEvent, byStatus, cancelCallback, createCallbackTables, describeCallback, getCallback, openCallbacks, upgradeCallbackTables } from "../callback/store";
import { toolDeps } from "../voice/wiring";

const NOW = new Date("2026-12-16T02:00:00Z"); // Wed 13:00 Sydney
function setup(agentRun: (t: string) => Promise<string>) {
  const db = new Database(":memory:");
  createCallbackTables(db);
  upgradeCallbackTables(db);
  const sent: string[] = [];
  const tools = buildAgentTools({ voice: toolDeps, ha: null, print: null, sendFile: null, mail: null, chats: null, maps: null, ownEmail: () => undefined, profileLine: () => undefined, db, agentRun, notify: (t) => sent.push(t) });
  const tool = (name: string) => tools.find((t) => t.name === name)!;
  const run = (name: string, args: unknown, channel: "telegram" | "voice" = "voice") => tool(name).run(args as never, { now: NOW, channel });
  return { db, sent, tool, run };
}

describe("hands on the Mac", () => {
  it("needs a yes or the passphrase, and answers a short job at once", async () => {
    const t = setup(async (task) => `done: ${task}`);
    assert.equal(t.tool("computer").gate, "confirm");
    assert.equal(await t.run("computer", { task: "make a folder called x" }), "done: make a folder called x");
  });

  it("a long job keeps running and is delivered later: by call on the phone, by Telegram otherwise", async () => {
    let finish!: (s: string) => void;
    const t = setup(() => new Promise<string>((r) => (finish = r)));
    // shorten the wait by racing the real 18 s timer: use fake timers
    const orig = global.setTimeout;
    (global as { setTimeout: unknown }).setTimeout = ((fn: () => void, ms?: number, ...a: unknown[]) => orig(fn, ms && ms >= 18_000 ? 5 : ms, ...a)) as typeof setTimeout;
    try {
      assert.match(await t.run("computer", { task: "research dentists" }), /still running/);
      finish("Three dentists");
      await new Promise((r) => orig(r, 20));
      const ready = byStatus(t.db, "ready");
      assert.equal(ready.length, 1);
      assert.equal(ready[0].result, "Three dentists");
      const t2 = setup(() => new Promise<string>((r) => (finish = r)));
      assert.match(await t2.run("computer", { task: "x job" }, "telegram"), /still running/);
      finish("all done");
      await new Promise((r) => orig(r, 20));
      assert.match(t2.sent[0], /all done/);
    } finally {
      (global as { setTimeout: unknown }).setTimeout = orig;
    }
  });
});

describe("seeing, cancelling and timing call-backs", () => {
  it("lists what is open and cancels one", async () => {
    const t = setup(async () => "");
    const a = armOnEvent(t.db, { note: "x", trigger: "me:leave:work", from: NOW, until: new Date(NOW.getTime() + 86_400_000), afterMin: 2 }, NOW);
    assert.match(String(await t.run("callbacks_list", {})), new RegExp(`#${a}: x \\(waiting until you next leave work`));
    assert.match(String(await t.run("callback_cancel", { id: a })), /Cancelled/);
    assert.match(String(await t.run("callback_cancel", { id: a })), /no waiting/);
    assert.equal(openCallbacks(t.db).length, 0);
    assert.match(String(await t.run("callbacks_list", {})), /Nothing/);
  });

  it("'not before 17:00' holds the event call-back until 5pm Sydney today", async () => {
    const t = setup(async () => "");
    await t.run("call_me_back", { note: "ring me", when: "arrive_work", not_before: "17:00" });
    const cb = openCallbacks(t.db)[0];
    assert.equal(cb.arm_from, "2026-12-16T06:00:00.000Z"); // 17:00 AEDT
    assert.ok(Date.parse(cb.arm_until!) > Date.parse(cb.arm_from!));
    void addCallback; void cancelCallback; void getCallback; void describeCallback;
  });
});
