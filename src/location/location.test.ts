import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import Database from "better-sqlite3";
import { createLocationTables } from "./schema";
import { applyLocation, currentLocation, parseLocation } from "./store";
import { settings } from "../settings";
import { arrivalMessage, closeGarageAfterLeaving, driveLightsOnArrival, openGarageOnArrival } from "./arrive";
import { createLocationWebhook } from "./webhook";

const T0 = new Date("2026-11-17T01:00:00Z");
const T1 = new Date("2026-11-17T02:00:00Z");

describe("location", () => {
  let db: Database.Database;
  beforeEach(() => {
    db = new Database(":memory:");
    createLocationTables(db);
  });

  it("reads the Shortcut's dictionary, in any capitals, and refuses anything else", () => {
    assert.deepEqual(parseLocation({ kind: "location", place: "Home", event: "ENTER" }), { place: "home", event: "enter" });
    assert.equal(parseLocation({ kind: "location", place: "school", event: "enter" }), null);
    assert.equal(parseLocation({ kind: "location", place: "home", event: "arrive" }), null);
    assert.equal(parseLocation({ kind: "expense", place: "home", event: "enter" }), null);
    assert.equal(parseLocation("home"), null);
    assert.equal(parseLocation(null), null);
  });

  it("enter sets the place, leave goes to Other, and nothing is known at first", () => {
    assert.equal(currentLocation(db, "me"), null);
    assert.equal(applyLocation(db, "me", { place: "gym", event: "enter" }, T0), "Gym");
    assert.deepEqual(currentLocation(db, "me"), { place: "Gym", since: T0.toISOString() });
    assert.equal(applyLocation(db, "me", { place: "gym", event: "leave" }, T1), "Other");
    assert.equal(currentLocation(db, "me")!.since, T1.toISOString());
    assert.equal((db.prepare(`SELECT COUNT(*) FROM location_events`).pluck().get() as number), 2);
  });

  it("a late 'leave work' does not undo the gym", () => {
    applyLocation(db, "me", { place: "work", event: "enter" }, T0);
    applyLocation(db, "me", { place: "gym", event: "enter" }, T0);
    assert.equal(applyLocation(db, "me", { place: "work", event: "leave" }, T1), "Gym");
  });

  it("each person has their own place, and old data moves over", () => {
    applyLocation(db, "me", { place: "gym", event: "enter" }, T0);
    applyLocation(db, "mom", { place: "home", event: "enter" }, T1);
    assert.equal(currentLocation(db, "me")!.place, "Gym");
    assert.equal(currentLocation(db, "mom")!.place, "Home");
    const old = new Database(":memory:");
    old.exec(`CREATE TABLE location_now (id INTEGER PRIMARY KEY CHECK (id = 1), place TEXT NOT NULL, since TEXT NOT NULL);
      INSERT INTO location_now VALUES (1, 'Work', '2026-11-01T00:00:00Z');
      CREATE TABLE location_events (id INTEGER PRIMARY KEY AUTOINCREMENT, place TEXT NOT NULL, event TEXT NOT NULL, received_at TEXT NOT NULL);
      INSERT INTO location_events (place, event, received_at) VALUES ('work', 'enter', '2026-11-01T00:00:00Z');`);
    createLocationTables(old);
    assert.equal(currentLocation(old, "me")!.place, "Work");
    assert.equal(old.prepare(`SELECT person FROM location_events`).pluck().get(), "me");
  });

  it("the webhook answers 202 and stores, or 400 for a body it cannot use", async () => {
    const hook = createLocationWebhook({ db, person: "me", now: () => T0 });
    const ok = await hook({ body: { kind: "location", place: "home", event: "enter" }, rawText: "", log: () => {} });
    assert.equal(ok.status, 202);
    assert.equal(currentLocation(db, "me")!.place, "Home");
    const bad = await hook({ body: undefined, rawText: "hello", log: () => {} });
    assert.equal(bad.status, 400);
    assert.equal(currentLocation(db, "me")!.place, "Home");
  });
});

describe("arriving home opens the garage", () => {
  const ha = (state: string, opener = true) => {
    const pressed: string[] = [];
    return { pressed, client: { garage: async () => ({ state, opener }), pressGarage: async (a: string) => void pressed.push(a) } as never };
  };
  it("presses Open only when the door is closed and the opener is reachable", async () => {
    const cases: [string, boolean, string, string[]][] = [
      ["closed", true, "opened", ["open"]],
      ["open", true, "already open", []],
      ["opening", true, "moving", []],
      ["closed", false, "unreadable", []],
      ["unavailable", true, "unreadable", []],
    ];
    for (const [state, opener, result, pressed] of cases) {
      const h = ha(state, opener);
      assert.equal(await openGarageOnArrival(h.client), result);
      assert.deepEqual(h.pressed, pressed);
    }
  });
  it("only 'enter home' triggers it", async () => {
    let n = 0;
    const db = new Database(":memory:");
    createLocationTables(db);
    const hook = createLocationWebhook({ db, person: "me", now: () => T0, onArriveHome: () => void n++ });
    for (const [place, event] of [["gym", "enter"], ["home", "leave"], ["home", "enter"]]) await hook({ body: { kind: "location", place, event }, rawText: "", log: () => {} });
    assert.equal(n, 1);
  });
});

