import assert from "node:assert/strict";
import { describe, it } from "node:test";
import Database from "better-sqlite3";
import { addCallback, byStatus, createCallbackTables, getCallback, MAX_OPEN, quietNow, setStatus, spokenText } from "./store";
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
