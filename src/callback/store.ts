import type Database from "better-sqlite3";

// "Do this and call me back" and "call me back in half an hour". One row per promise. The job in jobs/callback.ts keeps them
// (does the work, rings, and falls back to Telegram); this file is only the table and its small rules.
//
//   waiting  not started (a task not yet run, or a plain reminder waiting for its time)
//   working  the research is being done
//   ready    the answer is in, waiting for its time to ring
//   calling  the phone call has been placed
//   done     finished (answered, or sent to Telegram)

export type CallbackStatus = "waiting" | "working" | "ready" | "calling" | "done";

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

export const MAX_OPEN = 10;

/** Promise a call back. `task` is work to do first (may be empty); `note` is what to say if there is no task; `minutes` is the earliest time to ring. */
export function addCallback(db: Database.Database, opts: { task?: string; note?: string; minutes?: number }, now: Date): number {
  const open = (db.prepare(`SELECT count(*) c FROM callbacks WHERE status != 'done'`).get() as { c: number }).c;
  if (open >= MAX_OPEN) throw new Error("too many call-backs are already waiting");
  const minutes = Math.min(Math.max(opts.minutes ?? 0, 0), 24 * 60);
  const due = new Date(now.getTime() + minutes * 60_000).toISOString();
  const r = db.prepare(`INSERT INTO callbacks (created_at, task, note, due_at, updated_at) VALUES (?, ?, ?, ?, ?)`).run(now.toISOString(), (opts.task ?? "").slice(0, 800), (opts.note ?? "").slice(0, 600), due, now.toISOString());
  return Number(r.lastInsertRowid);
}

export const getCallback = (db: Database.Database, id: number) => db.prepare(`SELECT * FROM callbacks WHERE id = ?`).get(id) as Callback | undefined;
export const callbackByCall = (db: Database.Database, callId: string) => db.prepare(`SELECT * FROM callbacks WHERE call_id = ?`).get(callId) as Callback | undefined;
export const byStatus = (db: Database.Database, status: CallbackStatus) => db.prepare(`SELECT * FROM callbacks WHERE status = ? ORDER BY id`).all(status) as Callback[];

export function setStatus(db: Database.Database, id: number, status: CallbackStatus, now: Date, extra: { result?: string; callId?: string } = {}): void {
  db.prepare(`UPDATE callbacks SET status = ?, result = COALESCE(?, result), call_id = COALESCE(?, call_id), updated_at = ? WHERE id = ?`).run(status, extra.result ?? null, extra.callId ?? null, now.toISOString(), id);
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
