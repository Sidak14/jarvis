import { Banner, EmptyState, Facts, PageLayout, Progress, RelativeTime, Section, StatusPill } from "../components";
import { duration, plural } from "../format";
import { h, type Html } from "../html";
import type { LikedState, SpotifyVM, TrackVM } from "../vm/spotify";

// History stores track IDs, not cover images. Draw stable local artwork without
// sending a listening history to an image service or making calls on each visit.
const palettes = [
  ["#643831", "#fd865d", "#ffdf9b"], ["#372455", "#9668ec", "#f5b0fa"],
  ["#103b4f", "#2b92b1", "#a6f5d2"], ["#4c203c", "#d25473", "#ffe6c0"],
  ["#353343", "#839bca", "#f8d4b4"], ["#204735", "#55a881", "#eeefa1"],
];
export function trackArt(id: string): Html {
  let seed = 0;
  for (const c of id) seed = (seed * 31 + c.charCodeAt(0)) >>> 0;
  const [base, mid, light] = palettes[seed % palettes.length];
  const shapes = [
    h`<circle cx="28" cy="19" r="13" fill="${light}"/><path d="M0 29Q9 14 26 26T48 20V48H0" fill="${mid}"/><path d="M0 35Q19 42 31 33T48 32V48H0" fill="${base}"/>`,
    h`<circle cx="10" cy="12" r="25" fill="${mid}"/><circle cx="36" cy="33" r="17" fill="${light}"/><circle cx="36" cy="33" r="9" fill="${base}"/>`,
    h`<path fill="${mid}" d="M0 14L48 1V35L0 48Z"/>${[0, 1, 2, 3, 4].map(i => h`<ellipse cx="${14+i*5}" cy="24" rx="9" ry="15" stroke="${light}" stroke-width="1.2"/>`)}`,
    h`<path fill="${mid}" d="M0 0H48L0 40Z"/><path fill="${light}" d="M48 48V8L0 48Z"/><circle cx="24" cy="24" r="10" fill="${base}"/>`,
  ];
  return h`<svg class="track-art" viewBox="0 0 48 48" width="48" height="48" fill="none" aria-hidden="true"><rect width="48" height="48" fill="${base}"/>${shapes[Math.floor(seed / palettes.length) % shapes.length]}</svg>`;
}

function likedLabel(liked: LikedState, dryRun: boolean) {
  switch (liked) {
    case "jarvis": return "Liked by Jarvis";
    case "liked": return "Liked";
    case "due": return dryRun ? "Would like (dry run)" : "Will like next run";
    case "not": return "Not liked";
    case "unknown": return "Not checked yet";
  }
}

function song(t: TrackVM, vm: SpotifyVM, now: Date) {
  const saved = t.liked === "jarvis" || t.liked === "liked";
  const label = likedLabel(t.liked, vm.dryRun);
  const title = h`${trackArt(t.id)}<span class="song-copy"><strong>${t.name}</strong><span>${t.artists}</span></span>`;
  return h`<li class="song">
    ${/^[a-zA-Z0-9]+$/.test(t.id)
      ? h`<a class="song-title" href="https://open.spotify.com/track/${t.id}" target="_blank" rel="noopener noreferrer" aria-label="Open ${t.name} by ${t.artists} on Spotify">${title}</a>`
      : h`<div class="song-title">${title}</div>`}
    <div class="song-plays"><strong>${plural(t.playsTotal, "play")}</strong>${RelativeTime(t.lastPlayed, now)}</div>
    <div class="song-meta">
      <span class="song-like song-${t.liked}"><svg viewBox="0 0 24 24" width="14" height="14" fill="${saved ? "currentColor" : "none"}" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 21 4 13C-3 6 6-2 12 6c6-8 15 0 8 7Z"/></svg>${label}</span>
      ${Progress(t.playsInWindow, vm.threshold, `${t.playsInWindow} of ${vm.threshold} plays in ${vm.windowDays} days`)}
    </div>
  </li>`;
}

