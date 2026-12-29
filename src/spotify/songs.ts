import type Database from "better-sqlite3";

// One song can be several tracks on Spotify (single and album, or a soundtrack copy), each with its own id. Two tracks are the same
// song when they have the same recording code (ISRC), or the same main artist, the same title once "(from ...)" is taken off, and
// exactly the same length. Remixes, acoustic, sped-up and live versions differ in all of these, so they stay songs of their own.

export interface TrackDetails {
  trackId: string;
  name: string;
  mainArtist: string;
  isrc: string | null;
  durationMs: number | null;
}

const plain = (s: string) => s.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, " ").trim();
/** "Go Easy (from GTAVI: The Album)" and "Go Easy" are the same title. */
export const plainTitle = (name: string) => plain(name.replace(/\s*(\(from [^()]*\)|\[from [^[\]]*\])/gi, ""));

/** Which song each track belongs to: the smallest track id among its versions. */
export function groupVersions(tracks: TrackDetails[]): Map<string, string> {
  const parent = new Map(tracks.map((t) => [t.trackId, t.trackId]));
  const root = (id: string): string => {
    while (parent.get(id) !== id) id = parent.get(id)!;
    return id;
  };
  const firstWith = new Map<string, string>();
  for (const t of tracks) {
    const keys = [
      t.isrc ? `isrc ${t.isrc.toUpperCase()}` : null,
      t.durationMs && t.mainArtist ? `same ${JSON.stringify([plain(t.mainArtist), plainTitle(t.name), t.durationMs])}` : null,
    ];
    for (const key of keys) {
      if (!key) continue;
      const other = firstWith.get(key);
      if (other === undefined) firstWith.set(key, t.trackId);
      else {
        const [a, b] = [root(other), root(t.trackId)].sort();
        parent.set(b, a);
      }
    }
  }
  return new Map(tracks.map((t) => [t.trackId, root(t.trackId)]));
}

/** Saves what Spotify said about these tracks, then works out the songs again. */
export function saveDetails(db: Database.Database, details: TrackDetails[]): void {
  const save = db.prepare(
    `INSERT INTO track_details (track_id, name, main_artist, isrc, duration_ms, song_id) VALUES (@trackId, @name, @mainArtist, @isrc, @durationMs, @trackId)
     ON CONFLICT(track_id) DO UPDATE SET name = excluded.name, main_artist = excluded.main_artist,
       isrc = COALESCE(excluded.isrc, isrc), duration_ms = COALESCE(excluded.duration_ms, duration_ms)`,
  );
  const setSong = db.prepare(`UPDATE track_details SET song_id = ? WHERE track_id = ? AND song_id != ?`);
  db.transaction(() => {
    for (const d of details) save.run(d);
    const all = db.prepare(`SELECT track_id AS trackId, name, main_artist AS mainArtist, isrc, duration_ms AS durationMs FROM track_details ORDER BY track_id`).all() as TrackDetails[];
    for (const [track, song] of groupVersions(all)) setSong.run(song, track, song);
  })();
}

/** Played tracks we have no details of (played before details were kept). */
export const withoutDetails = (db: Database.Database, limit: number) =>
  (db.prepare(`SELECT DISTINCT track_id FROM play_history WHERE track_id NOT IN (SELECT track_id FROM track_details) ORDER BY track_id LIMIT ?`).all(limit) as { track_id: string }[]).map((r) => r.track_id);

/** Every version of a song that was played, the most played first. */
export const versionsOf = (db: Database.Database, songId: string) =>
  (db.prepare(`SELECT track_id FROM song_plays WHERE song_id = ? GROUP BY track_id ORDER BY COUNT(*) DESC, MAX(played_at) DESC, track_id`).all(songId) as { track_id: string }[]).map((r) => r.track_id);

/** Songs that at some moment had more than `threshold` plays within `windowDays`, and that Jarvis has not dealt with in any version. */
export function songsEverOver(db: Database.Database, threshold: number, windowDays: number): { song_id: string; plays: number }[] {
  const rows = db
    .prepare(`SELECT song_id, played_at FROM song_plays WHERE song_id NOT IN (SELECT COALESCE(d.song_id, l.track_id) FROM likes l LEFT JOIN track_details d USING (track_id)) ORDER BY song_id, played_at`)
    .all() as { song_id: string; played_at: string }[];
  const times = new Map<string, number[]>();
  for (const r of rows) times.set(r.song_id, [...(times.get(r.song_id) ?? []), Date.parse(r.played_at)]);
  const out: { song_id: string; plays: number }[] = [];
  for (const [song_id, at] of times) {
    let from = 0;
    let most = 0;
    for (let i = 0; i < at.length; i++) {
      while (at[i] - at[from] > windowDays * 86_400_000) from++;
      most = Math.max(most, i - from + 1);
    }
    if (most > threshold) out.push({ song_id, plays: most });
  }
  return out.sort((a, b) => b.plays - a.plays);
}
