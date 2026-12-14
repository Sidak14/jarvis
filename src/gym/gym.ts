import type Database from "better-sqlite3";

// The December gym challenge (page at /bypass/gym-challenge, see routes.ts). Everything about members, workouts, photos, PRs and
// the leaderboard lives here, with no web code, so it can be tested on its own.
//
// Rules: one workout counts per person per day (a second log that day only adds a note or a photo to it). The two people with the
// fewest workouts at the end of the month face a forfeit. Anyone with the link can add or remove anything, so every change is
// written to the activity log and every removal can be undone (nothing is ever really deleted).

export const START = "2026-12-01";
export const END = "2026-12-31";
export const REACTIONS = ["💪", "🔥", "👏"] as const;
export const PHOTO_KINDS = ["workout", "progress"] as const;
export type PhotoKind = (typeof PHOTO_KINDS)[number];

export type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };
const fail = (error: string) => ({ ok: false as const, error });

/** Today's date in Sydney as YYYY-MM-DD. */
export const sydneyDay = (now: Date): string => now.toLocaleDateString("en-CA", { timeZone: "Australia/Sydney" });

/** Why changes are not allowed right now, or null when the challenge is running. */
export function closedReason(now: Date): string | null {
  const today = sydneyDay(now);
  if (today < START) return "The challenge starts on 1 December.";
  if (today > END) return "The challenge is over.";
  return null;
}