function history(vm: SpotifyVM, now: Date) {
  const { q, sort, liked, page, pages, total } = vm.history;
  const filter = q || liked !== "all";
  function link(n: number) {
    const params = new URLSearchParams();
    if (q) params.set("q", q);
    if (liked !== "all") params.set("liked", liked);
    if (sort !== "recent") params.set("sort", sort);
    params.set("page", String(n));
    return `/spotify?${params}#tracks`;
  }
  const option = (key: string, label: string, selected: string) =>
    h`<option value="${key}" ${selected === key ? "selected" : ""}>${label}</option>`;
  const results = vm.tracks.length
    ? h`<ul class="songs">${vm.tracks.map(t => song(t, vm, now))}</ul>`
    : filter ? EmptyState("No matching songs", "Try another title, artist or like status.") : EmptyState("No plays stored yet", "Run the job once Spotify is connected.");
  return h`<div id="tracks">
    <form class="music-filter" role="search" method="get" action="/spotify#tracks" data-select-submit>
      <div class="music-search">
        <input type="search" name="q" aria-label="Search songs or artists" placeholder="Search songs or artists" maxlength="100" value="${q}" enterkeyhint="search">
        <button type="submit" aria-label="Search"><svg viewBox="0 0 24 24" width="20" height="20" stroke="currentColor" stroke-width="2" fill="none" aria-hidden="true"><circle cx="10" cy="10" r="7"/><path d="M15 15l6 6"/></svg></button>
      </div>
      <select name="liked" aria-label="Filter by like status">
        ${option("all", "All songs", liked)}${option("liked", "Liked", liked)}${option("jarvis", "Liked by Jarvis", liked)}
        ${option("due", "Due to like", liked)}${option("not", "Not liked", liked)}${option("unknown", "Unchecked", liked)}
      </select>
      <select name="sort" aria-label="Sort songs">
        ${option("recent", "Last played", sort)}${option("plays", "Most played", sort)}${option("window", `Top in ${vm.windowDays} days`, sort)}
        ${option("title", "Song A–Z", sort)}${option("artist", "Artist A–Z", sort)}
      </select>
    </form>
    <div class="music-caption"><span>${plural(total, "song")}${filter ? " found" : " tracked"}</span>${filter || sort !== "recent" ? h`<a href="/spotify#tracks">Reset filters</a>` : h`<span>Auto-like at ${vm.ruleText}</span>`}</div>
    ${results}
    ${pages > 1 ? h`<nav class="song-pages" aria-label="Song pages">
      ${page > 1 ? h`<a rel="prev" href="${link(page-1)}">← Previous</a>` : h`<span aria-disabled="true">← Previous</span>`}
      <strong>Page ${page} of ${pages}</strong>
      ${page < pages ? h`<a rel="next" href="${link(page+1)}">Next →</a>` : h`<span aria-disabled="true">Next →</span>`}
    </nav>` : ""}
  </div>`;
}

export function spotifyPage(vm: SpotifyVM, now: Date, opts: { busy?: boolean; showRun?: boolean } = {}): string {
  const connection = !vm.configured ? StatusPill("off", "Not configured") : vm.connected ? StatusPill("ok", "Connected") : StatusPill("error", "Not connected");
  const wave = [8, 14, 23, 11, 18, 29, 34, 21, 15, 24, 36, 48, 28, 11, 18, 34, 54, 42, 26, 19, 12, 28, 38, 23, 13, 18, 11, 6];
  const body = h`${opts.busy ? Banner("info", "The job is already running or disabled. Try again in a moment.") : ""}
    <div class="music-summary">
      <div>${connection} ${StatusPill(vm.dryRun ? "dry" : "live")}</div>
      <div class="music-week"><div><strong>${vm.likesThisWeek}</strong> liked by Jarvis this week</div>
        <svg viewBox="0 0 140 56" aria-hidden="true">${wave.map((height, i) => h`<rect x="${i * 5}" y="${28 - height / 2}" width="3" height="${height}" rx="1.5"/>`)}</svg>
      </div>
      ${!vm.configured ? h`<p>Add SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET to connect.</p>` : !vm.connected ? h`<a href="/spotify/login">Log in to Spotify</a>` : ""}
    </div>
    ${Section("Listening history", history(vm, now))}
    <section class="card music-job">
      <header class="card-head"><h2 class="card-title">Auto-like</h2>
        <form method="post" action="/spotify/run"><button class="btn" type="submit">Run now</button></form>
      </header>
      <div class="card-body">
        ${Facts([
          { label: "Rule", value: vm.ruleText },
          { label: "Schedule", value: vm.scheduleText },
          { label: "API calls today", value: vm.apiCallsToday },
          { label: "Next run", value: RelativeTime(vm.nextRunAt, now, "—") },
          { label: "Last run", value: RelativeTime(vm.lastRunAt, now) },
        ])}
        ${vm.run ? h`<details id="output" ${opts.showRun || vm.run.status === "failure" ? "open" : ""}>
          <summary>Output of run #${vm.run.id} · ${vm.run.status}</summary>
          <p class="note">Started ${RelativeTime(vm.run.startedAt, now)} · ${duration(vm.run.durationMs)}</p><pre>${vm.run.log || "(no output)"}</pre>
        </details>` : h`<p class="note" id="output">No runs yet</p>`}
      </div>
    </section>`;
  return PageLayout({ title: "Spotify", active: "spotify", body, now });
}
