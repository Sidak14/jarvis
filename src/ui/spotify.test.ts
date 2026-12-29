import { saveDetails } from "../spotify/songs";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import Database from "better-sqlite3";
import { createAllTables } from "../schema";
import { spotifyPage } from "./pages/spotify";
import { buildSpotify } from "./vm/spotify";
import type { UiContext } from "./vm/types";

function fixture(): UiContext {
  const db = new Database(":memory:");
  createAllTables(db);
  return {
    db, now: new Date("2026-12-01T12:00:00Z"), registered: [],
    flags: {
      sheetConfigured: false, gmailConfigured: false, gmailConnected: false, gmailDryRun: true,
      spotifyConfigured: true, spotifyConnected: true, spotifyDryRun: true,
      telegramConfigured: false, telegramOwnerSet: false, telegramQuestions: false,
      beeperConfigured: false, beeperBaseUrl: "", plansDryRun: true, plansAllChats: false,
      calendarConnected: false, aiConfigured: false,
    },
  };
}

function play(ctx: UiContext, id: string, name: string, artist: string, hoursAgo = 0) {
  const at = new Date(ctx.now.getTime() - hoursAgo * 3600000).toISOString();
  ctx.db.prepare("INSERT INTO play_history (track_id, track_name, artists, played_at) VALUES (?, ?, ?, ?)").run(id, name, artist, at);
}

describe("Spotify listening history", () => {
  it("shows the versions of a song as one, found by either title", () => {
    const ctx = fixture();
    play(ctx, "single", "Go Easy", "Dua Lipa", 1);
    play(ctx, "single", "Go Easy", "Dua Lipa", 2);
    play(ctx, "album", "Go Easy (from GTAVI: The Album)", "Dua Lipa, Grand Theft Auto VI", 0);
    saveDetails(ctx.db, [["single", "Go Easy", "US1"], ["album", "Go Easy (from GTAVI: The Album)", "US2"]].map(([trackId, name, isrc]) => ({ trackId, name, isrc, mainArtist: "Dua Lipa", durationMs: 191_500 })));
    ctx.db.prepare("INSERT INTO likes VALUES ('album', 'x', 'x', 'jarvis')").run();
    for (const q of ["go easy", "gtavi"]) {
      const vm = buildSpotify(ctx, undefined, { q });
      assert.equal(vm.history.total, 1);
      assert.deepEqual([vm.tracks[0].id, vm.tracks[0].playsTotal, vm.tracks[0].playsInWindow, vm.tracks[0].liked], ["single", 3, 3, "jarvis"]);
      assert.equal(vm.tracks[0].lastPlayed.getTime(), ctx.now.getTime());
    }
  });

  it("finds older titles and artists beyond the most recent 50, preserving all plays and the latest metadata", (t) => {
    const ctx = fixture();
    t.after(() => ctx.db.close());
    for (let n = 0; n < 51; n++) play(ctx, String(n), "Other", "Band", n);
    play(ctx, "old", "100% _live", "Duo", 90);
    play(ctx, "old", "Previous title", "Guest", 100);
    for (const q of ["  DUO ", "% _", "100% _LiVe"]) {
      const vm = buildSpotify(ctx, undefined, { q });
      assert.equal(vm.history.total, 1);
      assert.equal(vm.tracks[0].name, "100% _live");
      assert.equal(vm.tracks[0].playsTotal, 2);
      assert.equal(vm.tracks[0].playsInWindow, 0);
    }
  });

  it("sorts and filters across pages, preserving search and controls in links", (t) => {
    const ctx = fixture();
    t.after(() => ctx.db.close());
    for (let n = 0; n < 27; n++) {
      const id = String(n).padStart(2, "0");
      play(ctx, id, "Track " + id, "A & B");
      if (n < 25) ctx.db.prepare("INSERT INTO track_status VALUES (?, 1, ?)").run(id, ctx.now.toISOString());
    }
    play(ctx, "24", "Track 24", "A & B", 1);
    const f = { q: "A & B", liked: "liked", sort: "plays" };
    const pages = ["1", "2", "3"].map(page => buildSpotify(ctx, undefined, { ...f, page }));
    assert.deepEqual(pages.map(p => p.tracks.length), [12, 12, 1]);
    assert.equal(new Set(pages.flatMap(p => p.tracks.map(song => song.id))).size, 25);
    assert.equal(pages[0].tracks[0].id, "24");
    const html = spotifyPage(pages[1], ctx.now);
    assert.match(html, /Page 2 of 3/);
    assert.match(html, /href="\/spotify\?q=A\+%26\+B&amp;liked=liked&amp;sort=plays&amp;page=3#tracks"/);
    assert.match(html, /rel="prev"/);
    assert.match(html, /https:\/\/open.spotify.com\/track\//);
  });

  it("handles missing pages, unknown controls and literal query text safely", (t) => {
    const ctx = fixture();
    t.after(() => ctx.db.close());
    play(ctx, "test", "Song", "Artist");
    for (const page of ["0", "-1", "2.5", "999", "1e20"]) {
      const vm = buildSpotify(ctx, undefined, { page, liked: "?", sort: "constructor" });
      assert.deepEqual(vm.history, { page: 1, pages: 1, total: 1, sort: "recent", liked: "all", q: "" });
    }
    const html = spotifyPage(buildSpotify(ctx, undefined, { q: '"><script>1</script>' }), ctx.now);
    assert.match(html, /No matching songs/);
    assert.match(html, /Reset filters/);
    assert.doesNotMatch(html, /<script>1/);
  });
});
