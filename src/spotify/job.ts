import type Database from "better-sqlite3";
import { settings } from "../settings";
import { RateLimited, type SpotifyClient } from "./client";
import { LOOKUPS_PER_RUN } from "./settings";
import { saveDetails, songsEverOver, versionsOf, withoutDetails, type TrackDetails } from "./songs";

export interface SpotifyLikesDeps {
  db: Database.Database;
  client: SpotifyClient;
  dryRun: boolean;
  log: (message: string) => void;
  now?: Date; // injectable so tests can control "today"
}

export interface SpotifyLikesResult {
  newPlays: number;
  liked: string[]; // track ids we liked this run
  wouldLike: string[]; // dry run only
  alreadyLiked: string[]; // were already liked on Spotify
}

interface Candidate {
  song_id: string;
  plays: number;
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

type LikeResult = Pick<SpotifyLikesResult, "liked" | "wouldLike" | "alreadyLiked">;

/**
 * Likes each of these songs once: the version played most, and only if no version is liked or was dealt with before.
 * `alsoCheck`: other tracks to refresh the like status of.
 */
export async function likeSongs(deps: SpotifyLikesDeps, candidates: Candidate[], alsoCheck: string[] = []): Promise<LikeResult> {
  const { db, client, dryRun, log } = deps;
  const now = deps.now ?? new Date();
  const result: LikeResult = { liked: [], wouldLike: [], alreadyLiked: [] };
  const songs = candidates.map((c) => ({ ...c, versions: versionsOf(db, c.song_id) }));

  // Ask Spotify which of these are already liked. The answers are saved so the dashboard can show liked / not liked.
  const isLiked = new Map<string, boolean>();
  const saveStatus = db.prepare(
    `INSERT INTO track_status (track_id, is_liked, checked_at) VALUES (?, ?, ?)
     ON CONFLICT(track_id) DO UPDATE SET is_liked = excluded.is_liked, checked_at = excluded.checked_at`,
  );
  for (const batch of chunk([...new Set([...alsoCheck, ...songs.flatMap((s) => s.versions)])], settings.num("spotify.like_batch"))) {
    const flags = await client.areLiked(batch);
    batch.forEach((id, i) => {
      isLiked.set(id, flags[i]);
      saveStatus.run(id, flags[i] ? 1 : 0, now.toISOString());
    });
  }

  // Decide what to like.
  const alreadyDealtWith = db.prepare(`SELECT 1 FROM likes WHERE track_id = ?`);
  const recordLike = db.prepare(`INSERT OR IGNORE INTO likes (track_id, track_name, liked_at, source) VALUES (?, ?, ?, ?)`);
  const nameOf = db.prepare(`SELECT track_name AS name, artists FROM play_history WHERE track_id = ? ORDER BY played_at DESC LIMIT 1`);
  const toLike: { id: string; name: string; label: string }[] = [];
  for (const s of songs) {
    if (s.versions.some((id) => alreadyDealtWith.get(id))) continue; // never like (or re-like) the same song twice
    const id = s.versions.find((v) => isLiked.get(v)) ?? s.versions[0];
    const t = nameOf.get(id) as { name: string; artists: string };
    const label = `${t.name} - ${t.artists} (${s.plays} plays${s.versions.length > 1 ? `, ${s.versions.length} versions` : ""})`;
    if (isLiked.get(id)) {
      log(`already liked: ${label}`);
      result.alreadyLiked.push(id);
      if (!dryRun) recordLike.run(id, t.name, now.toISOString(), "existing");
      continue;
    }
    toLike.push({ id, name: t.name, label });
  }

  if (dryRun) {
    for (const t of toLike) {
      log(`WOULD like: ${t.label}`);
      result.wouldLike.push(t.id);
    }
    return result;
  }
  for (const batch of chunk(toLike, settings.num("spotify.like_batch"))) {
    await client.like(batch.map((t) => t.id));
    db.transaction(() => {
      for (const t of batch) {
        recordLike.run(t.id, t.name, now.toISOString(), "jarvis");
        saveStatus.run(t.id, 1, now.toISOString());
        log(`liked: ${t.label}`);
        result.liked.push(t.id);
      }
    })();
  }
  return result;
}

/** Looks up a few old tracks, so that their versions are matched too. Never fails the run. Returns how many it learnt about. */
async function learnOldTracks({ db, client, log }: SpotifyLikesDeps, now: Date): Promise<number> {
  const pause = db.prepare(`SELECT until_at FROM track_lookup_pause`).get() as { until_at: string } | undefined;
  if (pause && pause.until_at > now.toISOString()) return 0;
  const found: TrackDetails[] = [];
  try {
    for (const trackId of withoutDetails(db, LOOKUPS_PER_RUN)) {
      const known = db.prepare(`SELECT track_name AS name, artists FROM play_history WHERE track_id = ? LIMIT 1`).get(trackId) as { name: string; artists: string };
      // Gone from Spotify: remember it without a code or length, so it is not asked for again.
      found.push((await client.trackDetails(trackId)) ?? { trackId, name: known.name, mainArtist: known.artists.split(",")[0], isrc: null, durationMs: null });
    }
  } catch (err) {
    if (err instanceof RateLimited) {
      const until = new Date(now.getTime() + Math.max(err.seconds, 3600) * 1000).toISOString();
      db.prepare(`INSERT INTO track_lookup_pause (id, until_at) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET until_at = excluded.until_at`).run(until);
    }
    log(`looking up old tracks stopped: ${(err as Error).message}`);
  }
  if (found.length) {
    saveDetails(db, found);
    log(`Looked up ${found.length} old track(s), ${withoutDetails(db, 1_000_000).length} to go`);
  }
  return found.length;
}

/** One pass: store new plays, then like any song played more than the threshold. */
export async function runSpotifyLikes(deps: SpotifyLikesDeps): Promise<SpotifyLikesResult> {
  const { db, client, dryRun, log } = deps;
  const now = deps.now ?? new Date();
  const result: SpotifyLikesResult = { newPlays: 0, liked: [], wouldLike: [], alreadyLiked: [] };

  // 1. Fetch my last 50 plays and store the new ones.
  //    (track_id, played_at) is the primary key, so plays we already have are ignored.
  const plays = await client.recentlyPlayed();
  const insertPlay = db.prepare(
    `INSERT OR IGNORE INTO play_history (track_id, played_at, track_name, artists)
     VALUES (?, ?, ?, ?)`,
  );
  db.transaction(() => {
    for (const p of plays) {
      result.newPlays += insertPlay.run(p.trackId, p.playedAt, p.name, p.artists).changes;
    }
  })();
  saveDetails(db, plays.flatMap((p) => p.details ?? []));
  log(`Fetched ${plays.length} recent plays, ${result.newPlays} new`);

  // 2. Count plays per song (all its versions together) over the rolling window; keep songs over the threshold.
  const windowStart = new Date(now.getTime() - settings.num("spotify.window_days") * 24 * 60 * 60 * 1000).toISOString();
  const candidates = db
    .prepare(
      `SELECT song_id, COUNT(*) AS plays
         FROM song_plays
        WHERE played_at >= ?
        GROUP BY song_id
       HAVING COUNT(*) > ?
        ORDER BY plays DESC`,
    )
    .all(windowStart, settings.num("spotify.play_threshold")) as Candidate[];
  log(
    `${candidates.length} song(s) played more than ${settings.num("spotify.play_threshold")} times in the last ${settings.num("spotify.window_days")} days`,
  );

  // 3. Like them, unless some version already is. Recent plays are checked too, for the dashboard.
  Object.assign(result, await likeSongs(deps, candidates, plays.map((p) => p.trackId)));

  // 4. Old tracks that turn out to be versions of one song may show a like that was missed.
  if (await learnOldTracks(deps, now)) {
    const missed = await likeSongs(deps, songsEverOver(db, settings.num("spotify.play_threshold"), settings.num("spotify.window_days")));
    for (const k of ["liked", "wouldLike", "alreadyLiked"] as const) result[k].push(...missed[k].filter((id) => !result[k].includes(id)));
  }

  log(
    `Done: ${result.liked.length} liked, ${result.wouldLike.length} would like (dry run), ` +
      `${result.alreadyLiked.length} already liked`,
  );
  return result;
}