describe("arriving home turns the driveway lights on (Home Assistant decides if it is night)", () => {
  it("runs the Home Assistant script and passes on what it did", async () => {
    for (const result of ["on", "already on", "daytime", "offline"]) {
      const asked: string[] = [];
      assert.equal(await driveLightsOnArrival({ runScript: async (e: string) => (asked.push(e), result) } as never), result);
      assert.deepEqual(asked, ["script.arrive_home_night_lights"]);
    }
    assert.equal(await driveLightsOnArrival({ runScript: async () => "something odd" } as never), "failed");
    assert.equal(await driveLightsOnArrival({ runScript: async () => { throw new Error("down"); } } as never), "failed");
  });
  it("is a setting for each person: on for me, off for the others", () => {
    assert.equal(settings.bool("location.lights_on_arrive.me"), true);
    assert.equal(settings.bool("location.lights_on_arrive.mom"), false);
    assert.equal(settings.bool("location.lights_on_arrive.sukhleen"), false);
  });
  it("the Telegram message says when the driveway lights are offline, and stays quiet otherwise", () => {
    assert.equal(arrivalMessage("You're", "opened", "on"), "🏠 You're home: opening the garage.");
    assert.equal(arrivalMessage("You're", "opened", "offline"), "🏠 You're home: opening the garage. The driveway lights are offline, so I left them.");
    assert.equal(arrivalMessage("You're", "failed", "offline"), "🏠 You're home, but I couldn't open the garage. The driveway lights are offline, so I left them.");
    assert.equal(arrivalMessage("You're", "already open", "offline"), "🏠 You're home. The driveway lights are offline, so I left them.");
    assert.equal(arrivalMessage("You're", null, "offline"), "🏠 You're home. The driveway lights are offline, so I left them.");
    assert.equal(arrivalMessage("You're", "opened", "failed"), "🏠 You're home: opening the garage. I couldn't check the driveway lights.");
    assert.equal(arrivalMessage("You're", "already open", "on"), null);
    assert.equal(arrivalMessage("You're", "already open", "daytime"), null);
    assert.equal(arrivalMessage("You're", null, null), null);
  });
});

describe("leaving home closes a garage that was just opened", () => {
  const fake = (state: string, ageMs: number | null, opener = true) => {
    const pressed: string[] = [];
    return { pressed, ha: { garage: async () => ({ state, opener }), garageStateAgeMs: async () => ageMs, pressGarage: async (a: string) => void pressed.push(a) } as never };
  };
  const go = (h: ReturnType<typeof fake>, stillAway = true) => closeGarageAfterLeaving(h.ha, { stillAway: () => stillAway, sleep: async () => {} });

  it("closes it when it is open and was opened under 3 minutes ago", async () => {
    const h = fake("open", 90_000);
    assert.equal(await go(h), "closed");
    assert.deepEqual(h.pressed, ["close"]);
  });
  it("leaves it alone when it has been open longer, is closed, is moving, or cannot be read", async () => {
    const cases: [string, number | null, boolean, string][] = [
      ["open", 4 * 60_000, true, "opened a while ago"],
      ["closed", 5000, true, "not open"],
      ["closing", 5000, true, "not open"],
      ["open", null, true, "unreadable"],
      ["open", 5000, false, "unreadable"],
      ["unavailable", 5000, true, "unreadable"],
    ];
    for (const [state, age, opener, result] of cases) {
      const h = fake(state, age, opener);
      assert.equal(await go(h), result, `${state} ${age}`);
      assert.deepEqual(h.pressed, []);
    }
  });
  it("does nothing if they are back home after the wait", async () => {
    const h = fake("open", 1000);
    assert.equal(await go(h, false), "back home");
    assert.deepEqual(h.pressed, []);
  });
  it("only 'leave home' triggers it", async () => {
    let left = 0;
    const db = new Database(":memory:");
    createLocationTables(db);
    const hook = createLocationWebhook({ db, person: "mom", now: () => T0, onLeaveHome: () => void left++ });
    for (const [place, event] of [["gym", "leave"], ["home", "enter"], ["home", "leave"]]) await hook({ body: { kind: "location", place, event }, rawText: "", log: () => {} });
    assert.equal(left, 1);
  });
});

import { parseDriving, applyDriving, currentDriving } from "./store";
import { createLocationTables as mk } from "./schema";
describe("driving (CarPlay)", () => {
  it("reads start and stop, nothing else", () => {
    assert.deepEqual(parseDriving({ kind: "driving", event: "start" }), { driving: true });
    assert.deepEqual(parseDriving({ kind: "driving", event: "STOP" }), { driving: false });
    assert.equal(parseDriving({ kind: "driving", event: "go" }), null);
    assert.equal(parseDriving({ kind: "location", event: "start" }), null);
  });
  it("keeps the time of the first start", () => {
    const db = new Database(":memory:"); mk(db);
    applyDriving(db, "me", true, new Date("2026-12-14T01:00:00Z"));
    applyDriving(db, "me", true, new Date("2026-12-14T01:05:00Z"));
    assert.deepEqual(currentDriving(db, "me"), { driving: true, since: "2026-12-14T01:00:00.000Z" });
    applyDriving(db, "me", false, new Date("2026-12-14T01:30:00Z"));
    assert.equal(currentDriving(db, "me")?.driving, false);
  });
});
