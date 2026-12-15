import assert from "node:assert/strict";
import { describe, it } from "node:test";
import Database from "better-sqlite3";
import { addMember, closedReason, createGymTables, flagVisitor, isFlagged, logPr, logWorkout, oneRepMax, prankGate, prankNeeds, react, removeItem, restoreItem, standings, streak, activity, records } from "./gym";
import { gymPage } from "./page";
import { isPhotoFile, sniff } from "./photos";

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

describe("the clown rule (Saju and Nav)", () => {
  const at = (s: string) => new Date(`2026-12-05T02:00:${s}Z`);
  it("turns his first two workouts away and lets the third through with the message", () => {
    const db = fresh();
    const s = member(db, "Saju");
    assert.deepEqual(prankGate(db, s, "workout", at("00")), { block: true, text: "nah doesn't count. Do it 2 more times" });
    assert.deepEqual(prankGate(db, s, "workout", at("10")), { block: true, text: "nah doesn't count. Do it 1 more time" });
    assert.deepEqual(prankGate(db, s, "workout", at("20")), { block: false, text: "yea fuck you cunt" });
  });
  it("lets the photos of that third workout through without counting again, then starts over for the next one", () => {
    const db = fresh();
    const s = member(db, "saju");
    for (const t of ["00", "10", "20"]) prankGate(db, s, "workout", at(t));
    assert.equal(prankGate(db, s, "workout", at("30")), null, "a second photo in the same go");
    assert.equal(prankGate(db, s, "workout", at("40")), null);
    const later = new Date("2026-12-05T02:05:00Z");
    assert.equal(prankGate(db, s, "workout", later)?.block, true, "the next workout starts at one again");
  });
  it("counts workouts and PRs separately, and only for Saju", () => {
    const db = fresh();
    const s = member(db, "Saju");
    const other = member(db, "Rijul");
    prankGate(db, s, "workout", at("00"));
    assert.equal(prankGate(db, s, "pr", at("05"))?.text, "nah doesn't count. Do it 2 more times");
    assert.equal(prankGate(db, other, "workout", at("06")), null);
    assert.equal(prankGate(db, other, "pr", at("07")), null);
    assert.equal(prankGate(db, 999, "workout", at("08")), null);
  });
  it("leaves him alone when the challenge is closed", () => {
    const db = fresh();
    const s = member(db, "Saju");
    assert.equal(prankGate(db, s, "workout", new Date("2027-01-05T02:00:00Z")), null);
  });
  it("treats Nav the same way, but not a name that only starts with Nav", () => {
    const db = fresh();
    const nav = member(db, "Nav");
    const navsirat = member(db, "Navsirat");
    assert.equal(prankGate(db, nav, "workout", at("00"))?.text, "nah doesn't count. Do it 2 more times");
    assert.equal(prankGate(db, nav, "workout", at("10"))?.text, "nah doesn't count. Do it 1 more time");
    assert.equal(prankGate(db, nav, "workout", at("20"))?.text, "yea fuck you cunt");
    assert.equal(prankGate(db, navsirat, "workout", at("30")), null);
  });
  it("puts a clown next to their names, and in place of the medal, and nobody else's", () => {
    const db = fresh();
    const [s, n, r] = [member(db, "Saju"), member(db, "Nav"), member(db, "Rijul")];
    for (const id of [s, n, r]) workout(db, id, "2026-12-02");
    workout(db, r, "2026-12-03");
    const html = gymPage(db, DEC5, "/bypass/gym-challenge");
    assert.match(html, /Saju 🤡/);
    assert.match(html, /Nav 🤡/);
    assert.doesNotMatch(html, /Rijul 🤡/);
    assert.doesNotMatch(html, /class="tag clown"/, "no highlight behind it");
    assert.match(html, /<span class="rank">🥇<\/span>/, "Rijul is first and keeps his medal");
    assert.equal((html.match(/<span class="rank">🤡<\/span>/g) ?? []).length, 2, "Saju and Nav show a clown in the rank slot");
  });
});

