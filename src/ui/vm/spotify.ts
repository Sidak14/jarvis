import { JOB_NAME, POLL_CRON } from "../../spotify/settings";
import { settings } from "../../settings";
import { apiCallsToday } from "../../spotify/usage";
import { scheduleToWords } from "../format";
import type { UiContext } from "./types";

// Search the locally stored listening history, not Spotify's remote catalog.
const PAGE_SIZE = 12;
const ORDERS = {
  recent: "last_played DESC",
  plays: "plays_total DESC, last_played DESC",
  window: "plays_in_window DESC, last_played DESC",
  title: "name COLLATE NOCASE",
  artist: "artists COLLATE NOCASE, name COLLATE NOCASE",
};
const FILTERS = ["all", "liked", "jarvis", "due", "not", "unknown"] as const;
type TrackQuery = { page?: string; q?: string; sort?: string; liked?: string };

export type LikedState = "jarvis" | "liked" | "due" | "not" | "unknown";

export interface TrackVM {
  id: string;
  name: string;
  artists: string;
  lastPlayed: Date;
  playsInWindow: number;
  playsTotal: number;
  liked: LikedState;
}
export interface SpotifyRunVM {
  id: number;
  status: string;
  startedAt: Date;
  durationMs: number | null;
  log: string;
}
export interface SpotifyVM {
  configured: boolean;
  connected: boolean;
  dryRun: boolean;
  /** Plays needed to like a song ("more than 4" = 5). */
  threshold: number;
  windowDays: number;
  ruleText: string;
  scheduleText: string;
  nextRunAt: Date | null;
  lastRunAt: Date | null;
  likesThisWeek: number;
  apiCallsToday: number;
  tracks: TrackVM[];
  history: {
    q: string;
    sort: keyof typeof ORDERS;
    liked: typeof FILTERS[number];
    page: number;
    pages: number;
    total: number;
  };
  run: SpotifyRunVM | null;
}

interface TrackRow {
  track_id: string;
  name: string;
  artists: string;
  last_played: string;
  plays_in_window: number;
  plays_total: number;
  liked: LikedState;
  total: number;
}

export function buildSpotify(ctx: UiContext, runId?: number, query: TrackQuery = {}): SpotifyVM {
  const { db, now, flags } = ctx;
  const threshold = settings.num("spotify.play_threshold") + 1;
  const windowDays = settings.num("spotify.window_days");
  const windowStart = new Date(now.getTime() - windowDays * 86_400_000).toISOString();
  const q = query.q?.trim().slice(0, 100) ?? "";
  const sort = query.sort && Object.prototype.hasOwnProperty.call(ORDERS, query.sort) ? query.sort as keyof typeof ORDERS : "recent";
  const liked = FILTERS.find((value) => value === query.liked) ?? "all";
  let page = /^[1-9]\d{0,8}$/.test(query.page ?? "") ? Number(query.page) : 1;

  // Aggregate before filtering, so a song keeps all its plays whatever its versions are called. It is shown as the version
  // played most, is liked if any version is, and is found by the title of any version.
  // The final ID tie-breaker keeps page boundaries stable even for simultaneous plays.
  const statement = db.prepare(`
    WITH plays AS (
      SELECT song_id, track_id, MAX(played_at) AS last_played, COUNT(*) AS n, SUM(played_at >= @windowStart) AS in_window
        FROM song_plays GROUP BY song_id, track_id
    ), versions AS (
      SELECT p.*, m.track_name AS name, m.artists, s.is_liked, l.source,
             ROW_NUMBER() OVER (PARTITION BY p.song_id ORDER BY p.n DESC, p.last_played DESC, p.track_id) AS place
        FROM plays p
        JOIN play_history m ON m.track_id = p.track_id AND m.played_at = p.last_played
        LEFT JOIN track_status s ON s.track_id = p.track_id
        LEFT JOIN likes l ON l.track_id = p.track_id
    ), songs AS (
      SELECT MAX(CASE WHEN place = 1 THEN track_id END) AS track_id, MAX(CASE WHEN place = 1 THEN name END) AS name,
             MAX(CASE WHEN place = 1 THEN artists END) AS artists, group_concat(name || ' ' || artists, char(10)) AS words,
             MAX(last_played) AS last_played, SUM(n) AS plays_total, SUM(in_window) AS plays_in_window,
             CASE WHEN MAX(source = 'jarvis') = 1 THEN 'jarvis'
                  WHEN MAX(is_liked) = 1 THEN 'liked'
                  WHEN MAX(is_liked) = 0 AND SUM(in_window) >= @threshold THEN 'due'
                  WHEN MAX(is_liked) = 0 THEN 'not'
                  ELSE 'unknown' END AS liked
        FROM versions GROUP BY song_id
    )
    SELECT *, COUNT(*) OVER () AS total FROM songs
     WHERE (@liked = 'all' OR liked = @liked OR (@liked = 'liked' AND liked = 'jarvis'))
       AND (@q = '' OR instr(lower(words), lower(@q)) > 0)
     ORDER BY ${ORDERS[sort]}, track_id
     LIMIT @size OFFSET @offset`);
  const read = () => statement.all({ windowStart, threshold, liked, q, size: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE }) as TrackRow[];
  let tracks = read();
  if (page > 1 && !tracks.length) {
    // A bookmarked page can disappear as the like status or time window changes.
    page = 1;
    tracks = read();
  }
  const total = tracks[0]?.total ?? 0;
  const weekAgo = new Date(now.getTime() - 7 * 86_400_000).toISOString();
  const likes = (db.prepare(`SELECT COUNT(*) AS n FROM likes WHERE source = 'jarvis' AND liked_at >= ?`).get(weekAgo) as { n: number }).n;
  const job = db.prepare(`SELECT last_run_at, next_run_at FROM jobs WHERE name = ?`).get(JOB_NAME) as { last_run_at: string | null; next_run_at: string | null } | undefined;
  const run = (
    runId && Number.isInteger(runId) && runId > 0
      ? db.prepare(`SELECT * FROM runs WHERE id = ? AND job = ?`).get(runId, JOB_NAME)
      : db.prepare(`SELECT * FROM runs WHERE job = ? ORDER BY id DESC LIMIT 1`).get(JOB_NAME)
  ) as { id: number; status: string; started_at: string; duration_ms: number | null; log: string | null } | undefined;

  return {
    configured: flags.spotifyConfigured,
    connected: flags.spotifyConnected,
    dryRun: flags.spotifyDryRun,
    threshold,
    windowDays,
    ruleText: `${threshold} plays in ${windowDays} days`,
    history: { q, sort, liked, page, pages: Math.max(1, Math.ceil(total / PAGE_SIZE)), total },
    scheduleText: scheduleToWords(POLL_CRON),
    nextRunAt: job?.next_run_at ? new Date(job.next_run_at) : null,
    lastRunAt: job?.last_run_at ? new Date(job.last_run_at) : null,
    likesThisWeek: likes,
    apiCallsToday: apiCallsToday(db),
    tracks: tracks.map((t) => ({
      id: t.track_id,
      name: t.name,
      artists: t.artists,
      lastPlayed: new Date(t.last_played),
      playsInWindow: t.plays_in_window,
      playsTotal: t.plays_total,
      liked: t.liked,
    })),
    run: run ? { id: run.id, status: run.status, startedAt: new Date(run.started_at), durationMs: run.duration_ms, log: run.log ?? "" } : null,
  };
}

