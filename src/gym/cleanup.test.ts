import assert from "node:assert/strict";
import { it } from "node:test";
import Database from "better-sqlite3";
import { createAllTables } from "../schema";
import { addMember, logPr, logWorkout, react } from "./gym";

it("retires the old gym gate and visitor flags on startup without losing challenge data", (t) => {
  const db = new Database(":memory:");
  t.after(() => db.close());
  const obsolete = () => db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('gym_gate', 'gym_flagged')").all();
  createAllTables(db);
  assert.deepEqual(obsolete(), []);

  const now = new Date("2026-12-05T02:00:00Z");
  const member = addMember(db, "Alex", now);
  assert.ok(member.ok);
  const memberId = member.id;
  const workout = logWorkout(db, { memberId, day: "2026-12-05", note: "Leg day", photo: { file: "test.jpg", kind: "workout" } }, now);
  assert.ok(workout.ok);
  assert.ok(react(db, workout.workoutId, "🔥").ok);
  assert.ok(logPr(db, { memberId, exercise: "Squat", weight: 90, reps: 5 }, now).ok);
  const tables = ["gym_members", "gym_workouts", "gym_photos", "gym_reactions", "gym_prs", "gym_log"];
  const snapshot = () => tables.map((table) => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all());
  const before = snapshot();
  assert.ok(before.every((rows) => rows.length > 0));

  db.exec(`
    CREATE TABLE gym_gate (member_id INTEGER NOT NULL, kind TEXT NOT NULL, tries INTEGER NOT NULL DEFAULT 0,
      pass_until TEXT, first_at TEXT, PRIMARY KEY (member_id, kind));
    CREATE TABLE gym_flagged (ip TEXT PRIMARY KEY, member_id INTEGER NOT NULL, at TEXT NOT NULL);
    INSERT INTO gym_gate VALUES (1, 'workout', 2, NULL, '2026-12-05T02:00:00Z');
    INSERT INTO gym_flagged VALUES ('192.0.2.1', 1, '2026-12-05T02:00:00Z');
  `);
  for (let startup = 0; startup < 2; startup++) {
    createAllTables(db);
    assert.deepEqual(obsolete(), []);
    assert.deepEqual(snapshot(), before);
  }
});
