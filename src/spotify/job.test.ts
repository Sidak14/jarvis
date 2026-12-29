import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import Database from "better-sqlite3";
import { RateLimited, type Play, type SpotifyClient } from "./client";
import { runSpotifyLikes } from "./job";
import { createSpotifyTables } from "./schema";
import { groupVersions, saveDetails, songsEverOver, type TrackDetails } from "./songs";

const NOW = new Date("2026-11-08T12:00:00.000Z");
const HOUR = 60 * 60 * 1000;

/** n plays of one track, the most recent `startHoursAgo` hours before NOW, one hour apart. */
function plays(trackId: string, n: number, startHoursAgo = 1): Play[] {
  return Array.from({ length: n }, (_, i) => ({
    trackId,
    playedAt: new Date(NOW.getTime() - (startHoursAgo + i) * HOUR).toISOString(),
    name: `Song ${trackId}`,
    artists: "Test Artist",
  }));
}

/** A fake Spotify: returns the plays we give it and remembers what was liked. */
function fakeClient(recent: Play[], alreadyLiked: string[] = []) {
  const spotifyLikes = new Set(alreadyLiked);
  const likeCalls: string[][] = [];
  const client: SpotifyClient = {
    recentlyPlayed: async () => recent,
    areLiked: async (ids) => ids.map((id) => spotifyLikes.has(id)),
    trackDetails: async () => null,
    like: async (ids) => {
      likeCalls.push(ids);
      ids.forEach((id) => spotifyLikes.add(id));
    },
  };
  return { client, likeCalls, spotifyLikes };
}

const track = (trackId: string, name: string, isrc: string | null, durationMs: number | null = 191_500, mainArtist = "Dua Lipa"): TrackDetails => ({ trackId, name, mainArtist, isrc, durationMs });
const version = (d: TrackDetails, n: number, from = 1) => plays(d.trackId, n, from).map((p) => ({ ...p, name: d.name, artists: d.mainArtist, details: d }));

describe("which tracks are the same song", () => {
  const same = (...t: TrackDetails[]) => new Set(groupVersions(t).values()).size === 1;
  it("same recording code, or same artist, title without (from ...) and exact length", () => {
    assert.ok(same(track("b", "Sunflower", "US1", 157_560), track("a", "Sunflower - Remaster", "US1", 158_040)));
    assert.ok(same(track("a", "Go Easy", "US1"), track("b", "Go Easy (from GTAVI: The Album)", "US2")));
    assert.ok(same(track("a", "Go Easy", "US1"), track("b", "Go Easy [From GTAVI]", "US2"), track("c", "Anything", "US2", 5)), "joined through the middle one");
  });
  it("other versions, other artists and unknown lengths stay apart", () => {
    const a = track("a", "Go Easy", "US1");
    for (const b of [track("b", "Go Easy (from GTAVI)", "US2", 191_501), track("b", "Go Easy - Acoustic", "US2"), track("b", "Go Easy (sped up)", "US2"), track("b", "Go Easy", "US2", 191_500, "Someone")]) assert.ok(!same(a, b), b.name);
    assert.ok(!same(track("a", "Go Easy", null, null), track("b", "Go Easy", null, null)));
  });
});

