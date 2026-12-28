import type Database from "better-sqlite3";

// "Do this and call me back" and "call me back in half an hour". One row per promise. The job in jobs/callback.ts keeps them
// (does the work, rings, and falls back to Telegram); this file is only the table and its small rules.
//
//   waiting  not started (a task not yet run, or a plain reminder waiting for its time)
//   working  the research is being done
//   ready    the answer is in, waiting for its time to ring
//   calling  the phone call has been placed
//   done     finished (answered, or sent to Telegram)

//   armed    waiting for an event (I start driving, get home, leave work, Mum gets home...); then it becomes "waiting", due a set number of minutes later
export type CallbackStatus = "armed" | "waiting" | "working" | "ready" | "calling" | "done";

export interface Callback {
  id: number;
  created_at: string;
  task: string;
  note: string;
  due_at: string;
  status: CallbackStatus;
  result: string | null;
  call_id: string | null;
  updated_at: string | null;
  arm_from: string | null;
  arm_until: string | null;
  after_min: number | null;
  trigger_key: string | null;
  /** The first words of the call, written before it rings. */
  opening: string | null;
}

export function createCallbackTables(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS callbacks (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT NOT NULL,
      task       TEXT NOT NULL DEFAULT '',
      note       TEXT NOT NULL DEFAULT '',
      due_at     TEXT NOT NULL,
      status     TEXT NOT NULL DEFAULT 'waiting',
      result     TEXT,
      call_id    TEXT,
      updated_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_callbacks_status ON callbacks (status, due_at);
  `);
}

import { addColumnIfMissing } from "../sqlite";

export function upgradeCallbackTables(db: Database.Database): void {
  addColumnIfMissing(db, "callbacks", "arm_from", "TEXT");
  addColumnIfMissing(db, "callbacks", "arm_until", "TEXT");
  addColumnIfMissing(db, "callbacks", "after_min", "INTEGER");
  addColumnIfMissing(db, "callbacks", "trigger_key", "TEXT");
  addColumnIfMissing(db, "callbacks", "opening", "TEXT");
}

export const MAX_OPEN = 10;

/** The things a call-back can wait for. The key is "<person>:<enter|leave>:<place>" or "<person>:driving". */
export const EVENTS: Record<string, { key: string; words: string }> = {
  driving: { key: "me:driving", words: "you next start driving" },
  arrive_home: { key: "me:enter:home", words: "you next get home" },
  arrive_work: { key: "me:enter:work", words: "you next get to work" },
  arrive_gym: { key: "me:enter:gym", words: "you next get to the gym" },
  leave_home: { key: "me:leave:home", words: "you next leave home" },
  leave_work: { key: "me:leave:work", words: "you next leave work" },
  leave_gym: { key: "me:leave:gym", words: "you next leave the gym" },
  mom_arrives_home: { key: "mom:enter:home", words: "Mum next gets home" },
  mom_leaves_home: { key: "mom:leave:home", words: "Mum next leaves home" },
  sukhleen_arrives_home: { key: "sukhleen:enter:home", words: "Sukhleen next gets home" },
};

/** A call-back that waits for an event (between `from` and `until`), then rings `afterMin` minutes later. */
export function armOnEvent(db: Database.Database, opts: { note: string; task?: string; trigger: string; from: Date; until: Date; afterMin: number }, now: Date): number {
  const open = (db.prepare(`SELECT count(*) c FROM callbacks WHERE status != 'done'`).get() as { c: number }).c;
  if (open >= MAX_OPEN) throw new Error("too many call-backs are already waiting");
  const r = db.prepare(`INSERT INTO callbacks (created_at, task, note, due_at, status, updated_at, arm_from, arm_until, after_min, trigger_key) VALUES (?, ?, ?, ?, 'armed', ?, ?, ?, ?, ?)`).run(now.toISOString(), (opts.task ?? "").slice(0, 800), opts.note.slice(0, 600), opts.until.toISOString(), now.toISOString(), opts.from.toISOString(), opts.until.toISOString(), opts.afterMin, opts.trigger);
  return Number(r.lastInsertRowid);
}

/** Something happened (`trigger`): every armed call-back waiting for it, with its window open now, starts its countdown. Returns how many. */
export function fire(db: Database.Database, trigger: string, now: Date): number {
  const rows = db.prepare(`SELECT id, after_min FROM callbacks WHERE status = 'armed' AND trigger_key = ? AND arm_from <= ? AND arm_until >= ?`).all(trigger, now.toISOString(), now.toISOString()) as { id: number; after_min: number | null }[];
  for (const r of rows) db.prepare(`UPDATE callbacks SET status = 'waiting', due_at = ?, updated_at = ? WHERE id = ?`).run(new Date(now.getTime() + (r.after_min ?? 0) * 60_000).toISOString(), now.toISOString(), r.id);
  return rows.length;
}

/** Promise a call back. `task` is work to do first (may be empty); `note` is what to say if there is no task; `minutes` is the earliest time to ring. */
export function addCallback(db: Database.Database, opts: { task?: string; note?: string; minutes?: number; at?: Date }, now: Date): number {
  const open = (db.prepare(`SELECT count(*) c FROM callbacks WHERE status != 'done'`).get() as { c: number }).c;
  if (open >= MAX_OPEN) throw new Error("too many call-backs are already waiting");
  const minutes = Math.min(Math.max(opts.minutes ?? 0, 0), 24 * 60);
  const due = (opts.at ?? new Date(now.getTime() + minutes * 60_000)).toISOString();
  const r = db.prepare(`INSERT INTO callbacks (created_at, task, note, due_at, updated_at) VALUES (?, ?, ?, ?, ?)`).run(now.toISOString(), (opts.task ?? "").slice(0, 800), (opts.note ?? "").slice(0, 600), due, now.toISOString());
  return Number(r.lastInsertRowid);
}

export const getCallback = (db: Database.Database, id: number) => db.prepare(`SELECT * FROM callbacks WHERE id = ?`).get(id) as Callback | undefined;
export const callbackByCall = (db: Database.Database, callId: string) => db.prepare(`SELECT * FROM callbacks WHERE call_id = ?`).get(callId) as Callback | undefined;
export const byStatus = (db: Database.Database, status: CallbackStatus) => db.prepare(`SELECT * FROM callbacks WHERE status = ? ORDER BY id`).all(status) as Callback[];

export function setStatus(db: Database.Database, id: number, status: CallbackStatus, now: Date, extra: { result?: string; callId?: string } = {}): void {
  db.prepare(`UPDATE callbacks SET status = ?, result = COALESCE(?, result), call_id = COALESCE(?, call_id), updated_at = ? WHERE id = ?`).run(status, extra.result ?? null, extra.callId ?? null, now.toISOString(), id);
}

export const setOpening = (db: Database.Database, id: number, words: string) => void db.prepare(`UPDATE callbacks SET opening = ? WHERE id = ?`).run(words.slice(0, 1200), id);

/** What to say first on this call, once. null when it isn't a call-back, or it has been said. */
export function takeOpening(db: Database.Database, callId: string): string | null {
  const row = db.prepare(`SELECT id, opening FROM callbacks WHERE call_id = ? AND status = 'calling'`).get(callId) as { id: number; opening: string | null } | undefined;
  if (!row?.opening) return null;
  db.prepare(`UPDATE callbacks SET opening = NULL WHERE id = ?`).run(row.id);
  return row.opening;
}

/** Rings are not placed in the quiet hours (11pm to 7am Sydney): the answer goes to Telegram instead. */
export function quietNow(now: Date): boolean {
  const h = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Australia/Sydney", hour: "2-digit", hour12: false }).format(now)) % 24;
  return h >= 23 || h < 7;
}

/** What to say on the call (kept short: the call prompt has a size limit). */
export function spokenText(cb: Callback): string {
  const text = cb.task ? `He asked you earlier: "${cb.task}". Your answer: ${cb.result ?? "(none)"}` : cb.note || "He asked you to call him back.";
  return text.replace(/\s+/g, " ").slice(0, 1100);
}

/** The promises still open, in plain words (for "what call-backs do I have?"). */
export function openCallbacks(db: Database.Database): Callback[] {
  return db.prepare(`SELECT * FROM callbacks WHERE status != 'done' ORDER BY id`).all() as Callback[];
}

const eventWords = (key: string | null) => Object.values(EVENTS).find((e) => e.key === key)?.words ?? key ?? "";
const sydneyWhen = (iso: string) => new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Sydney", weekday: "short", hour: "numeric", minute: "2-digit", hour12: true }).format(new Date(iso));

export function describeCallback(cb: Callback): string {
  const what = (cb.task || cb.note).replace(/\s+/g, " ").slice(0, 100);
  const when = cb.status === "armed" ? `waiting until ${eventWords(cb.trigger_key)}${cb.arm_from && Date.parse(cb.arm_from) > Date.now() ? ` (not before ${sydneyWhen(cb.arm_from)})` : ""}${cb.after_min ? `, then ${cb.after_min} min later` : ""}` : cb.status === "working" ? "being worked on" : cb.status === "calling" ? "ringing now" : `due ${sydneyWhen(cb.due_at)}`;
  return `#${cb.id}: ${what} (${when})`;
}

/** Cancel one open call-back. Returns false if it does not exist or is already finished. */
export function cancelCallback(db: Database.Database, id: number, now: Date): boolean {
  return db.prepare(`UPDATE callbacks SET status = 'done', updated_at = ? WHERE id = ? AND status IN ('armed', 'waiting', 'ready')`).run(now.toISOString(), id).changes > 0;
}
