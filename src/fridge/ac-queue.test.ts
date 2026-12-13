import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Ac, AcCommand } from "./ac";
import { createAcQueue } from "./ac-queue";

/** A queue with a clock the test moves by hand. `sent` records what reached the AC and when (seconds). */
function setup(opts: { fail?: (c: AcCommand) => boolean } = {}) {
  let t = 1_000_000;
  const timers: { at: number; fn: () => void; dead: boolean }[] = [];
  const sent: { cmd: AcCommand; at: number }[] = [];
  const t0 = t;
  const queue = createAcQueue({
    now: () => t,
    after: (fn, ms) => {
      const x = { at: t + ms, fn, dead: false };
      timers.push(x);
      return () => (x.dead = true);
    },
    send: async (cmd) => {
      if (opts.fail?.(cmd)) throw new Error("Home Assistant answered 500");
      sent.push({ cmd, at: (t - t0) / 1000 });
    },
  });
  /** Moves the clock forward, running what falls due on the way. */
  const advance = async (seconds: number) => {
    const end = t + seconds * 1000;
    for (;;) {
      const due = timers.filter((x) => !x.dead && x.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      due.dead = true;
      t = Math.max(t, due.at);
      due.fn();
      await new Promise((r) => setImmediate(r)); // let the send finish
    }
    t = end;
  };
  return { queue, sent, advance };
}

const reading = (): Ac => ({
  power: "off",
  mode: "cool",
  action: null,
  fan: "low",
  target: 22,
  current: 26,
  min: 16,
  max: 30,
  timerEndsAt: null,
  zones: [
    { id: "family", name: "Family", on: false, temp: null },
    { id: "rumpus", name: "Rumpus", on: true, temp: null },
    { id: "sidak_room", name: "Sidak Room", on: true, temp: null },
  ],
});

describe("the air conditioner queue", () => {
  it("sends the fridge's quick taps one at a time, 30 seconds apart, in a safe order", async () => {
    const { queue, sent, advance } = setup();
    // what was tapped on 14 Dec: rumpus on, family on, rumpus off, sidak off, power on, timer 30
    for (const c of [{ zone: "rumpus", on: true }, { zone: "family", on: true }, { zone: "rumpus", on: false }, { zone: "sidak_room", on: false }, { power: true }, { timer: 30 }] as AcCommand[]) queue.enqueue(c);
    assert.equal(queue.status().pending.length, 5, "rumpus on then off is one change: the last one wins");
    await advance(200);
    assert.deepEqual(
      sent.map((s) => [s.cmd, s.at]),
      [
        [{ zone: "family", on: true }, 2], // opened first: the unit needs one zone open
        [{ zone: "rumpus", on: false }, 32],
        [{ zone: "sidak_room", on: false }, 62],
        [{ power: true }, 92],
        [{ timer: 30 }, 122], // the timer starts after the AC was told to switch on
      ],
    );
    assert.equal(queue.status().pending.length, 0);
  });

  it("waits out the gap even for a later change", async () => {
    const { queue, sent, advance } = setup();
    queue.enqueue({ power: true });
    await advance(5);
    assert.equal(sent.length, 1);
    await advance(10); // 15 s after the power command
    queue.enqueue({ fan: "high" });
    await advance(10);
    assert.equal(sent.length, 1, "not yet: 30 seconds since the last signal have not passed");
    await advance(10);
    assert.deepEqual(sent.map((s) => s.cmd), [{ power: true }, { fan: "high" }]);
    assert.equal(sent[1].at, 32);
  });

  it("sends a lone change after the short wait, and a lone timer without the gap", async () => {
    const { queue, sent, advance } = setup();
    queue.enqueue({ timer: 60 });
    await advance(3);
    assert.deepEqual(sent.map((s) => [s.cmd, s.at]), [[{ timer: 60 }, 2]]);
    queue.enqueue({ power: false });
    await advance(3);
    assert.equal(sent.length, 2, "the timer is not a signal to the AC, so it does not hold the next one back");
  });

  it("says how long it will take", () => {
    const { queue } = setup();
    assert.equal(queue.enqueue({ power: true }).etaSeconds, 2);
    assert.equal(queue.enqueue({ fan: "high" }).etaSeconds, 32);
    assert.equal(queue.enqueue({ target: 21 }).etaSeconds, 62);
  });

  it("keeps going after one change fails", async () => {
    const { queue, sent, advance } = setup({ fail: (c) => "fan" in c });
    queue.enqueue({ fan: "high" });
    queue.enqueue({ power: true });
    await advance(100);
    assert.deepEqual(sent.map((s) => s.cmd), [{ power: true }]);
  });

  it("shows what was asked for until the AC has caught up", async () => {
    const { queue, advance } = setup();
    queue.enqueue({ zone: "family", on: true });
    queue.enqueue({ zone: "rumpus", on: false });
    queue.enqueue({ power: true });
    queue.enqueue({ target: 24 });
    queue.enqueue({ timer: 30 });
    const waiting = queue.overlay(reading());
    assert.equal(waiting.power, "on");
    assert.equal(waiting.target, 24);
    assert.deepEqual(waiting.zones.map((z) => z.on), [true, false, true]);
    assert.ok(waiting.timerEndsAt, "the timer is shown as running");
    assert.equal(reading().power, "off", "the reading itself is not changed");
    await advance(100); // power went 8 seconds ago: the unit may not show it yet
    assert.equal(queue.status().pending.length, 1, "only the timer is left");
    assert.equal(queue.overlay(reading()).power, "on");
    await advance(100); // long enough: the real reading is trusted again
    assert.equal(queue.overlay(reading()).power, "off");
  });

  it("an on and an off for the same thing become one change", async () => {
    const { queue, sent, advance } = setup();
    queue.enqueue({ power: true });
    queue.enqueue({ power: false });
    await advance(60);
    assert.deepEqual(sent.map((s) => s.cmd), [{ power: false }]);
  });
});
