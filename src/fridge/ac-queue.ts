import type { Ac, AcCommand } from "./ac";

// The air conditioner takes changes slowly: Actron's cloud passes them to the unit one by one (it showed a zone change 60 to 80 seconds
// after it was sent) and Home Assistant re-reads the unit's state straight after every command. Send several changes quickly and each one
// is worked out from a stale reading, so they overwrite each other (on 14 Dec the zone changes, the power-on and the timer from the fridge
// all got lost). So every change goes through this queue instead:
//   - changes wait a couple of seconds, so a few quick taps are merged, and the last choice for each setting wins;
//   - what is left is sent one at a time, with a gap between them (30 seconds), in a safe order: zones opening, zones closing, mode, fan,
//     temperature, power, and the off-timer last (so it starts after the AC was told to switch on);
//   - while changes are waiting or still settling, the page shows the state you asked for, not the old reading.

export const AC_GAP_MS = 30_000;
const DEBOUNCE_MS = 2_000;
const SETTLE_MS = 60_000;

export interface AcQueueStatus {
  /** Changes waiting to be sent. */
  pending: AcCommand[];
  /** How many seconds until the last of them is sent (0 if none). */
  etaSeconds: number;
}
export interface AcQueue {
  enqueue(cmd: AcCommand): AcQueueStatus;
  status(): AcQueueStatus;
  /** The reading with the changes that are waiting or still settling put on top. */
  overlay(ac: Ac): Ac;
}

const keyOf = (c: AcCommand): string => ("zone" in c ? `zone:${c.zone}` : Object.keys(c)[0]);
const rank = (c: AcCommand): number =>
  "zone" in c ? (c.on ? 0 : 1) : "mode" in c ? 2 : "fan" in c ? 3 : "target" in c ? 4 : "power" in c ? 5 : 6; // timer last

export interface AcQueueOptions {
  send: (cmd: AcCommand) => Promise<void>;
  gapMs?: number;
  debounceMs?: number;
  settleMs?: number;
  now?: () => number;
  /** Runs fn after ms; returns a way to cancel. */
  after?: (fn: () => void, ms: number) => () => void;
  log?: (m: string) => void;
}

export function createAcQueue(opts: AcQueueOptions): AcQueue {
  const gap = opts.gapMs ?? AC_GAP_MS;
  const debounce = opts.debounceMs ?? DEBOUNCE_MS;
  const settle = opts.settleMs ?? SETTLE_MS;
  const now = opts.now ?? Date.now;
  const log = opts.log ?? (() => {});
  const after =
    opts.after ??
    ((fn, ms) => {
      const t = setTimeout(fn, ms);
      t.unref?.();
      return () => clearTimeout(t);
    });

  const pending = new Map<string, AcCommand>();
  let recent: { cmd: AcCommand; at: number }[] = []; // sent lately: the unit may not show them yet
  let lastSentAt = -Infinity; // the last command that went to the AC itself (not the timer)
  let cancel: (() => void) | null = null;
  let sending = false;

  const nextAt = (): number => Math.max(now() + debounce, lastSentAt + gap);

  function schedule(): void {
    if (cancel || sending || !pending.size) return;
    cancel = after(() => {
      cancel = null;
      void sendNext();
    }, Math.max(0, nextAt() - now()));
  }

  async function sendNext(): Promise<void> {
    const next = [...pending.values()].sort((a, b) => rank(a) - rank(b))[0];
    if (!next) return;
    pending.delete(keyOf(next));
    sending = true;
    try {
      await opts.send(next);
      log(`AC: sent ${JSON.stringify(next)} (${pending.size} more waiting)`);
      if (!("timer" in next)) {
        lastSentAt = now();
        recent.push({ cmd: next, at: lastSentAt });
      }
    } catch (err) {
      log(`AC: couldn't send ${JSON.stringify(next)}: ${(err as Error).message}`);
    } finally {
      sending = false;
      schedule();
    }
  }

  function status(): AcQueueStatus {
    const n = pending.size;
    return { pending: [...pending.values()].sort((a, b) => rank(a) - rank(b)), etaSeconds: n ? Math.ceil((Math.max(0, nextAt() - now()) + (n - 1) * gap) / 1000) : 0 };
  }

  return {
    enqueue(cmd) {
      pending.set(keyOf(cmd), cmd);
      schedule();
      return status();
    },
    status,
    overlay(ac) {
      recent = recent.filter((r) => now() - r.at < settle);
      const out: Ac = { ...ac, zones: ac.zones.map((z) => ({ ...z })) };
      const apply = (c: AcCommand, queued: boolean) => {
        if ("power" in c) out.power = c.power ? "on" : "off";
        else if ("mode" in c) out.mode = c.mode;
        else if ("fan" in c) out.fan = c.fan;
        else if ("target" in c) out.target = c.target;
        else if ("zone" in c) {
          const z = out.zones.find((x) => x.id === c.zone);
          if (z) z.on = c.on;
        } else if (queued) out.timerEndsAt = c.timer === 0 ? null : new Date(now() + c.timer * 60_000).toISOString();
      };
      for (const r of recent) apply(r.cmd, false);
      for (const c of [...pending.values()].sort((a, b) => rank(a) - rank(b))) apply(c, true);
      return out;
    },
  };
}
