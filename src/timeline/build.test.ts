import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { itemsJs, kindOf, otherJs, planTimeline, sydneyOffset, timeFromExif, timeFromName, type Entry } from "./build";

const e = (name: string, time: string, kind: "photo" | "video" = "photo"): Entry => ({ name, time, kind, dur: kind === "video" ? 12.5 : null });
const cfg = { from: "2026-12-05T12:00:00+11:00", to: "2026-12-06T14:30:00+11:00", skip: ["dupe.jpg"] };

describe("timeline build", () => {
  it("knows photos and videos, and ignores Live Photo clips and other files", () => {
    assert.equal(kindOf("IMG_1.HEIC"), "photo");
    assert.equal(kindOf("a.DNG"), "photo");
    assert.equal(kindOf("IMG_2.MOV"), "video");
    assert.equal(kindOf("IMG_3_live.MOV"), null);
    assert.equal(kindOf("download-log.json"), null);
  });
  it("reads the time out of a file name, in Sydney time", () => {
    assert.equal(timeFromName("20261205_174632.jpg"), "2026-12-05T17:46:32+11:00");
    assert.equal(timeFromName("Facetune_06-12-2026-22-54-43.heic"), "2026-12-06T22:54:43+11:00");
    assert.equal(timeFromName("20260705_101500.jpg"), "2026-07-05T10:15:00+10:00", "winter is +10");
    assert.equal(timeFromName("IMG_8109.HEIC"), null);
    assert.equal(sydneyOffset(2026, 12, 5), "+11:00");
  });
  it("reads a camera time", () => {
    assert.equal(timeFromExif("  creation: 2026:12:05 04:56:53"), "2026-12-05T04:56:53+11:00");
    assert.equal(timeFromExif("nothing"), null);
  });
  it("puts the weekend on the timeline in time order and the rest in other, numbered separately", () => {
    const plan = planTimeline(
      [e("c.jpg", "2026-12-06T01:00:00+11:00"), e("old.jpg", "2025-01-01T12:00:00+11:00"), e("a.jpg", "2026-12-05T18:00:00+11:00"), e("v.mov", "2026-12-05T19:00:00+11:00", "video"), e("late.jpg", "2026-12-08T09:00:00+11:00"), e("dupe.jpg", "2026-12-05T18:30:00+11:00"), e("log.json", "2026-12-05T18:30:00+11:00")],
      cfg,
    );
    assert.deepEqual(plan.items.map((x) => [x.name, x.view, x.thumb]), [["a.jpg", "view/000.jpg", "thumbs/000.jpg"], ["v.mov", "view/001.mp4", "thumbs/001.jpg"], ["c.jpg", "view/002.jpg", "thumbs/002.jpg"]]);
    assert.deepEqual(plan.other.map((x) => [x.name, x.view]), [["old.jpg", "view/900.jpg"], ["late.jpg", "view/901.jpg"]]);
    assert.deepEqual(plan.skipped.sort(), ["dupe.jpg", "log.json"]);
  });
  it("writes the same shape the page reads", () => {
    const plan = planTimeline([e("a.jpg", "2026-12-05T18:00:00+11:00"), e("v.mov", "2026-12-05T19:00:00+11:00", "video"), e("old.jpg", "2025-01-01T12:00:00+11:00")], cfg);
    const items = JSON.parse(itemsJs(plan.items).replace(/^const ITEMS=/, "").replace(/;\n$/, ""));
    assert.deepEqual(items[0], { name: "a.jpg", time: "2026-12-05T18:00:00+11:00", video: false, dur: null, view: "view/000.jpg", thumb: "thumbs/000.jpg" });
    assert.deepEqual(items[1], { name: "v.mov", time: "2026-12-05T19:00:00+11:00", video: true, dur: 12.5, view: "view/001.mp4", thumb: "thumbs/001.jpg" });
    const other = JSON.parse(otherJs(plan.other).replace(/^const OTHER=/, "").replace(/;\n$/, ""));
    assert.deepEqual(other, [{ name: "old.jpg", time: "2025-01-01T12:00:00+11:00", view: "view/900.jpg", thumb: "thumbs/900.jpg" }]);
  });
});
