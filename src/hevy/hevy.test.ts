import assert from "node:assert/strict";
import { describe, it } from "node:test";
import Database from "better-sqlite3";
import { createHevyTables, saveWorkouts, training, trainingLine, workoutsText, lastSync } from "./store";
import { fetchWorkouts, parseWorkouts } from "./sync";

const answer = `Here you go:\n{"workouts":[{"id":"a","title":"Leg Day","start":"2026-12-15T10:12:00Z","end":"2026-12-15T10:50:00Z","exercises":[{"name":"Squat","sets":[{"kg":40,"reps":9},{"kg":50,"reps":9}]}]},{"id":"b","title":"Pull","start":"2026-12-12T01:32:00Z","end":null,"exercises":[]},{"id":"bad","title":"x","start":"nope"}]}`;
const db = () => {
  const d = new Database(":memory:");
  createHevyTables(d);
  return d;
};
const NOW = new Date("2026-12-16T02:00:00Z"); // Wednesday 13:00 in Sydney

describe("hevy", () => {
  it("reads workouts out of the answer and skips broken ones", () => {
    const w = parseWorkouts(answer)!;
    assert.equal(w.length, 2);
    assert.equal(w[0].exercises[0].sets[1].kg, 50);
    assert.equal(w[1].endedAt, null);
    assert.equal(parseWorkouts("sorry, no access"), null);
  });

  it("counts days since and days this week (week starts Monday, Sydney time)", () => {
    const d = db();
    saveWorkouts(d, parseWorkouts(answer)!, NOW);
    const t = training(d, NOW);
    assert.equal(t.daysSince, 1); // Tue 15 Dec 21:12 Sydney
    assert.equal(t.daysThisWeek, 1); // Sat 12 Dec was last week
    assert.match(trainingLine(d, NOW), /Last trained Tuesday 15 Dec \(Leg Day\), yesterday\. 1 day trained this week\./);
    assert.match(workoutsText(d, NOW), /Squat 40kg x9, 50kg x9/);
    assert.ok(lastSync(d));
  });

  it("says so when there is nothing yet, and saving twice does not double up", () => {
    const d = db();
    assert.match(trainingLine(d, NOW), /No workouts/);
    saveWorkouts(d, parseWorkouts(answer)!, NOW);
    saveWorkouts(d, parseWorkouts(answer)!, NOW);
    assert.equal((d.prepare("SELECT count(*) c FROM hevy_workouts").get() as { c: number }).c, 2);
  });

  it("fetchWorkouts fails loudly when the answer is not JSON", async () => {
    await assert.rejects(fetchWorkouts(async () => "I can't reach Hevy"), /not usable/);
    assert.equal((await fetchWorkouts(async () => answer)).length, 2);
  });
});
