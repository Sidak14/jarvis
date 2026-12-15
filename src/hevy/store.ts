import type Database from "better-sqlite3";

// Hevy workouts, kept as a read-only copy (the job in jobs/hevy.ts refreshes it; nothing here talks to Hevy).

export interface HevyExercise {
  name: string;
  sets: { kg: number | null; reps: number | null }[];
}
export interface HevyWorkout {
  id: string;
  title: string;
  startedAt: string; // ISO
  endedAt: string | null;
  exercises: HevyExercise[];
}

const TZ = "Australia/Sydney";
const day = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);

export function createHevyTables(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS hevy_workouts (
      id         TEXT PRIMARY KEY,
      title      TEXT NOT NULL,
      started_at TEXT NOT NULL,
      ended_at   TEXT,
      exercises  TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS hevy_sync (id INTEGER PRIMARY KEY CHECK (id = 1), synced_at TEXT NOT NULL);
  `);
}

/** Replace the copy of the last few weeks with what Hevy just said (older rows are kept). */
export function saveWorkouts(db: Database.Database, workouts: HevyWorkout[], now: Date): void {
  const put = db.prepare(`INSERT INTO hevy_workouts (id, title, started_at, ended_at, exercises) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET title = excluded.title, started_at = excluded.started_at, ended_at = excluded.ended_at, exercises = excluded.exercises`);
  db.transaction(() => {
    for (const w of workouts) put.run(w.id, w.title, w.startedAt, w.endedAt, JSON.stringify(w.exercises));
    db.prepare(`INSERT INTO hevy_sync (id, synced_at) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET synced_at = excluded.synced_at`).run(now.toISOString());
  })();
}

export function lastSync(db: Database.Database): Date | null {
  const r = db.prepare(`SELECT synced_at FROM hevy_sync WHERE id = 1`).get() as { synced_at: string } | undefined;
  return r ? new Date(r.synced_at) : null;
}

export function recentWorkouts(db: Database.Database, limit = 10): HevyWorkout[] {
  const rows = db.prepare(`SELECT id, title, started_at, ended_at, exercises FROM hevy_workouts ORDER BY started_at DESC LIMIT ?`).all(limit) as { id: string; title: string; started_at: string; ended_at: string | null; exercises: string }[];
  return rows.map((r) => ({ id: r.id, title: r.title, startedAt: r.started_at, endedAt: r.ended_at, exercises: JSON.parse(r.exercises) as HevyExercise[] }));
}

export interface Training {
  lastAt: Date | null;
  lastTitle: string | null;
  /** Whole Sydney days since the last workout (0 = today). */
  daysSince: number | null;
  /** Different days trained this week (the week starts on Monday, Sydney time). */
  daysThisWeek: number;
}

export function training(db: Database.Database, now: Date): Training {
  const rows = recentWorkouts(db, 60);
  if (!rows.length) return { lastAt: null, lastTitle: null, daysSince: null, daysThisWeek: 0 };
  const today = day(now);
  const midnight = (s: string) => Date.parse(`${s}T00:00:00Z`);
  const dow = (new Date(midnight(today)).getUTCDay() + 6) % 7; // Monday = 0
  const weekStart = midnight(today) - dow * 86_400_000;
  const days = new Set(rows.map((w) => day(new Date(w.startedAt))).filter((d) => midnight(d) >= weekStart && midnight(d) <= midnight(today)));
  const last = rows[0];
  return { lastAt: new Date(last.startedAt), lastTitle: last.title, daysSince: Math.round((midnight(today) - midnight(day(new Date(last.startedAt)))) / 86_400_000), daysThisWeek: days.size };
}

const weekday = (d: Date) => new Intl.DateTimeFormat("en-AU", { timeZone: TZ, weekday: "long", day: "numeric", month: "short" }).format(d);

/** "Last trained Tuesday 15 Dec (Leg Day), 2 days ago. 1 day this week." */
export function trainingLine(db: Database.Database, now: Date): string {
  const t = training(db, now);
  if (!t.lastAt || t.daysSince === null) return "No workouts from Hevy yet.";
  const ago = t.daysSince === 0 ? "today" : t.daysSince === 1 ? "yesterday" : `${t.daysSince} days ago`;
  return `Last trained ${weekday(t.lastAt)} (${t.lastTitle}), ${ago}. ${t.daysThisWeek} day${t.daysThisWeek === 1 ? "" : "s"} trained this week.`;
}

const kgText = (n: number | null) => (n === null ? "" : `${n}`);

/** The last few workouts in plain words (for the assistant). */
export function workoutsText(db: Database.Database, now: Date, limit = 5): string {
  const list = recentWorkouts(db, limit);
  if (!list.length) return trainingLine(db, now);
  const body = list
    .map((w) => `${weekday(new Date(w.startedAt))}: ${w.title}. ${w.exercises.map((e) => `${e.name} ${e.sets.map((s) => `${kgText(s.kg)}kg x${s.reps ?? "?"}`).join(", ")}`).join("; ")}`)
    .join("\n");
  return `${trainingLine(db, now)}\n${body}`;
}
