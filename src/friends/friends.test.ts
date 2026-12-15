import assert from "node:assert/strict";
import { describe, it } from "node:test";
import Database from "better-sqlite3";
import { addNote, createFriendTables, deleteNote, findFriend, lookup, morningOf } from "./store";

const NOW = new Date("2026-12-16T02:00:00Z"); // Wed 13:00 Sydney
const db = () => {
  const d = new Database(":memory:");
  d.pragma("foreign_keys = ON");
  createFriendTables(d);
  return d;
};

describe("friends notebook", () => {
  it("creates the friend on the first note, finds them by any case or first letters", () => {
    const d = db();
    const r = addNote(d, { friend: "sujid", text: "Gets an update on Tuesday", onDate: "2026-12-22" }, NOW);
    assert.equal(r.created, true);
    assert.equal(r.note.friend, "Sujid");
    assert.equal(findFriend(d, "SUJID")?.name, "Sujid");
    assert.equal(findFriend(d, "suj")?.name, "Sujid");
    assert.equal(findFriend(d, "nav"), null);
  });

  it("does not save the same thing twice in a day, and a similar name is not guessed when two match", () => {
    const d = db();
    addNote(d, { friend: "Sam", text: "new job" }, NOW);
    assert.equal(addNote(d, { friend: "sam", text: "new job" }, NOW).duplicate, true);
    addNote(d, { friend: "Samir", text: "moving" }, NOW);
    assert.equal(findFriend(d, "sa"), null);
  });

  it("looks up one friend and the whole list with what is coming up", () => {
    const d = db();
    addNote(d, { friend: "Sujid", text: "Gets an update", onDate: "2026-12-22" }, NOW);
    addNote(d, { friend: "Nav", text: "Started at the gym", kind: "fact" }, NOW);
    assert.match(lookup(d, "Sujid", NOW), /Sujid:\n- \[#1\] news, told 16 Dec: Gets an update \(date: Tuesday 22 Dec\)/);
    assert.match(lookup(d, undefined, NOW), /Friends: .*Sujid \(1 note.*Nav.*\nComing up: Tuesday 22 Dec: Sujid, Gets an update/s);
    assert.match(lookup(d, "Zed", NOW), /nothing saved about Zed/);
  });

  it("forgets a note, and 9am on a date is 9am in Sydney (summer or winter)", () => {
    const d = db();
    const { note } = addNote(d, { friend: "Nav", text: "x" }, NOW);
    assert.equal(deleteNote(d, note.id), true);
    assert.equal(deleteNote(d, note.id), false);
    assert.equal(morningOf("2026-12-22").toISOString(), "2026-12-21T22:00:00.000Z");
    assert.equal(morningOf("2026-07-01").toISOString(), "2026-06-30T23:00:00.000Z");
  });
});
