import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

const sydney = { lat: -33.87, lon: 151.21 };
const moon: {
  position(date: Date, place: typeof sydney): { label: string; visible: boolean; up: boolean };
  events(date: Date, place: typeof sydney): { rise: Date | null; set: Date | null };
} = require("../../public/moon.js");

describe("fridge moon", () => {
  const zone = process.env.TZ;
  before(() => { process.env.TZ = "Australia/Sydney"; });
  after(() => {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });

  it("matches Sydney's moonset before moonrise and changes visibility at both crossings", () => {
    // Local times published at https://www.timeanddate.com/astronomy/australia/sydney on 28 Dec 2026.
    const { rise, set } = moon.events(new Date(2026, 11, 28, 12), sydney);
    assert.ok(rise && set);
    assert.ok(Math.abs(+set - +new Date(2026, 11, 28, 10, 9)) < 120000);
    assert.ok(Math.abs(+rise - +new Date(2026, 11, 28, 23, 24)) < 120000);
    assert.equal(moon.position(new Date(+set - 60000), sydney).visible, true);
    assert.equal(moon.position(new Date(+set + 60000), sydney).visible, false);
    assert.equal(moon.position(new Date(+rise - 60000), sydney).visible, false);
    assert.equal(moon.position(new Date(+rise + 60000), sydney).visible, true);
  });

  it("keeps a post-midnight rise on the following day", () => {
    const { rise, set } = moon.events(new Date(2026, 11, 30), sydney);
    assert.equal(rise, null);
    assert.ok(set && Math.abs(+set - +new Date(2026, 11, 30, 12, 20)) < 120000);
    const next = moon.events(new Date(2026, 11, 31), sydney);
    assert.ok(next.rise && Math.abs(+next.rise - +new Date(2026, 11, 31, 0, 20)) < 120000);
  });

  it("includes the last hour of a 25-hour day", () => {
    const start = new Date(2035, 3, 1);
    const { rise } = moon.events(start, sydney);
    assert.ok(rise && +rise - +start > 24 * 3600000);
    assert.equal(rise.getDate(), 1);
  });

  it("hides the new moon even above the horizon", () => {
    const view = moon.position(new Date(2026, 11, 9, 12), sydney);
    assert.equal(view.up, true);
    assert.match(view.label, /^New moon/);
    assert.equal(view.visible, false);
  });
});
