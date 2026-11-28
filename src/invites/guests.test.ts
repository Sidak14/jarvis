import assert from "node:assert/strict";
import { describe, it } from "node:test";
import Database from "better-sqlite3";
import { allNames, createInviteTables, invitesPage, setTick, totals } from "./guests";

describe("guest list", () => {
  const fresh = () => {
    const db = new Database(":memory:");
    createInviteTables(db);
    return db;
  };

  it("has every name from the list once", () => {
    assert.equal(allNames().length, 46);
    assert.equal(new Set(allNames()).size, 46);
  });

  it("counts people (coming + their +1s) and drinkers, and only for guests who are coming", () => {
    const db = fresh();
    assert.deepEqual(totals(db), { invited: 46, coming: 0, plusOnes: 0, people: 0, drinkers: 0 });
    setTick(db, "Rijul", "coming", true);
    setTick(db, "Rijul", "drinking", true);
    setTick(db, "Rijul", "plus_one", true);
    setTick(db, "Ramya", "coming", true);
    assert.deepEqual(totals(db), { invited: 46, coming: 2, plusOnes: 1, people: 3, drinkers: 1 });
  });

  it("un-ticking coming clears drinking and the +1", () => {
    const db = fresh();
    for (const f of ["coming", "drinking", "plus_one"]) setTick(db, "Sajid", f, true);
    setTick(db, "Sajid", "coming", false);
    assert.equal(totals(db).people, 0);
    setTick(db, "Sajid", "coming", true);
    assert.deepEqual(totals(db), { invited: 46, coming: 1, plusOnes: 0, people: 1, drinkers: 0 });
  });

  it("ignores names and fields that are not on the list", () => {
    const db = fresh();
    assert.equal(setTick(db, "Nobody", "coming", true), false);
    assert.equal(setTick(db, "Rijul", "coming; DROP TABLE invite_guests", true), false);
    assert.equal(db.prepare(`SELECT COUNT(*) FROM invite_guests`).pluck().get(), 0);
  });

  it("the page lists everyone with the saved ticks and the totals", () => {
    const db = fresh();
    setTick(db, "Aadi Chaabra", "coming", true);
    const html = invitesPage(db, new Date());
    for (const n of allNames()) assert.ok(html.includes(`<td>${n}</td>`), n);
    assert.match(html, /aria-current="page">Invites</);
    assert.match(html, /data-name="Aadi Chaabra" data-field="coming"[^>]* checked/);
    assert.match(html, /data-total="people">1</);
  });
});
