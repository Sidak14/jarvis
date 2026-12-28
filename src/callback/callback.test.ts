import assert from "node:assert/strict";
import { describe, it } from "node:test";
import Database from "better-sqlite3";
import { addCallback, armOnEvent, fire, byStatus, createCallbackTables, getCallback, MAX_OPEN, quietNow, setOpening, setStatus, spokenText, takeOpening, upgradeCallbackTables } from "./store";
import { vapiCalls } from "../voice/vapi-api";

const NOW = new Date("2026-12-16T02:00:00Z"); // 13:00 Sydney
const db = () => {
  const d = new Database(":memory:");
  createCallbackTables(d);
  return d;
};

describe("call-backs", () => {
  it("a task starts waiting and rings no earlier than the asked time", () => {
    const d = db();
    const id = addCallback(d, { task: "find a dentist near Castle Hill", minutes: 30 }, NOW);
    const cb = getCallback(d, id)!;
    assert.equal(cb.status, "waiting");
    assert.equal(cb.due_at, new Date(NOW.getTime() + 30 * 60_000).toISOString());
    assert.equal(byStatus(d, "waiting").length, 1);
  });

  it("limits the minutes to a day and the number waiting at once", () => {
    const d = db();
    const id = addCallback(d, { note: "x", minutes: 99999 }, NOW);
    assert.equal(getCallback(d, id)!.due_at, new Date(NOW.getTime() + 1440 * 60_000).toISOString());
    for (let i = 1; i < MAX_OPEN; i++) addCallback(d, { note: "y" }, NOW);
    assert.throws(() => addCallback(d, { note: "z" }, NOW), /too many/);
    setStatus(d, id, "done", NOW);
    addCallback(d, { note: "ok now" }, NOW);
  });

  it("the opening of a call-back is said once, on its own call only", () => {
    const d = db();
    upgradeCallbackTables(d);
    const id = addCallback(d, { note: "x" }, NOW);
    setOpening(d, id, "Hey, it's Jarvis.");
    assert.equal(takeOpening(d, "c1"), null, "not ringing yet");
    setStatus(d, id, "calling", NOW, { callId: "c1" });
    assert.equal(takeOpening(d, "other"), null);
    assert.equal(takeOpening(d, "c1"), "Hey, it's Jarvis.");
    assert.equal(takeOpening(d, "c1"), null);
  });

  it("does not ring between 11pm and 7am Sydney", () => {
    assert.equal(quietNow(new Date("2026-12-16T02:00:00Z")), false); // 13:00
    assert.equal(quietNow(new Date("2026-12-16T12:30:00Z")), true); // 23:30
    assert.equal(quietNow(new Date("2026-12-15T19:30:00Z")), true); // 06:30
    assert.equal(quietNow(new Date("2026-12-15T20:00:00Z")), false); // 07:00
  });

  it("says the answer for a task and the note for a reminder, and keeps it short", () => {
    const d = db();
    const t = addCallback(d, { task: "best route to Norwest" }, NOW);
    setStatus(d, t, "ready", NOW, { result: "Take the M2." });
    assert.match(spokenText(getCallback(d, t)!), /best route to Norwest.*Take the M2\./);
    const r = addCallback(d, { note: "Call mum back" }, NOW);
    assert.equal(spokenText(getCallback(d, r)!), "Call mum back");
    setStatus(d, t, "ready", NOW, { result: "x".repeat(5000) });
    assert.ok(spokenText(getCallback(d, t)!).length <= 1100);
  });

  it("places the call with the callback variable and no alert", async () => {
    let body: Record<string, unknown> = {};
    const placer = vapiCalls({ apiKey: "K", phoneNumberId: "p", assistantId: () => "a", fetchFn: (async (_u: string, init: RequestInit) => {
      body = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ id: "call-9" }), { status: 201 });
    }) as unknown as typeof fetch });
    assert.equal(await placer.placeCallbackCall({ number: "+61400000000", callback: "the answer" }), "call-9");
    assert.deepEqual((body.assistantOverrides as { variableValues: unknown }).variableValues, { callback: "the answer" });
  });
});

describe("call-back after leaving home", () => {
  it("waits armed, then rings N minutes after I leave, only inside its window", () => {
    const d = db();
    d.exec("ALTER TABLE callbacks ADD COLUMN arm_from TEXT; ALTER TABLE callbacks ADD COLUMN arm_until TEXT; ALTER TABLE callbacks ADD COLUMN after_min INTEGER; ALTER TABLE callbacks ADD COLUMN trigger_key TEXT;");
    const from = new Date("2026-12-15T16:00:00Z"); // 03:00 Sydney
    const until = new Date("2026-12-16T01:00:00Z"); // 12:00 Sydney
    const id = armOnEvent(d, { note: "Do the voice", trigger: "me:leave:home", from, until, afterMin: 20 }, from);
    assert.equal(fire(d, "me:leave:home", new Date("2026-12-15T15:00:00Z")), 0, "too early");
    assert.equal(fire(d, "me:leave:home", new Date("2026-12-16T02:00:00Z")), 0, "too late");
    const left = new Date("2026-12-15T22:00:00Z");
    assert.equal(fire(d, "me:leave:home", left), 1);
    const cb = getCallback(d, id)!;
    assert.equal(cb.status, "waiting");
    assert.equal(cb.due_at, new Date(left.getTime() + 20 * 60_000).toISOString());
    assert.equal(fire(d, "me:leave:home", left), 0, "only once");
    const other = armOnEvent(d, { note: "x", trigger: "me:driving", from, until, afterMin: 0 }, from);
    assert.equal(fire(d, "me:enter:work", left), 0, "a different event does nothing");
    assert.equal(fire(d, "me:driving", left), 1);
    assert.equal(getCallback(d, other)!.due_at, left.toISOString());
  });
});