export function createGymTables(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS gym_members (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      name       TEXT NOT NULL,
      removed    INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS gym_workouts (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      member_id  INTEGER NOT NULL REFERENCES gym_members(id),
      day        TEXT NOT NULL,
      note       TEXT NOT NULL DEFAULT '',
      removed    INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS gym_photos (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      workout_id INTEGER NOT NULL REFERENCES gym_workouts(id),
      file       TEXT NOT NULL,
      kind       TEXT NOT NULL,
      removed    INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS gym_reactions (
      workout_id INTEGER NOT NULL REFERENCES gym_workouts(id),
      emoji      TEXT NOT NULL,
      n          INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (workout_id, emoji)
    );
    CREATE TABLE IF NOT EXISTS gym_prs (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      member_id  INTEGER NOT NULL REFERENCES gym_members(id),
      exercise   TEXT NOT NULL,
      weight     REAL NOT NULL,
      reps       INTEGER NOT NULL,
      e1rm       REAL NOT NULL,
      is_pr      INTEGER NOT NULL,
      day        TEXT NOT NULL,
      removed    INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS gym_gate (
      member_id  INTEGER NOT NULL,
      kind       TEXT NOT NULL,
      tries      INTEGER NOT NULL DEFAULT 0,
      pass_until TEXT,
      first_at   TEXT,
      PRIMARY KEY (member_id, kind)
    );
    CREATE TABLE IF NOT EXISTS gym_flagged (
      ip        TEXT PRIMARY KEY,
      member_id INTEGER NOT NULL,
      at        TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS gym_log (
      id    INTEGER PRIMARY KEY AUTOINCREMENT,
      at    TEXT NOT NULL,
      text  TEXT NOT NULL,
      undo  TEXT
    );
  `);
  // gym_gate first existed without first_at.
  if (!(db.prepare(`PRAGMA table_info(gym_gate)`).all() as { name: string }[]).some((c) => c.name === "first_at")) db.exec(`ALTER TABLE gym_gate ADD COLUMN first_at TEXT`);
}

const UNDO_TABLE = { member: "gym_members", workout: "gym_workouts", photo: "gym_photos", pr: "gym_prs" } as const;
export type UndoKind = keyof typeof UNDO_TABLE;

/** Write a line to the activity log. `undo` is "kind:id" for a removal, so the page can offer an Undo button. */
function note(db: Database.Database, now: Date, text: string, undo?: string): void {
  db.prepare(`INSERT INTO gym_log (at, text, undo) VALUES (?, ?, ?)`).run(now.toISOString(), text, undo ?? null);
}

const niceDay = (day: string): string =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

const memberName = (db: Database.Database, id: number): string | undefined =>
  (db.prepare(`SELECT name FROM gym_members WHERE id = ?`).get(id) as { name: string } | undefined)?.name;

// ---------- members ----------

export function addMember(db: Database.Database, rawName: unknown, now: Date): Result<{ id: number }> {
  const name = typeof rawName === "string" ? rawName.trim().replace(/\s+/g, " ") : "";
  if (name.length < 1 || name.length > 30) return fail("Give a name of 1 to 30 characters.");
  const same = db.prepare(`SELECT id, removed FROM gym_members WHERE lower(name) = lower(?)`).get(name) as { id: number; removed: number } | undefined;
  if (same && !same.removed) return fail(`${name} is already in.`);
  if (same) {
    db.prepare(`UPDATE gym_members SET removed = 0 WHERE id = ?`).run(same.id); // added back after being removed
    note(db, now, `${name} was added back.`);
    return { ok: true, id: same.id };
  }
  const id = Number(db.prepare(`INSERT INTO gym_members (name, created_at) VALUES (?, ?)`).run(name, now.toISOString()).lastInsertRowid);
  note(db, now, `${name} joined.`);
  return { ok: true, id };
}

export function removeMember(db: Database.Database, id: unknown, now: Date): Result {
  const name = typeof id === "number" ? memberName(db, id) : undefined;
  if (!name) return fail("Unknown member.");
  db.prepare(`UPDATE gym_members SET removed = 1 WHERE id = ?`).run(id);
  note(db, now, `${name} was removed.`, `member:${id}`);
  return { ok: true };
}

// ---------- the clown rule (a joke on two friends: Saju and Nav) ----------
// Each of them has to upload a workout, and a PR, three times (within 30 minutes of the first try) before it counts. The first two are
// turned away ("nah doesn't count"), the third goes through with a message. A workout can come with several photos sent one after the
// other, so after the third try everything from them is let through for two minutes without counting again.
// A workout needs a photo and a note. And whoever's address tries to log a workout or PR as one of them is remembered: the page then
// plays up for every button when it is opened from that address (see page.ts).

export const isPranked = (name: string): boolean => /^\s*(saju|nav)\s*$/i.test(name);
export const CLOWN = "🤡";
const PRANK_TRIES = 3;
const PRANK_WINDOW_MS = 2 * 60_000;
const PRANK_RESET_MS = 30 * 60_000;
export const PRANK_THIRD = "yea fuck you cunt";
export const PRANK_NEEDS = "Add a photo and write what you did first.";

/** Is this member one of the two (by id)? */
export function isPrankedMember(db: Database.Database, memberId: unknown): boolean {
  const name = typeof memberId === "number" ? memberName(db, memberId) : undefined;
  return Boolean(name && isPranked(name));
}

type GateRow = { tries: number; pass_until: string | null; first_at: string | null };
const gateRow = (db: Database.Database, memberId: number, kind: string) => db.prepare(`SELECT tries, pass_until, first_at FROM gym_gate WHERE member_id = ? AND kind = ?`).get(memberId, kind) as GateRow | undefined;

/** Are their uploads being let through right now (the minutes after the third try)? */
export function prankWindowOpen(db: Database.Database, memberId: number, kind: "workout" | "pr", now: Date): boolean {
  const row = gateRow(db, memberId, kind);
  return Boolean(row?.pass_until && Date.parse(row.pass_until) > now.getTime());
}

/** A workout from Saju or Nav needs a note and a photo (null: fine). Photos that follow the third try are not asked again. */
export function prankNeeds(db: Database.Database, memberId: unknown, note: unknown, hasPhoto: boolean, now: Date): string | null {
  if (!isPrankedMember(db, memberId) || closedReason(now)) return null;
  if (prankWindowOpen(db, memberId as number, "workout", now)) return null;
  return typeof note === "string" && note.trim() && hasPhoto ? null : PRANK_NEEDS;
}

/** For a workout or a PR from Saju or Nav: null to carry on as normal, or what to say. `block` means do not save it. */
export function prankGate(db: Database.Database, memberId: unknown, kind: "workout" | "pr", now: Date): { block: boolean; text: string } | null {
  if (!isPrankedMember(db, memberId) || closedReason(now)) return null;
  const id = memberId as number;
  const row = gateRow(db, id, kind);
  if (prankWindowOpen(db, id, kind, now)) return null;
  // The count starts again 30 minutes after the first try.
  const fresh = !row || !row.first_at || now.getTime() - Date.parse(row.first_at) > PRANK_RESET_MS;
  const tries = (fresh ? 0 : row.tries) + 1;
  const firstAt = fresh ? now.toISOString() : (row.first_at as string);
  if (tries >= PRANK_TRIES) {
    db.prepare(`INSERT INTO gym_gate (member_id, kind, tries, pass_until, first_at) VALUES (?, ?, 0, ?, NULL) ON CONFLICT (member_id, kind) DO UPDATE SET tries = 0, pass_until = excluded.pass_until, first_at = NULL`).run(id, kind, new Date(now.getTime() + PRANK_WINDOW_MS).toISOString());
    return { block: false, text: PRANK_THIRD };
  }
  db.prepare(`INSERT INTO gym_gate (member_id, kind, tries, first_at) VALUES (?, ?, ?, ?) ON CONFLICT (member_id, kind) DO UPDATE SET tries = excluded.tries, first_at = excluded.first_at`).run(id, kind, tries, firstAt);
  const left = PRANK_TRIES - tries;
  return { block: true, text: `nah doesn't count. Do it ${left} more time${left === 1 ? "" : "s"}` };
}

/** Remember the address that tried to log something as Saju or Nav (once is enough). */
export function flagVisitor(db: Database.Database, ip: string, memberId: unknown, now: Date): void {
  if (!ip || !isPrankedMember(db, memberId) || closedReason(now)) return;
  db.prepare(`INSERT OR IGNORE INTO gym_flagged (ip, member_id, at) VALUES (?, ?, ?)`).run(ip, memberId, now.toISOString());
}
export const isFlagged = (db: Database.Database, ip: string): boolean => Boolean(ip) && Boolean(db.prepare(`SELECT 1 FROM gym_flagged WHERE ip = ?`).get(ip));

// ---------- workouts and photos ----------

export interface NewWorkout { memberId: unknown; day: unknown; note: unknown; photo?: { file: string; kind: unknown } }

/** Log a workout. If the person already has one that day, it is not counted twice: the note and photo are added to it. */
export function logWorkout(db: Database.Database, input: NewWorkout, now: Date): Result<{ workoutId: number; counted: boolean }> {
  const name = typeof input.memberId === "number" ? memberName(db, input.memberId) : undefined;
  if (!name || (db.prepare(`SELECT removed FROM gym_members WHERE id = ?`).get(input.memberId) as { removed: number }).removed) return fail("Pick who you are first.");
  const day = typeof input.day === "string" ? input.day : "";
  const last = sydneyDay(now) < END ? sydneyDay(now) : END;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day < START || day > last) return fail(`Pick a date from ${niceDay(START)} to ${niceDay(last)}.`);
  const text = typeof input.note === "string" ? input.note.trim().slice(0, 140) : "";
  if (input.photo && !(PHOTO_KINDS as readonly unknown[]).includes(input.photo.kind)) return fail("Unknown photo type.");

  const existing = db.prepare(`SELECT id, note FROM gym_workouts WHERE member_id = ? AND day = ? AND removed = 0`).get(input.memberId, day) as { id: number; note: string } | undefined;
  let workoutId: number;
  if (existing) {
    workoutId = existing.id;
    if (text && !existing.note) db.prepare(`UPDATE gym_workouts SET note = ? WHERE id = ?`).run(text, workoutId);
  } else {
    workoutId = Number(db.prepare(`INSERT INTO gym_workouts (member_id, day, note, created_at) VALUES (?, ?, ?, ?)`).run(input.memberId, day, text, now.toISOString()).lastInsertRowid);
  }
  if (input.photo) db.prepare(`INSERT INTO gym_photos (workout_id, file, kind, created_at) VALUES (?, ?, ?, ?)`).run(workoutId, input.photo.file, input.photo.kind, now.toISOString());

  const what = input.photo ? `a ${input.photo.kind === "progress" ? "progress pic" : "workout photo"}` : "a workout";
  note(db, now, existing ? `${name} added ${what} to ${niceDay(day)} (still one workout that day).` : `${name} logged ${what} for ${niceDay(day)}.`);
  return { ok: true, workoutId, counted: !existing };
}

export function removeItem(db: Database.Database, kind: unknown, id: unknown, now: Date): Result {
  if (typeof kind !== "string" || !(kind in UNDO_TABLE) || typeof id !== "number") return fail("Nothing to remove.");
  const table = UNDO_TABLE[kind as UndoKind];
  if (kind === "member") return removeMember(db, id, now);
  const row = db.prepare(`SELECT removed FROM ${table} WHERE id = ?`).get(id) as { removed: number } | undefined;
  if (!row || row.removed) return fail("Already gone.");
  db.prepare(`UPDATE ${table} SET removed = 1 WHERE id = ?`).run(id);
  note(db, now, `${describe(db, kind as UndoKind, id)} was removed.`, `${kind}:${id}`);
  return { ok: true };
}

/** Undo a removal. */
export function restoreItem(db: Database.Database, kind: unknown, id: unknown, now: Date): Result {
  if (typeof kind !== "string" || !(kind in UNDO_TABLE) || typeof id !== "number") return fail("Nothing to restore.");
  const table = UNDO_TABLE[kind as UndoKind];
  const row = db.prepare(`SELECT removed FROM ${table} WHERE id = ?`).get(id) as { removed: number } | undefined;
  if (!row || !row.removed) return fail("Already back.");
  db.prepare(`UPDATE ${table} SET removed = 0 WHERE id = ?`).run(id);
  note(db, now, `${describe(db, kind as UndoKind, id)} was put back.`);
  return { ok: true };
}

function describe(db: Database.Database, kind: UndoKind, id: number): string {
  if (kind === "member") return memberName(db, id) ?? "A member";
  if (kind === "workout") {
    const w = db.prepare(`SELECT m.name, w.day FROM gym_workouts w JOIN gym_members m ON m.id = w.member_id WHERE w.id = ?`).get(id) as { name: string; day: string };
    return `${w.name}'s workout on ${niceDay(w.day)}`;
  }
  if (kind === "photo") {
    const p = db.prepare(`SELECT m.name, w.day FROM gym_photos p JOIN gym_workouts w ON w.id = p.workout_id JOIN gym_members m ON m.id = w.member_id WHERE p.id = ?`).get(id) as { name: string; day: string };
    return `${p.name}'s photo from ${niceDay(p.day)}`;
  }
  const r = db.prepare(`SELECT m.name, r.exercise, r.weight FROM gym_prs r JOIN gym_members m ON m.id = r.member_id WHERE r.id = ?`).get(id) as { name: string; exercise: string; weight: number };
  return `${r.name}'s ${r.exercise} ${r.weight} kg`;
}

export function react(db: Database.Database, workoutId: unknown, emoji: unknown): Result<{ n: number }> {
  if (typeof workoutId !== "number" || !(REACTIONS as readonly unknown[]).includes(emoji)) return fail("Bad reaction.");
  if (!db.prepare(`SELECT 1 FROM gym_workouts WHERE id = ? AND removed = 0`).get(workoutId)) return fail("That workout is gone.");
  db.prepare(`INSERT INTO gym_reactions (workout_id, emoji, n) VALUES (?, ?, 1) ON CONFLICT (workout_id, emoji) DO UPDATE SET n = n + 1`).run(workoutId, emoji);
  return { ok: true, n: (db.prepare(`SELECT n FROM gym_reactions WHERE workout_id = ? AND emoji = ?`).get(workoutId, emoji) as { n: number }).n };
}

// ---------- personal records ----------

/** Estimated one-rep max (Epley), so 60 kg x 8 can be compared with 80 kg x 1. One rep is just the weight. */
export const oneRepMax = (weight: number, reps: number): number => (reps === 1 ? weight : weight * (1 + reps / 30));

/**
 * Log a lift. It is a PR when its estimated one-rep max beats everything that person has logged before for the same exercise.
 * The first time someone logs an exercise it only sets the bar to beat (isPr false, firstTime true).
 */
export function logPr(db: Database.Database, input: { memberId: unknown; exercise: unknown; weight: unknown; reps: unknown }, now: Date): Result<{ isPr: boolean; firstTime: boolean; name: string; exercise: string; weight: number; reps: number }> {
  const name = typeof input.memberId === "number" ? memberName(db, input.memberId) : undefined;
  if (!name) return fail("Pick who you are first.");
  const exercise = typeof input.exercise === "string" ? input.exercise.trim().replace(/\s+/g, " ") : "";
  const weight = Number(input.weight);
  const reps = input.reps === undefined || input.reps === "" ? 1 : Number(input.reps);
  if (exercise.length < 2 || exercise.length > 40) return fail("Give the exercise a name (2 to 40 characters).");
  if (!(weight > 0 && weight <= 1000)) return fail("Weight should be between 0 and 1000 kg.");
  if (!Number.isInteger(reps) || reps < 1 || reps > 50) return fail("Reps should be a whole number from 1 to 50.");

  const e1rm = oneRepMax(weight, reps);
  const before = db.prepare(`SELECT COUNT(*) AS n, MAX(e1rm) AS best FROM gym_prs WHERE member_id = ? AND lower(exercise) = lower(?) AND removed = 0`).get(input.memberId, exercise) as { n: number; best: number | null };
  const firstTime = before.n === 0;
  const isPr = !firstTime && e1rm > (before.best ?? 0) + 0.001;
  db.prepare(`INSERT INTO gym_prs (member_id, exercise, weight, reps, e1rm, is_pr, day, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(input.memberId, exercise, weight, reps, e1rm, isPr ? 1 : 0, sydneyDay(now), now.toISOString());
  note(db, now, `${name} lifted ${exercise} ${weight} kg x ${reps}${isPr ? " - a new PR!" : firstTime ? " (first one logged)." : "."}`);
  return { ok: true, isPr, firstTime, name, exercise, weight, reps };
}

// ---------- leaderboard ----------

export interface Standing { id: number; name: string; count: number; rank: number; streak: number; last: string | null; zone: boolean }

/** Consecutive days with a workout, counting back from today (or from yesterday if today has none yet). */
export function streak(days: Set<string>, today: string): number {
  const cursor = new Date(`${today}T12:00:00Z`);
  if (!days.has(today)) cursor.setUTCDate(cursor.getUTCDate() - 1);
  let n = 0;
  while (days.has(cursor.toISOString().slice(0, 10))) {
    n++;
    cursor.setUTCDate(cursor.getUTCDate() - 1);
  }
  return n;
}

/**
 * Most workouts first; people on the same number share a rank. `zone` marks the two with the fewest (everyone tied with the
 * second-fewest is included, so a tie is never settled by chance). Nobody is marked while it would mean everybody.
 */
export function standings(db: Database.Database, now: Date): Standing[] {
  const members = db.prepare(`SELECT id, name FROM gym_members WHERE removed = 0 ORDER BY name`).all() as { id: number; name: string }[];
  const daysBy = new Map<number, Set<string>>();
  for (const w of db.prepare(`SELECT member_id, day FROM gym_workouts WHERE removed = 0`).all() as { member_id: number; day: string }[]) {
    if (!daysBy.has(w.member_id)) daysBy.set(w.member_id, new Set());
    daysBy.get(w.member_id)?.add(w.day);
  }
  const today = sydneyDay(now);
  const rows = members.map((m) => {
    const days = daysBy.get(m.id) ?? new Set<string>();
    return { id: m.id, name: m.name, count: days.size, streak: streak(days, today), last: [...days].sort().pop() ?? null, rank: 0, zone: false };
  });
  rows.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  rows.forEach((r, i) => (r.rank = i > 0 && r.count === rows[i - 1].count ? rows[i - 1].rank : i + 1));
  if (rows.length >= 3) {
    const cutoff = rows[rows.length - 2].count; // the second-fewest
    const flagged = rows.filter((r) => r.count <= cutoff);
    if (flagged.length < rows.length) for (const r of flagged) r.zone = true;
  }
  return rows;
}

// ---------- reading everything for the page ----------

export interface WorkoutRow { id: number; memberId: number; name: string; day: string; note: string; reactions: Record<string, number> }
export interface PhotoRow { id: number; file: string; kind: PhotoKind; name: string; memberId: number; day: string }
export interface PrRow { id: number; name: string; exercise: string; weight: number; reps: number; isPr: boolean; day: string }
export interface LogRow { at: string; text: string; undo: string | null }

export function workouts(db: Database.Database): WorkoutRow[] {
  const rows = db.prepare(
    `SELECT w.id, w.member_id AS memberId, m.name, w.day, w.note FROM gym_workouts w JOIN gym_members m ON m.id = w.member_id
     WHERE w.removed = 0 AND m.removed = 0 ORDER BY w.day DESC, w.id DESC`,
  ).all() as Omit<WorkoutRow, "reactions">[];
  const reactions = new Map<number, Record<string, number>>();
  for (const r of db.prepare(`SELECT workout_id, emoji, n FROM gym_reactions`).all() as { workout_id: number; emoji: string; n: number }[]) {
    reactions.set(r.workout_id, { ...reactions.get(r.workout_id), [r.emoji]: r.n });
  }
  return rows.map((w) => ({ ...w, reactions: reactions.get(w.id) ?? {} }));
}

export function photos(db: Database.Database): PhotoRow[] {
  return db.prepare(
    `SELECT p.id, p.file, p.kind, m.name, m.id AS memberId, w.day FROM gym_photos p JOIN gym_workouts w ON w.id = p.workout_id JOIN gym_members m ON m.id = w.member_id
     WHERE p.removed = 0 AND w.removed = 0 AND m.removed = 0 ORDER BY p.id DESC`,
  ).all() as PhotoRow[];
}

export function prs(db: Database.Database): PrRow[] {
  return db.prepare(
    `SELECT r.id, m.name, r.exercise, r.weight, r.reps, r.is_pr AS isPr, r.day FROM gym_prs r JOIN gym_members m ON m.id = r.member_id
     WHERE r.removed = 0 AND m.removed = 0 ORDER BY r.id DESC`,
  ).all().map((r) => ({ ...(r as PrRow), isPr: Boolean((r as { isPr: number }).isPr) }));
}

/** The best lift for each exercise (highest estimated one-rep max), whoever did it. */
export function records(db: Database.Database): PrRow[] {
  const best = new Map<string, PrRow & { e1rm: number }>();
  for (const r of db.prepare(
    `SELECT r.id, m.name, r.exercise, r.weight, r.reps, r.e1rm, r.is_pr AS isPr, r.day FROM gym_prs r JOIN gym_members m ON m.id = r.member_id WHERE r.removed = 0 AND m.removed = 0`,
  ).all() as (PrRow & { e1rm: number })[]) {
    const key = r.exercise.toLowerCase();
    if (!best.has(key) || r.e1rm > (best.get(key)?.e1rm ?? 0)) best.set(key, r);
  }
  return [...best.values()].sort((a, b) => a.exercise.localeCompare(b.exercise));
}

export function activity(db: Database.Database, limit = 40): LogRow[] {
  return db.prepare(`SELECT at, text, undo FROM gym_log ORDER BY id DESC LIMIT ?`).all(limit) as LogRow[];
}

/** Every day of the challenge, "2026-12-01" to "2026-12-31". */
export const challengeDays = (): string[] => Array.from({ length: 31 }, (_, i) => `2026-12-${String(i + 1).padStart(2, "0")}`);

export { niceDay };
