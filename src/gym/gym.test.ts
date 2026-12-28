import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import Database from "better-sqlite3";
import { addMember, closedReason, createGymTables, logPr, logWorkout, oneRepMax, react, removeItem, restoreItem, standings, streak, activity, records } from "./gym";
import { config } from "../config";
import { gymPage } from "./page";
import { PHOTO_DIR, isPhotoFile, sniff } from "./photos";

const DEC5 = new Date("2026-12-05T02:00:00Z"); // 5 Dec, midday in Sydney
const fresh = () => {
  const db = new Database(":memory:");
  createGymTables(db);
  return db;
};
const member = (db: Database.Database, name: string) => (addMember(db, name, DEC5) as { id: number }).id;
const workout = (db: Database.Database, memberId: number, day: string) => logWorkout(db, { memberId, day, note: "" }, DEC5);

describe("gym challenge", () => {
  it("opens only during December (Sydney time)", () => {
    assert.equal(closedReason(DEC5), null);
    assert.match(closedReason(new Date("2026-11-30T10:00:00Z")) ?? "", /starts/); // 30 Nov 21:00 in Sydney
    assert.equal(closedReason(new Date("2026-12-31T12:00:00Z")), null); // still 31 Dec in Sydney until 13:00Z
    assert.match(closedReason(new Date("2026-12-31T14:00:00Z")) ?? "", /over/); // already 1 Jan in Sydney
  });

  it("adds members once, ignoring case, and adds a removed one back", () => {
    const db = fresh();
    const id = member(db, "Rijul");
    assert.equal(addMember(db, "  rijul ", DEC5).ok, false);
    assert.equal(addMember(db, "", DEC5).ok, false);
    removeItem(db, "member", id, DEC5);
    assert.equal(standings(db, DEC5).length, 0);
    assert.deepEqual(addMember(db, "Rijul", DEC5), { ok: true, id });
    assert.equal(standings(db, DEC5).length, 1);
  });

  it("counts one workout per person per day; a second log only adds to it", () => {
    const db = fresh();
    const a = member(db, "A");
    const first = workout(db, a, "2026-12-02") as { counted: boolean; workoutId: number };
    const again = logWorkout(db, { memberId: a, day: "2026-12-02", note: "legs", photo: { file: "x.jpg", kind: "progress" } }, DEC5) as { counted: boolean; workoutId: number };
    assert.equal(first.counted, true);
    assert.equal(again.counted, false);
    assert.equal(again.workoutId, first.workoutId);
    assert.equal(standings(db, DEC5)[0].count, 1);
  });

  it("rejects dates outside the challenge, in the future, or from a removed person", () => {
    const db = fresh();
    const a = member(db, "A");
    assert.equal(workout(db, a, "2026-11-30").ok, false);
    assert.equal(workout(db, a, "2026-12-06").ok, false);
    assert.equal(workout(db, a, "not a date").ok, false);
    assert.equal(workout(db, a, "2026-12-05").ok, true);
    assert.equal(workout(db, 999, "2026-12-05").ok, false);
    assert.equal(logWorkout(db, { memberId: a, day: "2026-12-05", note: "", photo: { file: "x.jpg", kind: "nope" } }, DEC5).ok, false);
  });

  it("ranks by workouts with shared ranks, and marks the two fewest", () => {
    const db = fresh();
    const ids = ["Ann", "Bob", "Cat", "Dan", "Eve"].map((n) => member(db, n));
    [["2026-12-01", "2026-12-02", "2026-12-03"], ["2026-12-01", "2026-12-02", "2026-12-03"], ["2026-12-01", "2026-12-02"], ["2026-12-01"], []].forEach((days, i) => days.forEach((d) => workout(db, ids[i], d)));
    const s = standings(db, DEC5);
    assert.deepEqual(s.map((r) => [r.name, r.count, r.rank, r.zone]), [["Ann", 3, 1, false], ["Bob", 3, 1, false], ["Cat", 2, 3, false], ["Dan", 1, 4, true], ["Eve", 0, 5, true]]);
  });

  it("includes everyone tied for the second-fewest, and marks nobody when that would be everybody", () => {
    const db = fresh();
    const ids = ["Ann", "Bob", "Cat", "Dan"].map((n) => member(db, n));
    assert.equal(standings(db, DEC5).some((r) => r.zone), false); // all on 0
    workout(db, ids[0], "2026-12-01");
    workout(db, ids[0], "2026-12-02");
    assert.equal(standings(db, DEC5).filter((r) => r.zone).length, 3); // Bob, Cat, Dan all on 0
  });

  it("works out streaks", () => {
    assert.equal(streak(new Set(["2026-12-03", "2026-12-04", "2026-12-05"]), "2026-12-05"), 3);
    assert.equal(streak(new Set(["2026-12-03", "2026-12-04"]), "2026-12-05"), 2); // today not done yet
    assert.equal(streak(new Set(["2026-12-01"]), "2026-12-05"), 0);
  });

  it("removing hides things and writes to the activity log; undo brings them back", () => {
    const db = fresh();
    const a = member(db, "A");
    const w = workout(db, a, "2026-12-02") as { workoutId: number };
    assert.equal(removeItem(db, "workout", w.workoutId, DEC5).ok, true);
    assert.equal(standings(db, DEC5)[0].count, 0);
    assert.equal(removeItem(db, "workout", w.workoutId, DEC5).ok, false);
    const undo = activity(db).find((l) => l.undo);
    assert.equal(undo?.undo, `workout:${w.workoutId}`);
    assert.equal(restoreItem(db, "workout", w.workoutId, DEC5).ok, true);
    assert.equal(standings(db, DEC5)[0].count, 1);
    assert.equal(removeItem(db, "bogus", 1, DEC5).ok, false);
  });

  it("reactions count up and only work on live workouts", () => {
    const db = fresh();
    const a = member(db, "A");
    const w = (workout(db, a, "2026-12-02") as { workoutId: number }).workoutId;
    assert.deepEqual(react(db, w, "💪"), { ok: true, n: 1 });
    assert.deepEqual(react(db, w, "💪"), { ok: true, n: 2 });
    assert.equal(react(db, w, "🍕").ok, false);
    assert.equal(react(db, 999, "💪").ok, false);
  });

  it("celebrates a PR only when the person beats their own best on that exercise", () => {
    const db = fresh();
    const a = member(db, "A");
    const b = member(db, "B");
    const lift = (id: number, exercise: string, weight: number, reps = 1) => logPr(db, { memberId: id, exercise, weight, reps }, DEC5) as { ok: true; isPr: boolean; firstTime: boolean };
    assert.deepEqual([lift(a, "Dumbbell bench press", 30).isPr, lift(a, "Dumbbell bench press", 30).firstTime], [false, false]); // first one is the baseline (2nd equal is no PR)
    assert.equal(lift(a, "dumbbell bench press", 32.5).isPr, true); // same exercise, different case
    assert.equal(lift(a, "Dumbbell bench press", 32.5).isPr, false); // equal is not a PR
    assert.equal(lift(a, "Dumbbell bench press", 20).isPr, false);
    assert.equal(lift(b, "Dumbbell bench press", 10).firstTime, true); // someone else's best does not matter
    assert.equal(lift(a, "Squat", 100).isPr, false); // another exercise starts fresh
    assert.equal(lift(a, "Squat", 80, 8).isPr, true); // 80 x 8 is about a 101 kg one-rep max, just over 100
    assert.equal(records(db).find((r) => r.exercise === "Squat")?.weight, 80); // the best by estimated one-rep max
  });

  it("compares sets by estimated one-rep max, and rejects bad lifts", () => {
    assert.equal(oneRepMax(100, 1), 100);
    assert.ok(Math.abs(oneRepMax(60, 6) - 72) < 0.001);
    const db = fresh();
    const a = member(db, "A");
    for (const bad of [{ exercise: "x", weight: 10 }, { exercise: "Squat", weight: 0 }, { exercise: "Squat", weight: 5000 }, { exercise: "Squat", weight: 50, reps: 2.5 }, { exercise: "Squat", weight: "abc" }]) {
      assert.equal(logPr(db, { memberId: a, reps: 1, ...bad }, DEC5).ok, false);
    }
  });

  it("only accepts real JPEG, PNG and HEIC bytes, and only our own file names", () => {
    assert.equal(sniff(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0, 0])), "jpeg");
    assert.equal(sniff(Buffer.from("<html><script>alert(1)</script></html>")), null);
    assert.equal(sniff(Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypheic"), Buffer.alloc(8)])), "heic");
    assert.equal(isPhotoFile("0123456789abcdef01234567.jpg"), true);
    assert.equal(isPhotoFile("../../.env"), false);
    assert.equal(isPhotoFile("0123456789abcdef01234567.html"), false);
  });

  it("renders the page with leaderboard, forfeit zone, and escapes names", () => {
    const db = fresh();
    const ids = ["Ann", "Bob", "Cat", "<script>x</script>"].map((n) => member(db, n));
    workout(db, ids[0], "2026-12-02");
    workout(db, ids[1], "2026-12-02");
    const html = gymPage(db, DEC5, "/gym-challenge/abc");
    assert.match(html, /Leaderboard/);
    assert.match(html, /forfeit zone/);
    assert.match(html, /There is a forfeit|fewest workouts/);
    assert.ok(!html.includes("<script>x</script>"));
    assert.ok(html.includes("&lt;script&gt;x"));
    assert.ok(!/what the forfeit is/i.test(html));
  });

  it("shows the days one week at a time, starting on the current week", () => {
    const db = fresh();
    const a = member(db, "Ann");
    workout(db, a, "2026-12-02");
    workout(db, a, "2026-12-05");
    const html = gymPage(db, new Date("2026-12-10T02:00:00Z"), "/gym-challenge");
    assert.equal((html.match(/class="wk"/g) ?? []).length, 5);
    assert.match(html, /data-current="1"/); // 10 Dec is in week 2
    assert.match(html, /data-title="Week 1" data-range="1–7 Dec"/);
    assert.match(html, /data-title="Week 5" data-range="29–31 Dec"/);
    assert.match(html, /This week has not started yet/); // weeks 3 to 5
  });

  it("locks the forms and names the forfeit pair once December is over", () => {
    const db = fresh();
    ["Ann", "Bob", "Cat"].forEach((n, i) => { const id = member(db, n); for (let d = 0; d <= i; d++) workout(db, id, `2026-12-0${d + 1}`); });
    const html = gymPage(db, new Date("2027-01-02T00:00:00Z"), "/gym-challenge/abc");
    assert.match(html, /The challenge is over/);
    assert.match(html, /<b>Bob and Ann<\/b> face the forfeit/);
    const cells = html.match(/<button type="button" class="cell[^>]*>/g) ?? [];
    assert.ok(cells.length > 0 && cells.every((c) => c.includes(" disabled")), "no cell can be tapped to log a workout");
    assert.ok(!html.includes('id="pr-form"'));
  });
});

it("accepts the first workout and lift for everyone, even on a shared connection", async (t) => {
  // The routes bind the database at import time. Keep this test isolated from the configured database.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gym-test-"));
  const original = config.DB_PATH;
  config.DB_PATH = path.join(dir, "test.db");
  let testDb: Database.Database | undefined;
  t.after(() => {
    testDb?.close();
    config.DB_PATH = original;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const { db } = await import("../db");
  assert.equal(db.name, config.DB_PATH);
  testDb = db;
  const { gymRoutes } = await import("./routes");
  t.mock.timers.enable({ apis: ["Date"], now: DEC5 });

  const headers = { "cf-connecting-ip": "203.0.113.9" };
  assert.equal((await gymRoutes.request("/login", { method: "POST" })).status, 404);
  assert.equal((await gymRoutes.request("/photo/invalid.jpg")).status, 404);
  const crossSite = await gymRoutes.request("/api/lift", { method: "POST", headers: { ...headers, "sec-fetch-site": "cross-site" } });
  assert.equal(crossSite.status, 403);
  const names = ["Saju", "Sajid", "Nav", "Rijul"];
  const ids = names.map((name) => member(db, name));

  for (const memberId of ids) {
    const body = new FormData();
    body.set("memberId", String(memberId));
    body.set("day", "2026-12-05");
    const log = await gymRoutes.request("/log", { method: "POST", headers, body });
    assert.equal(log.status, 200);
    assert.equal((await log.json()).counted, true);
    const lift = await gymRoutes.request("/api/lift", {
      method: "POST", headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ memberId, exercise: "Squat", weight: 80, reps: 5 }),
    });
    assert.equal(lift.status, 200);
    assert.equal((await lift.json()).firstTime, true);
  }
  assert.deepEqual(standings(db, DEC5).map((r) => r.rank), [1, 1, 1, 1]);

  const page = await gymRoutes.request("/", { headers });
  assert.equal(page.status, 200);
  const html = await page.text();
  for (const name of names) assert.ok(html.includes(name));
  assert.equal(page.headers.get("set-cookie"), null);
  assert.doesNotMatch(html, /password|gym_session|🤡|PRANKED|FLAGGED|id="prank"/);
  const other = await gymRoutes.request("/", { headers: { "cf-connecting-ip": "203.0.113.11" } });
  assert.equal(await other.text(), html);

  // Serve a fixture without touching the real photo directory.
  const file = "0123456789abcdef01234567.jpg";
  const fixture = path.join(PHOTO_DIR, file);
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  const exists = t.mock.method(fs, "existsSync", (name: fs.PathLike) => name === fixture);
  const read = t.mock.method(fs, "readFileSync", (name: fs.PathLike) => {
    assert.equal(name, fixture);
    return jpeg;
  });
  const photo = await gymRoutes.request("/photo/" + file);
  exists.mock.restore();
  read.mock.restore();
  assert.equal(photo.status, 200);
  assert.equal(photo.headers.get("content-type"), "image/jpeg");
  assert.deepEqual(Buffer.from(await photo.arrayBuffer()), jpeg);
});
