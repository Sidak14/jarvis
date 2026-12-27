import assert from "node:assert/strict";
import { describe, it } from "node:test";
import Database from "better-sqlite3";
import { resolvePlaceNow } from "../agent/tools";
import { createAllTables } from "../schema";
import { applyPosition, currentPosition } from "./store";
import { createFindMy, parseFix, updateFromFindMy } from "./findmy";

const NOW = new Date("2026-12-28T02:00:00Z");
const ago = (min: number) => new Date(NOW.getTime() - min * 60_000);
const fix = (lat: number, at: Date) => ({ lat, lng: 151, accuracy: 6, at });
const answer = (lat: number, at: Date) => JSON.stringify({ lat, lng: 151, accuracy: 6.01, at: at.getTime() });
const makeDb = () => {
  const db = new Database(":memory:");
  createAllTables(db);
  return db;
};

describe("Find My", () => {
  it("reads a position, and nothing odd", () => {
    assert.deepEqual(parseFix(answer(-33.7, ago(1)), NOW), fix(-33.7, ago(1)));
    assert.deepEqual(parseFix('{"error":"signin"}', NOW), { error: "signin" });
    for (const bad of ["", "null", "[]", '{"lat":0,"lng":0,"at":1}', '{"lat":999,"lng":0,"at":1}', '{"lat":"1","lng":2,"at":3}']) assert.equal(parseFix(bad, NOW), null, bad);
    assert.deepEqual((parseFix(answer(-33.7, ago(-90)), NOW) as { at: Date }).at, NOW, "never in the future");
  });
  it("the newer of Find My and the shortcut wins", async () => {
    const db = makeDb();
    applyPosition(db, "me", { lat: -33.1, lng: 151, accuracy: null }, ago(5));
    await updateFromFindMy(db, async () => fix(-33.9, ago(20)));
    assert.equal(currentPosition(db, "me")!.lat, -33.1, "an old Find My position does not replace a newer shortcut");
    await updateFromFindMy(db, async () => fix(-33.9, ago(0)));
    assert.equal(currentPosition(db, "me")!.lat, -33.9);
    await updateFromFindMy(db, async () => null);
    assert.equal(currentPosition(db, "me")!.lat, -33.9);
  });
  it("only 'here' asks the phone, and the shortcut still works when Find My doesn't", async () => {
    const db = makeDb();
    let asked = 0;
    const deps = { db, profileLine: () => undefined, findMy: async () => (asked++, null) };
    assert.equal(await resolvePlaceNow(deps, "Blacktown Station", NOW), "Blacktown Station");
    assert.equal(asked, 0);
    await assert.rejects(resolvePlaceNow(deps, "here", NOW), /don't have your location/);
    applyPosition(db, "me", { lat: -33.1, lng: 151, accuracy: null }, ago(5));
    assert.equal(await resolvePlaceNow(deps, "My location", NOW), "-33.1,151");
    assert.equal(asked, 2);
  });
  it("asks once for questions close together, and again a minute later", async () => {
    let runs = 0;
    let t = NOW;
    const findMy = createFindMy({ run: async () => (runs++, answer(-33.7, t)), now: () => t });
    await Promise.all([findMy(), findMy()]);
    await findMy();
    assert.equal(runs, 1);
    t = ago(-2);
    await findMy();
    assert.equal(runs, 2);
  });
  it("says once that Apple signed it out, never throws, and never logs where I am", async () => {
    const told: string[] = [];
    const logs: string[] = [];
    let out: () => string = () => '{"error":"signin"}';
    const findMy = createFindMy({ run: async () => out(), notify: (m) => told.push(m), log: (m) => logs.push(m), now: () => NOW });
    assert.equal(await findMy(), null);
    assert.equal(await findMy(), null);
    assert.equal(told.length, 1);
    out = () => { throw new Error("lat -33.7"); };
    assert.equal(await findMy(), null);
    out = () => '{"lat":-33.7,"lng":151}';
    assert.equal(await findMy(), null);
    assert.doesNotMatch(logs.join(), /33\.7/);
  });
});
