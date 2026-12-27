import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type Database from "better-sqlite3";
import { applyPosition, currentPosition } from "./store";

// Where my iPhone is now, from Apple's Find My. A small Python script does the asking (tools/icloud/position.py: read-only, one line of JSON).
// Coordinates are never logged.

export interface Fix {
  lat: number;
  lng: number;
  accuracy: number | null;
  at: Date;
}
/** The phone's position, or null when Find My can't say (never throws). */
export type FindMy = () => Promise<Fix | null>;

const TIMEOUT_MS = 13_000; // the script itself gives up at 10 s; a tool on a call has 25 s, and the map lookup comes after this
const KEEP_MS = 60_000; // "from here to work, and from here to the gym" asks the phone once

/** The script's answer. null for anything that is not a position. */
export function parseFix(stdout: string, now: Date): Fix | { error: string } | null {
  let o: Record<string, unknown>;
  try {
    o = JSON.parse(stdout) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (typeof o?.error === "string") return { error: o.error.slice(0, 60) };
  const { lat, lng, at, accuracy } = o ?? {};
  if (typeof lat !== "number" || typeof lng !== "number" || typeof at !== "number") return null;
  if (!(Math.abs(lat) <= 90 && Math.abs(lng) <= 180) || (lat === 0 && lng === 0) || !(at > 0)) return null;
  // A clock that is ahead must not make this position look newer than everything after it.
  return { lat, lng, accuracy: typeof accuracy === "number" && accuracy >= 0 ? Math.round(accuracy) : null, at: new Date(Math.min(at, now.getTime())) };
}

export function createFindMy(opts: { run: () => Promise<string>; log?: (m: string) => void; notify?: (text: string) => void; now?: () => Date }): FindMy {
  const now = opts.now ?? (() => new Date());
  let kept: { until: number; fix: Fix } | null = null;
  let asking: Promise<Fix | null> | null = null;
  let toldSignedOut = false;

  async function ask(): Promise<Fix | null> {
    try {
      const r = parseFix(await opts.run(), now());
      if (r && !("error" in r)) {
        toldSignedOut = false;
        kept = { until: now().getTime() + KEEP_MS, fix: r };
        return r;
      }
      const why = r ? r.error : "unreadable answer";
      opts.log?.(`[findmy] no position: ${why}`);
      if (why === "signin" && !toldSignedOut) {
        toldSignedOut = true; // once, until it works again
        opts.notify?.("📍 Apple signed Jarvis out of iCloud, so Find My is off. I'll use your phone's location shortcut until you sign in again on the server (README, Location).");
      }
    } catch (err) {
      opts.log?.(`[findmy] failed: ${(err as { killed?: boolean }).killed ? "took too long" : (err as Error).name}`);
    }
    return null;
  }

  return () => {
    if (kept && now().getTime() < kept.until) return Promise.resolve(kept.fix);
    asking ??= ask().finally(() => (asking = null));
    return asking;
  };
}

/** Find My with the iCloud login in `dir`, or null when it is not set up on this computer. */
export function findMyFrom(dir: string, script: string, opts: { log?: (m: string) => void; notify?: (text: string) => void }): FindMy | null {
  const python = path.join(dir, "venv", "bin", "python");
  if (!fs.existsSync(python) || !fs.existsSync(path.join(dir, "account.json"))) return null;
  const run = () =>
    new Promise<string>((resolve, reject) =>
      execFile(python, [script], { timeout: TIMEOUT_MS, killSignal: "SIGKILL", env: { PATH: process.env.PATH, HOME: process.env.HOME, ICLOUD_DIR: dir } }, (err, stdout) => (err ? reject(err) : resolve(stdout))),
    );
  return createFindMy({ run, ...opts });
}

/** Asks Find My and keeps its position if it is newer than the one from the phone's shortcut. */
export async function updateFromFindMy(db: Database.Database, findMy: FindMy | null | undefined): Promise<void> {
  const fix = await findMy?.();
  if (!fix) return;
  const last = currentPosition(db, "me");
  if (!last || fix.at.getTime() > Date.parse(last.at)) applyPosition(db, "me", fix, fix.at);
}