describe("runSpotifyLikes", () => {
  let db: Database.Database;
  let logs: string[];
  const log = (m: string) => logs.push(m);

  beforeEach(() => {
    db = new Database(":memory:");
    createSpotifyTables(db);
    logs = [];
  });

  const run = (client: SpotifyClient, dryRun = false) =>
    runSpotifyLikes({ db, client, dryRun, log, now: NOW });
  const likeRows = () => db.prepare(`SELECT track_id, source FROM likes ORDER BY track_id`).all();

  it("likes a track played 5 times in the window", async () => {
    const f = fakeClient(plays("a", 5));
    const r = await run(f.client);
    assert.deepEqual(r.liked, ["a"]);
    assert.deepEqual(f.likeCalls, [["a"]]);
    assert.deepEqual(likeRows(), [{ track_id: "a", source: "jarvis" }]);
  });

  const single = track("single", "Go Easy", "US1");
  const album = track("album", "Go Easy (from GTAVI: The Album)", "US2");

  it("adds up the plays of every version and likes the one played most, once", async () => {
    const f = fakeClient([...version(single, 2), ...version(album, 3, 10)]);
    assert.deepEqual((await run(f.client)).liked, ["album"]);
    assert.deepEqual((await run(f.client)).liked, []);
    assert.deepEqual(f.likeCalls, [["album"]]);
  });

  it("leaves a version alone when another is liked, or was liked by Jarvis and un-liked since", async () => {
    const f = fakeClient([...version(single, 1, 40), ...version(album, 5)], ["single"]);
    assert.deepEqual((await run(f.client)).alreadyLiked, ["single"]);
    f.spotifyLikes.clear();
    await run(f.client);
    assert.equal(f.likeCalls.length, 0);
  });

  it("finds songs that once reached the rule, but not ones already dealt with or spread out", async () => {
    const insert = db.prepare(`INSERT INTO play_history VALUES (?, ?, ?, ?)`);
    for (const p of [...version(single, 3, 400), ...version(album, 2, 410), ...plays("slow", 4, 300), ...plays("slow", 4, 500), ...plays("done", 5, 300)]) insert.run(p.trackId, p.playedAt, p.name, p.artists);
    saveDetails(db, [single, album]);
    db.prepare(`INSERT INTO likes VALUES ('done', 'x', 'x', 'jarvis')`).run();
    assert.deepEqual(songsEverOver(db, 4, 2), [{ song_id: "album", plays: 5 }]);
  });

  it("looks up old tracks, likes a song that turns out to have been missed, and pauses when Spotify says so", async () => {
    const insert = db.prepare(`INSERT INTO play_history VALUES (?, ?, ?, ?)`);
    for (const p of [...version(single, 3, 400), ...version(album, 2, 410), ...plays("z", 1, 300)]) insert.run(p.trackId, p.playedAt, p.name, p.artists);
    const f = fakeClient([]);
    let asked = 0;
    f.client.trackDetails = async (id) => {
      asked++;
      if (id === "z") throw new RateLimited(68_000);
      return id === "single" ? single : album;
    };
    assert.deepEqual((await run(f.client)).liked, ["single"]);
    assert.equal(asked, 3);
    await run(f.client);
    assert.equal(asked, 3, "paused");
    await runSpotifyLikes({ db, client: f.client, dryRun: false, log, now: new Date(NOW.getTime() + 20 * HOUR) });
    assert.equal(asked, 4);
    assert.deepEqual(f.likeCalls, [["single"]]);
  });

  it("does not like a track played only 4 times", async () => {
    const f = fakeClient(plays("a", 4));
    const r = await run(f.client);
    assert.deepEqual(r.liked, []);
    assert.equal(f.likeCalls.length, 0);
  });

  it("only counts plays inside the 2 day window", async () => {
    // 3 recent plays + 2 plays 3 days ago already stored: only 3 count.
    const old = plays("a", 2, 72);
    const insert = db.prepare(`INSERT INTO play_history VALUES (?, ?, ?, ?)`);
    old.forEach((p) => insert.run(p.trackId, p.playedAt, p.name, p.artists));
    const f = fakeClient(plays("a", 3));
    const r = await run(f.client);
    assert.deepEqual(r.liked, []);
  });

  it("builds counts across polls, and overlapping polls do not double count", async () => {
    await run(fakeClient(plays("a", 3, 10)).client); // first poll: 3 plays, not enough
    const second = plays("a", 3, 10).concat(plays("a", 2, 1)); // overlaps the first, plus 2 new
    const f = fakeClient(second);
    const r = await run(f.client);
    const count = db.prepare(`SELECT COUNT(*) AS n FROM play_history`).get() as { n: number };
    assert.equal(count.n, 5); // 5 distinct plays, not 8
    assert.equal(r.newPlays, 2);
    assert.deepEqual(r.liked, ["a"]);
  });

  it("never likes the same track twice across reruns", async () => {
    const f = fakeClient(plays("a", 5));
    await run(f.client);
    await run(f.client);
    await run(f.client);
    assert.equal(f.likeCalls.length, 1);
  });

  it("does not re-like a track the user un-liked later", async () => {
    const f = fakeClient(plays("a", 5));
    await run(f.client);
    f.spotifyLikes.delete("a"); // user taps the heart off
    await run(f.client);
    assert.equal(f.likeCalls.length, 1);
  });

  it("skips tracks that are already liked and records them as existing", async () => {
    const f = fakeClient(plays("a", 5), ["a"]);
    const r = await run(f.client);
    assert.deepEqual(r.alreadyLiked, ["a"]);
    assert.equal(f.likeCalls.length, 0);
    assert.deepEqual(likeRows(), [{ track_id: "a", source: "existing" }]);
  });

  it("dry run logs what it would like and changes nothing", async () => {
    const f = fakeClient(plays("a", 5));
    const r = await run(f.client, true);
    assert.deepEqual(r.wouldLike, ["a"]);
    assert.equal(f.likeCalls.length, 0);
    assert.deepEqual(likeRows(), []);
    assert.ok(logs.some((l) => l.startsWith("WOULD like: Song a")));
  });

  it("likes in batches of 40", async () => {
    const many = Array.from({ length: 45 }, (_, i) => plays(`t${String(i).padStart(2, "0")}`, 5)).flat();
    const f = fakeClient(many);
    await run(f.client);
    assert.deepEqual(f.likeCalls.map((c) => c.length), [40, 5]);
  });

  it("saves liked status for the dashboard", async () => {
    const f = fakeClient([...plays("a", 1), ...plays("b", 1)], ["b"]);
    await run(f.client);
    const rows = db.prepare(`SELECT track_id, is_liked FROM track_status ORDER BY track_id`).all();
    assert.deepEqual(rows, [
      { track_id: "a", is_liked: 0 },
      { track_id: "b", is_liked: 1 },
    ]);
  });

  it("lets a Spotify error through so the runner can record a failure", async () => {
    const client: SpotifyClient = {
      recentlyPlayed: async () => {
        throw new Error("boom");
      },
      trackDetails: async () => null,
      areLiked: async () => [],
      like: async () => {},
    };
    await assert.rejects(run(client), /boom/);
  });
});
