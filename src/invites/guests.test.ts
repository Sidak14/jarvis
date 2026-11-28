import assert from "node:assert/strict";
import { describe, it } from "node:test";
import Database from "better-sqlite3";
import { allNames, createInviteTables, invitesPage, setField, totals } from "./guests";

describe("guest list", () => {
  const fresh = () => {
    const db = new Database(":memory:");
    createInviteTables(db);
    return db;
  };
  const NONE = { invited: 46, coming: 0, notComing: 0, notAnswered: 46, plusOnes: 0, people: 0, drinkers: 0 };

  it("has every name from the list once", () => {
    assert.equal(allNames().length, 46);
    assert.equal(new Set(allNames()).size, 46);
  });

  it("starts with everyone not answered", () => {
    assert.deepEqual(totals(fresh()), NONE);
  });

  it("counts people (coming + their +1s), drinkers, not coming and not answered", () => {
    const db = fresh();
    setField(db, "Rijul", "reply", "coming");
    setField(db, "Rijul", "drinking", true);
    setField(db, "Rijul", "plus_one", true);
    setField(db, "Ramya", "reply", "coming");
    setField(db, "Sajid", "reply", "not_coming");
    assert.deepEqual(totals(db), { invited: 46, coming: 2, notComing: 1, notAnswered: 43, plusOnes: 1, people: 3, drinkers: 1 });
  });

  it("anything but coming clears drinking and the +1, and they cannot be set unless the guest is coming", () => {
    const db = fresh();
    setField(db, "Sajid", "reply", "coming");
    setField(db, "Sajid", "drinking", true);
    setField(db, "Sajid", "plus_one", true);
    setField(db, "Sajid", "reply", "not_coming");
    assert.deepEqual(totals(db), { ...NONE, notComing: 1, notAnswered: 45 });
    setField(db, "Sajid", "drinking", true); // ignored: not coming
    setField(db, "Sajid", "reply", "coming");
    assert.deepEqual(totals(db), { ...NONE, coming: 1, notAnswered: 45, people: 1 });
    setField(db, "Sajid", "reply", "none");
    assert.deepEqual(totals(db), NONE);
  });

  it("ignores names, fields and values that are not allowed", () => {
    const db = fresh();
    assert.equal(setField(db, "Nobody", "reply", "coming"), false);
    assert.equal(setField(db, "Rijul", "reply", "maybe"), false);
    assert.equal(setField(db, "Rijul", "drinking", "yes"), false);
    assert.equal(setField(db, "Rijul", "coming; DROP TABLE invite_guests", true), false);
    assert.equal(db.prepare(`SELECT COUNT(*) FROM invite_guests`).pluck().get(), 0);
  });

  it("ticks saved before the answer existed carry over as coming", () => {
    const db = new Database(":memory:");
    db.exec(`CREATE TABLE invite_guests (name TEXT PRIMARY KEY, coming INTEGER NOT NULL DEFAULT 0, drinking INTEGER NOT NULL DEFAULT 0, plus_one INTEGER NOT NULL DEFAULT 0)`);
    db.prepare(`INSERT INTO invite_guests (name, coming, drinking) VALUES ('Rijul', 1, 1)`).run();
    createInviteTables(db);
    createInviteTables(db); // running it again changes nothing
    assert.deepEqual(totals(db), { ...NONE, coming: 1, notAnswered: 45, people: 1, drinkers: 1 });
    setField(db, "Rijul", "reply", "none");
    createInviteTables(db);
    assert.equal(totals(db).coming, 0, "a later change is not undone by the startup step");
  });

  it("the page lists everyone with their answer and the totals", () => {
    const db = fresh();
    setField(db, "Aadi Chaabra", "reply", "coming");
    setField(db, "Ramya", "reply", "not_coming");
    const html = invitesPage(db, new Date());
    for (const n of allNames()) assert.ok(html.includes(`<td>${n}</td>`), n);
    assert.match(html, /aria-current="page">Invites</);
    assert.match(html, /data-name="Aadi Chaabra" data-field="reply" data-state="coming"/);
    assert.match(html, /data-name="Ramya" data-field="reply" data-state="not_coming"/);
    assert.match(html, /data-name="Rijul" data-field="reply" data-state="none"/);
    assert.match(html, /<button type="button" role="radio" data-value="coming" aria-checked="true"/);
    assert.match(html, /data-total="people">1</);
    assert.match(html, /data-total="notComing">1</);
    assert.match(html, /data-total="notAnswered">44</);
  });
});