describe("the clown rule on the page", () => {
  it("gives the page the pranked members' ids, a pop-up for the message, and the click rules", () => {
    const db = fresh();
    member(db, "Rijul");
    const nav = member(db, "Nav");
    const saju = member(db, "Saju");
    const html = gymPage(db, DEC5, "/bypass/gym-challenge");
    assert.ok(html.includes(`var PRANKED = [${nav},${saju}];`));
    assert.match(html, /id="prank"/);
    assert.match(html, /Math\.random\(\) < 0\.4\) \{ e\.preventDefault\(\); e\.stopImmediatePropagation\(\); return/);
    for (const t of ["yea u missed, like your dad should've", "Ooop, missed again", "Too slow cunt hurry up", "Don't touch me"]) assert.ok(html.includes(t), t);
    assert.match(html, /Math\.random\(\) < 0\.8\) \{ e\.preventDefault\(\); e\.stopImmediatePropagation\(\); dodge\(t\)/, "a click that makes the button run away does not count");
    assert.match(html, /Yea keep clicking, it will work eventually/);
    assert.match(html, /recentClicks\.length >= 5/);
    assert.match(html, /\$\("#prank-ok"\)\.addEventListener\("click", reload\)/);
  });
  it("gives nobody a clown id when neither is in", () => {
    const db = fresh();
    member(db, "Rijul");
    assert.ok(gymPage(db, DEC5, "/bypass/gym-challenge").includes("var PRANKED = [];"));
  });
});

describe("the clown rule, round two", () => {
  const at = (min: number) => new Date(Date.parse("2026-12-05T02:00:00Z") + min * 60_000);
  it("starts the three tries again 30 minutes after the first one", () => {
    const db = fresh();
    const s = member(db, "Saju");
    assert.equal(prankGate(db, s, "workout", at(0))?.text, "nah doesn't count. Do it 2 more times");
    assert.equal(prankGate(db, s, "workout", at(20))?.text, "nah doesn't count. Do it 1 more time");
    // the third try, 31 minutes after the first: the count was wiped, so it is a first try again
    assert.equal(prankGate(db, s, "workout", at(31))?.text, "nah doesn't count. Do it 2 more times");
    assert.equal(prankGate(db, s, "workout", at(40))?.text, "nah doesn't count. Do it 1 more time");
    assert.equal(prankGate(db, s, "workout", at(50))?.text, "yea fuck you cunt");
  });
  it("needs a photo and a note from them, but not once the third try is through, and not from anyone else", () => {
    const db = fresh();
    const s = member(db, "Nav");
    const other = member(db, "Rijul");
    assert.match(prankNeeds(db, s, "legs", false, at(0)) ?? "", /photo and write what you did/);
    assert.match(prankNeeds(db, s, "", true, at(0)) ?? "", /photo and write/);
    assert.match(prankNeeds(db, s, "   ", true, at(0)) ?? "", /photo and write/);
    assert.equal(prankNeeds(db, s, "legs", true, at(0)), null);
    assert.equal(prankNeeds(db, other, "", false, at(0)), null);
    for (const m of [0, 1, 2]) prankGate(db, s, "workout", at(m));
    assert.equal(prankNeeds(db, s, "", true, at(3)), null, "the photos that follow the third try go through");
  });
  it("remembers an address that tried to log as one of them, and nobody else's", () => {
    const db = fresh();
    const s = member(db, "Saju");
    const other = member(db, "Rijul");
    assert.equal(isFlagged(db, "203.0.113.9"), false);
    flagVisitor(db, "203.0.113.9", other, at(0));
    assert.equal(isFlagged(db, "203.0.113.9"), false, "logging as someone else does nothing");
    flagVisitor(db, "203.0.113.9", s, at(0));
    flagVisitor(db, "203.0.113.9", s, at(1));
    assert.equal(isFlagged(db, "203.0.113.9"), true);
    assert.equal(isFlagged(db, "203.0.113.10"), false);
    assert.equal(db.prepare(`SELECT count(*) AS n FROM gym_flagged`).get()?.valueOf() !== undefined, true);
  });
  it("tells the page when the visitor is marked, and has the new layout", () => {
    const db = fresh();
    member(db, "Saju");
    const plain = gymPage(db, DEC5, "/g");
    const marked = gymPage(db, DEC5, "/g", true);
    assert.ok(plain.includes("var FLAGGED = false;") && marked.includes("var FLAGGED = true;"));
    assert.ok(!marked.includes("jerk your phone") && !marked.includes("devicemotion"), "the shake pop-up is gone");
    assert.match(marked, /Gym Challenge 🏋️/);
    assert.doesNotMatch(marked, /id="log" class="tab"|href="#log"/, "no Log tab");
    assert.match(marked, /id="logm"/);
    assert.doesNotMatch(marked, /href="#log"/, "there is no separate Log tab any more");
  });
  it("clears what was typed when one of them is chosen from the dropdown", () => {
    const html = gymPage(fresh(), DEC5, "/g");
    assert.match(html, /if \(PRANKED\.indexOf\(Number\(s\.value\)\) >= 0\) clearForms\(\);/);
  });
});
