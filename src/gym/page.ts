import type Database from "better-sqlite3";
import { h, raw } from "../ui/html";
import { REACTIONS, START, END, CLOWN, activity, challengeDays, closedReason, isPranked, niceDay, photos, prs, records, standings, sydneyDay, workouts } from "./gym";

// The page at /bypass/gym-challenge. It has its own small layout (no Jarvis navigation), because the people who open it are friends
// with a link, not me. All the styling and the little bit of script are inline so the page needs no other files.
// Logging a workout happens in a pop-up opened from a cell of the Days grid (that person, that day): there is no separate Log tab.

const MEDAL = ["🥇", "🥈", "🥉"];

/** "Wed 9 Dec" */
function dayLabel(day: string): string {
  const parts = new Intl.DateTimeFormat("en-AU", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).formatToParts(new Date(`${day}T12:00:00Z`));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("weekday")} ${get("day")} ${get("month")}`;
}

export function gymPage(db: Database.Database, now: Date, base: string, flagged = false): string {
  const today = sydneyDay(now);
  const over = today > END;
  const closed = closedReason(now); // null while running
  const table = standings(db, now);
  const allWorkouts = workouts(db);
  const allPhotos = photos(db);
  const lifts = prs(db);
  const daysLeft = Math.max(0, Math.round((Date.parse(`${END}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000) + (over ? 0 : 1));
  const zoneNames = table.filter((r) => r.zone).map((r) => r.name);

  const memberOptions = table.map((m) => h`<option value="${m.id}">${m.name}</option>`);
  const picker = (id: string) => h`<select id="${id}" class="who" aria-label="Who are you?"><option value="">Who are you?</option>${memberOptions}</select>`;

  // ---------- leaderboard ----------
  const board = table.length === 0
    ? h`<p class="muted">Nobody has joined yet. Add yourself under Members below.</p>`
    : h`<ol class="board">${table.map((r) => h`<li class="${r.zone ? "zone" : ""} ${r.count > 0 && r.rank <= 3 ? `top${r.rank}` : ""}">
        <span class="rank">${r.count > 0 && r.rank <= 3 ? (isPranked(r.name) ? CLOWN : MEDAL[r.rank - 1]) : r.rank}</span>
        <span class="who-name"><span class="nm">${r.name}${isPranked(r.name) ? ` ${CLOWN}` : ""}${r.zone ? h` <span class="tag">forfeit zone</span>` : ""}</span><small>${r.streak > 1 ? `🔥 ${r.streak} day streak` : r.last ? `last: ${niceDay(r.last)}` : "no workouts yet"}</small><span class="bar"><i style="width:${Math.round((r.count / (table[0].count || 1)) * 100)}%"></i></span></span>
        <span class="count"><b>${r.count}</b><small>workouts</small></span></li>`)}</ol>`;
  const verdict = over
    ? h`<p class="banner end">The challenge is over. ${zoneNames.length ? h`<b>${zoneNames.join(" and ")}</b> face the forfeit.` : "Nobody is in the forfeit zone."}</p>`
    : zoneNames.length
      ? h`<p class="muted">The two with the fewest workouts at the end of December face a forfeit. Right now that is <b>${zoneNames.join(" and ")}</b>.</p>`
      : h`<p class="muted">The two with the fewest workouts at the end of December face a forfeit.</p>`;

  // ---------- who went each day: one panel per week (1-7 Dec is week 1, 8-14 week 2...) ----------
  const days = challengeDays();
  const went = new Set(allWorkouts.map((w) => `${w.memberId}|${w.day}`));
  const byDay = new Map<string, typeof allWorkouts>();
  for (const w of allWorkouts) byDay.set(w.day, [...(byDay.get(w.day) ?? []), w]);
  const weeks = Array.from({ length: Math.ceil(days.length / 7) }, (_, i) => days.slice(i * 7, i * 7 + 7));
  const currentWeek = Math.min(weeks.length - 1, Math.max(0, Math.floor((Number(today.slice(8)) - 1) / 7)));
  const weekPanel = (week: string[], i: number) => {
    const range = `${Number(week[0].slice(8))}–${Number(week[week.length - 1].slice(8))} Dec`;
    const grid = table.length === 0 ? "" : h`<div class="grid" style="--cols:${week.length}"><span></span>${week.map((d) => h`<span class="g-h ${d === today ? "today" : ""}">${new Date(`${d}T12:00:00Z`).toLocaleDateString("en-AU", { weekday: "narrow", timeZone: "UTC" })}<small>${Number(d.slice(8))}</small></span>`)}
      ${table.map((m) => h`<span class="g-name">${m.name}</span>${week.map((d) => {
        const done = went.has(`${m.id}|${d}`);
        return h`<button type="button" class="cell ${done ? "on" : ""} ${d === today ? "today" : ""}" data-member="${m.id}" data-name="${m.name}" data-day="${d}" data-label="${dayLabel(d)}" aria-label="${m.name}, ${dayLabel(d)}${done ? ", went" : ""}" ${d > today || closed ? "disabled" : ""}>${done ? "✓" : "+"}</button>`;
      })}`)}</div>`;
    const list = week.filter((d) => byDay.has(d)).reverse();
    const entries = list.length === 0
      ? h`<p class="muted">${week[0] > today ? "This week has not started yet." : "No workouts logged this week."}</p>`
      : list.map((d) => h`<div class="day"><h3>${dayLabel(d)} <small>${byDay.get(d)?.length} went</small></h3>${(byDay.get(d) ?? []).map((w) => h`<div class="entry">
          <div><b>${w.name}</b>${w.note ? h` <span class="muted">· ${w.note}</span>` : ""}</div>
          <div class="actions">${REACTIONS.map((e) => h`<button type="button" class="react" data-id="${w.id}" data-emoji="${e}" ${closed ? "disabled" : ""}>${e} <span>${w.reactions[e] ?? 0}</span></button>`)}
          ${closed ? "" : h`<button type="button" class="x" data-remove="workout" data-id="${w.id}" data-what="${w.name}'s workout on ${niceDay(d)}" aria-label="Remove this workout">✕</button>`}</div></div>`)}</div>`);
    return h`<div class="wk" data-week="${i}" data-title="Week ${i + 1}" data-range="${range}">${grid}${entries}</div>`;
  };
  const weekPager = h`<div class="pager" data-current="${currentWeek}" data-weeks="${weeks.length}"><button type="button" id="wk-prev" aria-label="Previous week">‹</button><div class="pager-mid"><b id="wk-title"></b><small id="wk-range"></small></div><button type="button" id="wk-next" aria-label="Next week">›</button></div>${weeks.map(weekPanel)}`;

  // ---------- photos ----------
  const feed = allPhotos.length === 0
    ? h`<p class="muted">No photos yet.</p>`
    : h`<select id="photo-filter" aria-label="Show photos of"><option value="">Everyone</option>${table.map((m) => h`<option value="${m.id}">${m.name}</option>`)}</select>
      <div class="photos">${allPhotos.map((p) => h`<figure data-member="${p.memberId}"><img src="${base}/photo/${p.file}" loading="lazy" alt="${p.kind === "progress" ? "Progress pic" : "Workout"} by ${p.name}" data-photo="${p.id}"><figcaption><span><b>${p.name}</b> · ${niceDay(p.day)}</span><span class="tag ${p.kind}">${p.kind === "progress" ? "Progress" : "Workout"}</span></figcaption></figure>`)}</div>`;

  // ---------- lifts ----------
  const recent = lifts.filter((l) => l.isPr).slice(0, 8);
  const best = records(db);
  const liftsHtml = h`${recent.length ? h`<ul class="prs">${recent.map((l) => h`<li>🏆 <b>${l.name}</b> hit a new PR: ${l.exercise} <b>${l.weight} kg</b>${l.reps > 1 ? ` x ${l.reps}` : ""} <small class="muted">${niceDay(l.day)}</small>${closed ? "" : h` <button type="button" class="x" data-remove="pr" data-id="${l.id}" data-what="${l.name}'s ${l.exercise} lift" aria-label="Remove this lift">✕</button>`}</li>`)}</ul>` : h`<p class="lede">No PRs yet. Log a lift below, and when you beat your own best on it, it gets celebrated.</p>`}
    ${best.length ? h`<div class="scroll"><table class="records"><thead><tr><th>Exercise</th><th>Best lift</th><th>Who</th></tr></thead><tbody>${best.map((l) => h`<tr><td>${l.exercise}</td><td>${l.weight} kg${l.reps > 1 ? ` x ${l.reps}` : ""}</td><td>${l.name}</td></tr>`)}</tbody></table></div>` : ""}`;
  const exercises = [...new Set(lifts.map((l) => l.exercise))];
  const liftForm = closed
    ? h`<p class="banner">${closed}</p>`
    : h`<form id="pr-form">${picker("pr-who")}
      <input type="text" name="exercise" list="exercises" maxlength="40" placeholder="Exercise e.g. dumbbell bench press" aria-label="Exercise" required><datalist id="exercises">${exercises.map((e) => h`<option value="${e}">`)}</datalist>
      <div class="two"><input type="number" name="weight" min="0.5" max="1000" step="0.5" inputmode="decimal" placeholder="Weight (kg)" aria-label="Weight in kg" required><input type="number" name="reps" min="1" max="50" step="1" inputmode="numeric" placeholder="Reps (1 = max)" aria-label="Reps"></div>
      <button type="submit" class="primary solid">Log lift</button><p id="pr-msg" class="msg" role="status"></p>
      <p class="muted small">Beat your own best on an exercise and you get a PR. A set of several reps is compared by its estimated one-rep max.</p></form>`;

  // ---------- crew ----------
  const members = h`<div class="chips">${table.map((m) => h`<span class="chip">${m.name}${closed ? "" : h` <button type="button" class="x" data-remove="member" data-id="${m.id}" data-what="${m.name} (and their workouts from the board)" aria-label="Remove ${m.name}">✕</button>`}</span>`)}</div>
    ${closed ? "" : h`<form id="member-form"><input type="text" name="name" maxlength="30" placeholder="Add a name" aria-label="Name to add" required><button type="submit" class="plain">Add member</button></form><p id="member-msg" class="msg" role="status"></p>`}`;
  const log = activity(db).map((l) => h`<li><span>${l.text}</span> <small class="muted">${new Date(l.at).toLocaleString("en-AU", { timeZone: "Australia/Sydney", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}</small>${l.undo && !closed ? h` <button type="button" class="undo" data-undo="${l.undo}">Undo</button>` : ""}</li>`);

  const totalWorkouts = table.reduce((n, r) => n + r.count, 0);

  return h`<!doctype html>
<html lang="en-AU"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="robots" content="noindex, nofollow">
<title>Gym Challenge · December</title>
<style>${raw(CSS)}</style></head><body>
<header class="hero"><div class="hero-in"><p class="eyebrow">December challenge</p><h1>Gym Challenge 🏋️</h1>
<div class="stats"><div><b>${over ? "Done" : daysLeft}</b><span>${over ? "finished" : daysLeft === 1 ? "day left" : "days left"}</span></div><div><b>${totalWorkouts}</b><span>workouts</span></div><div><b>${table.length}</b><span>members</span></div></div></div></header>
<main>
<section id="board" class="tab"><h2>Leaderboard</h2>${verdict}${board}</section>
<section id="days" class="tab"><h2>Who went each day</h2><p class="muted">${closed ? closed : "Tap a cell to log a workout or add photos for that person and date."}</p>${weekPager}</section>
<section id="photos" class="tab"><h2>Photos</h2>${closed ? "" : h`<p><a class="addlink" href="#days">＋ Add photos from the calendar</a></p>`}${feed}</section>
<section id="lifts" class="tab"><h2>Personal records</h2>${liftsHtml}${liftForm}</section>
<section id="crew" class="tab"><h2>Members</h2>${members}<h2 class="gap">Activity</h2><ul class="log">${log.length ? log : h`<li class="muted">Nothing yet.</li>`}</ul><p class="muted small">Anyone with the link can change things, so every change shows here and removals can be undone.</p></section>
</main>
<nav class="tabs" aria-label="Sections"><a href="#board">🏆<span>Board</span></a><a href="#days">📅<span>Days</span></a><a href="#photos">📸<span>Photos</span></a><a href="#lifts">💪<span>Lifts</span></a><a href="#crew">👥<span>Crew</span></a></nav>
<div id="logm" class="modal" hidden role="dialog" aria-modal="true" aria-labelledby="logm-title"><div class="sheet">
  <button type="button" id="logm-x" class="close" aria-label="Close">✕</button>
  <h2 id="logm-title">Log a workout</h2><p class="who-line"><b id="logm-who"></b> · <span id="logm-day"></span></p>
  <form id="log-form">
    <div class="seg" role="radiogroup" aria-label="Photo type"><label><input type="radio" name="kind" value="workout" checked><span>🏋️ Workout</span></label><label><input type="radio" name="kind" value="progress"><span>📸 Progress photo</span></label></div>
    <div class="field-l"><label for="log-note">Workout note</label><small>Optional</small></div>
    <input type="text" id="log-note" name="note" maxlength="140" placeholder="e.g. Legs, 5k run" autocomplete="off">
    <label class="drop" for="photo-input"><span class="drop-ic">📷</span><span class="drop-t"><b>Add photos</b><small>Up to 5 images</small></span><u>Browse</u></label>
    <input type="file" id="photo-input" accept="image/*" multiple hidden>
    <div id="previews" class="previews"></div>
    <button type="submit" class="primary"><span>Log workout</span><span aria-hidden="true">→</span></button><p id="log-msg" class="msg" role="status"></p>
    <p class="muted small">One workout counts per day. Logging again on the same day just adds your photo or note to it.</p>
  </form></div></div>
<div id="lightbox" hidden><img alt=""><div class="lb-bar"><button type="button" id="lb-remove" class="x">Remove photo</button><button type="button" id="lb-close">Close</button></div></div>
<div id="party" hidden><div class="party-card"><div class="big">🏆</div><h2>NEW PR!</h2><p id="party-text"></p></div></div>
<div id="prank-tip" hidden></div>
<div id="prank" hidden role="dialog" aria-modal="true"><div class="prank-box"><p id="prank-text"></p><button type="button" id="prank-ok">OK</button></div></div>
${raw(`<script>var BASE = ${JSON.stringify(base)}; var PRANKED = ${JSON.stringify(table.filter((r) => isPranked(r.name)).map((r) => r.id))}; var FLAGGED = ${flagged ? "true" : "false"};</script>`)}${raw(SCRIPT)}
</body></html>`.value;
}

const CSS = `
:root { --bg:#f3f4f8; --card:#fff; --text:#161826; --muted:#6b7085; --line:#e6e8f0; --accent:#ff5a36; --accent2:#ff2d78; --red:#d4251d; --redbg:#fdecea; --green:#12a37a; --blue:#3b6cff; --shadow:0 4px 18px rgba(30,30,70,.07); }
@media (prefers-color-scheme: dark) { :root { --bg:#0c0d14; --card:#161824; --text:#f1f2f8; --muted:#9a9fb6; --line:#262a3b; --redbg:#34161a; --red:#ff7b72; --green:#3fd9ab; --shadow:none; } }
* { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
html { scroll-behavior: smooth; }
body { margin:0; background:var(--bg); color:var(--text); font:16px/1.45 -apple-system, system-ui, "Segoe UI", Roboto, sans-serif; padding-bottom: 84px; }
.hero { background: linear-gradient(135deg, var(--accent), var(--accent2) 60%, #7b2dff); color:#fff; padding: 26px 16px 56px; border-radius: 0 0 28px 28px; }
.hero-in { max-width: 720px; margin: 0 auto; } .eyebrow { margin:0; text-transform:uppercase; letter-spacing:.14em; font-size:.72rem; opacity:.85; font-weight:700; }
h1 { margin: 4px 0 16px; font-size: 2rem; letter-spacing:-.02em; }
.stats { display:flex; gap:10px; } .stats div { flex:1; background: rgba(255,255,255,.18); backdrop-filter: blur(6px); border-radius:14px; padding:10px 8px; text-align:center; } .stats b { display:block; font-size:1.5rem; line-height:1.1; } .stats span { font-size:.72rem; opacity:.9; }
main { max-width: 720px; margin: -34px auto 0; padding: 0 14px; }
h2 { margin: 0 0 12px; font-size: 1.2rem; letter-spacing:-.01em; } h2.gap { margin-top: 24px; } h3 { margin: 16px 0 6px; font-size: .9rem; color: var(--muted); } h3 small { font-weight: 400; }
.tab { display:none; background:var(--card); border-radius: 20px; padding: 18px 16px; box-shadow: var(--shadow); border:1px solid var(--line); animation: in .25s ease-out; } .tab.on { display:block; }
@keyframes in { from { opacity:0; transform: translateY(8px); } to { opacity:1; transform:none; } }
.muted { color: var(--muted); } .small { font-size: .82rem; margin: 10px 0 0; }
.board { list-style:none; margin:12px 0 0; padding:0; display:flex; flex-direction:column; gap:8px; }
.board li { display:flex; align-items:center; gap:12px; padding:12px; border-radius:14px; background: var(--bg); border:1px solid transparent; }
.board li.top1 { background: linear-gradient(90deg, rgba(255,196,0,.22), transparent); } .board li.top2 { background: linear-gradient(90deg, rgba(160,170,190,.22), transparent); } .board li.top3 { background: linear-gradient(90deg, rgba(205,127,50,.2), transparent); }
.board li.zone { background: var(--redbg); border-color: color-mix(in srgb, var(--red) 40%, transparent); }
.rank { width: 2rem; text-align:center; font-weight:800; font-size:1.25rem; } .who-name { flex:1; display:flex; flex-direction:column; min-width:0; } .nm { font-weight:700; } .who-name small { color: var(--muted); }
.bar { display:block; height:6px; border-radius:99px; background: var(--line); margin-top:6px; overflow:hidden; } .bar i { display:block; height:100%; border-radius:99px; background: linear-gradient(90deg, var(--accent), var(--accent2)); } .zone .bar i { background: var(--red); }
.count { text-align:center; } .count b { display:block; font-size: 1.6rem; line-height:1; } .count small { font-size:.68rem; color: var(--muted); } .zone .count b { color: var(--red); }
.tag { font-size:.66rem; font-weight:700; padding:2px 8px; border-radius:99px; background:var(--line); color:var(--text); vertical-align:middle; margin-left:4px; text-transform:uppercase; letter-spacing:.04em; }
.zone .tag { background: var(--red); color:#fff; } .tag.progress { background: var(--blue); color:#fff; } .tag.workout { background: var(--green); color:#fff; }
.banner { padding:12px 14px; border-radius:12px; background:var(--bg); } .banner.end { background: var(--redbg); }
form { display:flex; flex-direction:column; gap:10px; } .row { display:flex; gap:8px; flex-wrap:wrap; } .row > * { flex:1; min-width: 130px; }
input, select, button { font: inherit; padding: 12px; border-radius: 12px; border:1px solid var(--line); background: var(--bg); color: var(--text); } input:focus, select:focus { outline: 2px solid var(--accent); outline-offset: 0; }
button { cursor:pointer; } button:disabled { opacity:.5; cursor:default; }
button.primary { background: linear-gradient(135deg, var(--accent), var(--accent2)); color:#fff; border-color: transparent; font-weight:700; padding: 14px; box-shadow: 0 6px 16px rgba(255,45,120,.3); }
.msg { margin: 0; min-height: 1.2em; font-size:.9rem; color: var(--red); } .msg.ok { color: var(--green); }
.scroll { overflow-x:auto; }
.pager { display:flex; align-items:center; justify-content:space-between; gap:10px; margin-bottom:12px; } .pager-mid { text-align:center; display:flex; flex-direction:column; } .pager-mid small { color: var(--muted); }
.pager button { width: 44px; height: 44px; padding:0; border-radius:50%; font-size:1.6rem; line-height:1; background: var(--bg); } .pager button:disabled { opacity:.3; }
.wk { display:none; } .wk.on { display:block; animation: in .2s ease-out; }
.seg { display:flex; background: var(--bg); border-radius: 12px; padding:4px; gap:4px; } .seg label { flex:1; } .seg input { position:absolute; opacity:0; pointer-events:none; }
.seg span { display:block; text-align:center; padding: 10px 6px; border-radius: 9px; font-weight:600; font-size:.9rem; cursor:pointer; color: var(--muted); } .seg input:checked + span { background: var(--card); color: var(--text); box-shadow: 0 2px 8px rgba(0,0,0,.12); }
.drop { display:flex; flex-direction:column; align-items:center; gap:2px; padding: 20px 12px; border:2px dashed var(--line); border-radius: 16px; text-align:center; cursor:pointer; } .drop:active { background: var(--bg); } .drop-ic { font-size: 2rem; } .drop small { color: var(--muted); }
.previews { display:flex; gap:8px; flex-wrap:wrap; } .previews:empty { display:none; } .preview { position:relative; width:84px; height:84px; } .preview img { width:100%; height:100%; object-fit:cover; border-radius:12px; }
.preview button { position:absolute; top:-6px; right:-6px; width:24px; height:24px; padding:0; border-radius:50%; background: var(--text); color: var(--card); font-size:.7rem; border:0; }
.addlink { display:inline-block; padding: 8px 14px; border-radius: 99px; background: var(--bg); color: var(--accent); font-weight:700; text-decoration:none; }
.day .entry { display:flex; justify-content:space-between; align-items:center; gap:8px; padding:9px 0; border-bottom:1px solid var(--line); flex-wrap:wrap; }
.actions { display:flex; gap:4px; } .react { padding:4px 10px; border-radius:99px; font-size:.85rem; } .x { padding:2px 8px; color: var(--muted); border-color: transparent; background: transparent; }
.photos { display:grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap:12px; margin-top:12px; } .photos figure { margin:0; background: var(--bg); border-radius:14px; overflow:hidden; }
.photos img { display:block; width:100%; aspect-ratio: 1; object-fit: cover; cursor:zoom-in; background: var(--line); } figcaption { font-size:.8rem; padding:8px 10px; }
.prs { padding-left: 0; list-style:none; margin: 0 0 14px; } .prs li { padding: 10px 12px; margin-bottom:8px; border-radius:12px; background: linear-gradient(90deg, rgba(255,196,0,.18), transparent); }
.records { border-collapse: collapse; width:100%; margin-bottom:16px; font-size:.9rem; } .records th, .records td { text-align:left; padding:8px; border-bottom:1px solid var(--line); } .records th { color: var(--muted); font-weight:600; font-size:.78rem; text-transform:uppercase; }
.chips { display:flex; flex-wrap:wrap; gap:8px; margin-bottom:12px; } .chip { background:var(--bg); border-radius:99px; padding:5px 6px 5px 14px; font-weight:600; }
.log { list-style:none; padding:0; margin:0; font-size:.88rem; } .log li { padding:8px 0; border-bottom:1px solid var(--line); } .undo { padding:2px 10px; font-size:.78rem; border-radius:99px; }
.tabs { position: fixed; bottom: 10px; left: 50%; transform: translateX(-50%); width: min(520px, calc(100% - 20px)); display:flex; background: color-mix(in srgb, var(--card) 88%, transparent); backdrop-filter: blur(14px); border:1px solid var(--line); border-radius: 22px; padding: 6px; box-shadow: 0 8px 30px rgba(0,0,0,.18); z-index: 5; }
.tabs a { flex:1; display:flex; flex-direction:column; align-items:center; gap:1px; padding: 7px 0; border-radius:16px; text-decoration:none; color: var(--muted); font-size:1.15rem; line-height:1.2; } .tabs a span { font-size:.64rem; font-weight:600; }
.tabs a.on { background: linear-gradient(135deg, var(--accent), var(--accent2)); color:#fff; }
#lightbox, #party { position:fixed; inset:0; background: rgba(0,0,0,.88); display:flex; flex-direction:column; align-items:center; justify-content:center; z-index:10; padding:12px; }
#lightbox[hidden], #party[hidden] { display:none; } #lightbox img { max-width:100%; max-height: 78vh; border-radius:12px; } .lb-bar { margin-top:12px; display:flex; gap:10px; } .lb-bar button { color:#fff; background: rgba(255,255,255,.14); border-color: transparent; }
.party-card { background: var(--card); border-radius: 24px; padding: 30px 36px; text-align:center; animation: pop .4s ease-out; max-width: 90vw; } .big { font-size: 4rem; animation: wiggle .6s ease-in-out 3; } .party-card h2 { font-size: 2rem; margin: 6px 0; background: linear-gradient(135deg, var(--accent), var(--accent2)); -webkit-background-clip: text; background-clip: text; color: transparent; }
.confetti { position:fixed; top:-2rem; font-size:1.6rem; animation: fall linear forwards; pointer-events:none; z-index:11; }
@keyframes pop { from { transform: scale(.4); opacity:0; } to { transform: scale(1); opacity:1; } }
@keyframes wiggle { 0%,100% { transform: rotate(-10deg); } 50% { transform: rotate(10deg) scale(1.15); } }
@keyframes fall { to { transform: translateY(110vh) rotate(540deg); } }
.lede { color: var(--muted); margin: 0 0 12px; }
.grid { display:grid; grid-template-columns: minmax(64px, 28%) repeat(var(--cols), 1fr); gap: 4px; align-items:center; font-size:.8rem; margin-bottom: 8px; }
.g-h { text-align:center; color: var(--muted); font-weight:600; line-height:1.2; padding-bottom:2px; } .g-h small { display:block; font-weight:500; } .g-h.today { color: var(--accent); }
.g-name { font-weight:600; overflow:hidden; text-overflow: ellipsis; white-space: nowrap; padding-right: 6px; }
.cell { height: 38px; padding: 0; border-radius: 10px; border: 0; background: var(--bg); color: var(--muted); font-weight:800; font-size:1.05rem; }
.cell.on { background: linear-gradient(135deg, var(--accent), var(--accent2)); color:#fff; } .cell.today { outline: 2px solid var(--accent); } .cell:disabled { opacity:.35; cursor:default; }
.two { display:grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.modal { position:fixed; inset:0; background: rgba(0,0,0,.55); display:flex; align-items:center; justify-content:center; z-index:30; padding:16px; }
.modal[hidden] { display:none; }
.sheet { position:relative; background: var(--card); width: min(460px, 100%); max-height: 92vh; overflow:auto; border-radius: 22px; padding: 22px 18px 18px; box-shadow: 0 20px 60px rgba(0,0,0,.4); animation: pop .25s ease-out; }
.sheet h2 { margin: 0 0 2px; } .who-line { margin: 0 0 14px; color: var(--muted); }
.close { position:absolute; top:12px; right:12px; width:38px; height:38px; padding:0; border-radius:50%; }
.field-l { display:flex; justify-content:space-between; align-items:baseline; font-weight:600; } .field-l small { color: var(--muted); font-weight:400; }
.drop u { color: var(--accent); font-weight:700; } .drop-t { display:flex; flex-direction:column; }
button.primary { display:flex; justify-content:center; gap:8px; }
#prank { position:fixed; inset:0; background: rgba(0,0,0,.8); display:flex; align-items:center; justify-content:center; z-index:50; padding:20px; }
#prank[hidden] { display:none; }
.prank-box { background: var(--card); color: var(--text); border-radius: 18px; padding: 26px 22px 20px; max-width: 360px; width:100%; text-align:center; box-shadow: 0 10px 40px rgba(0,0,0,.5); }
.prank-box p { font-size: 1.3rem; font-weight:700; margin: 0 0 20px; } .prank-box button { min-width: 120px; border: 0; background: linear-gradient(135deg, var(--accent), var(--accent2)); color:#fff; font-weight: 700; }
#prank-tip { position:fixed; z-index:60; width:250px; padding:9px 12px; border-radius:10px; background:#111; color:#fff; font-size:.9rem; font-weight:600; text-align:center; box-shadow:0 6px 20px rgba(0,0,0,.45); pointer-events:none; }
#prank-tip[hidden] { display:none; }
`;

const SCRIPT = `<script>
function $(s) { return document.querySelector(s); }
function remember(key, value) { try { if (value === undefined) return localStorage.getItem(key); localStorage.setItem(key, value); } catch (e) { return null; } }
function say(id, text, ok) { var el = $(id); el.textContent = text; el.className = "msg" + (ok ? " ok" : ""); }
function api(action, body) {
  return fetch(BASE + "/api/" + action, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
    .then(function (r) { return r.json(); }).catch(function () { return { ok: false, error: "No connection. Try again." }; });
}
function reload() { location.reload(); }

// Tabs: the address (#board, #days...) says which one is open, so a reload stays on the same tab.
function showTab() {
  var id = location.hash.slice(1);
  if (id === "log") id = "days";
  if (!document.getElementById(id) || !document.getElementById(id).classList.contains("tab")) id = "board";
  document.querySelectorAll(".tab").forEach(function (t) { t.classList.toggle("on", t.id === id); });
  document.querySelectorAll(".tabs a").forEach(function (a) { a.classList.toggle("on", a.getAttribute("href") === "#" + id); });
  window.scrollTo(0, 0);
}
window.addEventListener("hashchange", showTab);
showTab();

var picked = [];
var input = $("#photo-input");
var logm = $("#logm");
var logForm = $("#log-form");
var prForm = $("#pr-form");
function drawPreviews() {
  var box = $("#previews");
  box.innerHTML = "";
  picked.forEach(function (f, i) {
    var item = document.createElement("div");
    item.className = "preview";
    var img = document.createElement("img");
    img.src = URL.createObjectURL(f);
    var x = document.createElement("button");
    x.type = "button"; x.textContent = "✕"; x.setAttribute("aria-label", "Remove this photo");
    x.addEventListener("click", function () { picked.splice(i, 1); drawPreviews(); });
    item.appendChild(img); item.appendChild(x); box.appendChild(item);
  });
}
if (input) input.addEventListener("change", function () {
  picked = picked.concat(Array.prototype.slice.call(input.files)).slice(0, 5);
  input.value = "";
  drawPreviews();
});

// Remember who you are on this phone (the Lifts form asks).
document.querySelectorAll("select.who").forEach(function (s) {
  var saved = remember("gym-who");
  if (saved && s.querySelector('option[value="' + saved + '"]')) s.value = saved;
  s.addEventListener("change", function () {
    remember("gym-who", s.value);
    document.querySelectorAll("select.who").forEach(function (o) { o.value = s.value; });
    if (PRANKED.indexOf(Number(s.value)) >= 0) clearForms();
  });
});
// Choosing Saju or Nav empties whatever was typed or picked.
function clearForms() {
  var who = remember("gym-who");
  if (prForm) { prForm.reset(); document.querySelectorAll("select.who").forEach(function (o) { o.value = who; }); }
  if (logForm) logForm.reset();
  picked = [];
  drawPreviews();
}

// The pop-up for logging: opened from a cell of the Days grid (that person, that day).
function openLog(cell) {
  logm.dataset.member = cell.dataset.member;
  logm.dataset.day = cell.dataset.day;
  $("#logm-who").textContent = cell.dataset.name;
  $("#logm-day").textContent = cell.dataset.label;
  logForm.reset();
  picked = [];
  drawPreviews();
  say("#log-msg", "");
  logm.hidden = false;
}
function closeLog() { logm.hidden = true; }

// Shrink a photo on the phone before uploading (a few hundred KB instead of several MB). Re-drawing it also drops its hidden
// location data. If the browser cannot read the file, the original is sent and the server shrinks it.
function shrink(file) {
  return createImageBitmap(file).then(function (bmp) {
    var scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    var c = document.createElement("canvas");
    c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
    c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
    return new Promise(function (done) { c.toBlob(function (b) { done(b ? new File([b], "photo.jpg", { type: "image/jpeg" }) : file); }, "image/jpeg", 0.85); });
  }).catch(function () { return file; });
}
function sendLog(fields, photo) {
  var data = new FormData();
  Object.keys(fields).forEach(function (k) { data.set(k, fields[k]); });
  if (photo) data.set("photo", photo);
  return fetch(BASE + "/log", { method: "POST", body: data }).then(function (r) { return r.json(); }).catch(function () { return { ok: false, error: "No connection. Try again." }; });
}

if (logForm) logForm.addEventListener("submit", function (e) {
  e.preventDefault();
  var who = logm.dataset.member;
  if (PRANKED.indexOf(Number(who)) >= 0) remember("gym-who", who);
  var base = { memberId: who, day: logm.dataset.day, note: logForm.note.value, kind: logForm.kind.value };
  var button = logForm.querySelector("button.primary");
  button.disabled = true;
  var n = picked.length;
  // The workout is logged with the first photo; the rest are added to the same day (it still counts once).
  var prank = "";
  var next = function (i) {
    say("#log-msg", n ? "Uploading photo " + (i + 1) + " of " + n + "..." : "Saving...", true);
    var step = n ? shrink(picked[i]).then(function (f) { return sendLog(i === 0 ? base : { memberId: who, day: base.day, kind: base.kind, note: "" }, f); }) : sendLog(base, null);
    return step.then(function (d) {
      if (!d.ok) { button.disabled = false; if (d.modal) return prankModal(d.error); return say("#log-msg", d.error + (i > 0 ? " (the earlier photos were saved)" : "")); }
      if (d.prank) prank = d.prank;
      if (i + 1 < n) return next(i + 1);
      if (prank) return prankModal(prank);
      say("#log-msg", "Logged! 💪", true);
      reload();
    });
  };
  next(0);
});

if (prForm) prForm.addEventListener("submit", function (e) {
  e.preventDefault();
  var who = $("#pr-who").value;
  if (!who) return say("#pr-msg", "Pick who you are first.");
  api("lift", { memberId: Number(who), exercise: prForm.exercise.value, weight: prForm.weight.value, reps: prForm.reps.value }).then(function (d) {
    if (!d.ok) return d.modal ? prankModal(d.error) : say("#pr-msg", d.error);
    if (d.prank) return prankModal(d.prank);
    if (d.isPr) return celebrate(d);
    say("#pr-msg", d.firstTime ? "Saved. That is your starting point for " + d.exercise + ", now beat it!" : "Saved. Not a PR this time.", true);
    setTimeout(reload, 1500);
  });
});

// A joke on Saju and Nav. It switches on when the page knows it is one of them: they chose their name, opened their cell, or this
// address already tried to log something as one of them. Then the message is a pop-up (closing it reloads the page, so the form is empty
// again), 4 in 10 clicks on a button or link do nothing, and 8 in 10 of the rest make the button run away instead of working (so about
// 36 in 100 count). Five clicks in ten seconds get a tip.
function isPranked() {
  if (FLAGGED) return true;
  if (!PRANKED.length) return false;
  if (!logm.hidden && PRANKED.indexOf(Number(logm.dataset.member)) >= 0) return true;
  var ids = [remember("gym-who")];
  document.querySelectorAll("select.who").forEach(function (el) { ids.push(el.value); });
  return ids.some(function (v) { return v && PRANKED.indexOf(Number(v)) >= 0; });
}
function prankModal(text) { $("#prank-text").textContent = text; $("#prank").hidden = false; }
$("#prank-ok").addEventListener("click", reload);
var TAUNTS = ["yea u missed, like your dad should've", "Ooop, missed again", "Too slow cunt hurry up", "Don't touch me"];
function taunt(el) {
  var r = el.getBoundingClientRect();
  var s = document.createElement("div");
  s.textContent = TAUNTS[Math.floor(Math.random() * TAUNTS.length)];
  s.style.cssText = "position:fixed;z-index:70;width:230px;padding:8px 11px;border-radius:6px;background:#b03325;color:#fff;font:700 .9rem sans-serif;text-align:center;pointer-events:none;box-shadow:0 6px 18px rgba(0,0,0,.4)";
  s.style.left = Math.max(8, Math.min(window.innerWidth - 240, r.left + r.width / 2 - 115)) + "px";
  s.style.top = Math.max(8, r.top - 48) + "px";
  document.body.appendChild(s);
  setTimeout(function () { s.remove(); }, 1500);
}
function dodge(el) {
  if (el.__dodging) return;
  el.__dodging = true;
  taunt(el);
  var pos = getComputedStyle(el).position;
  if (pos === "static") el.style.position = "relative";
  el.style.zIndex = "30";
  el.style.transition = "transform .4s ease";
  var dx = (Math.random() < 0.5 ? -1 : 1) * (60 + Math.random() * 160);
  var dy = (Math.random() < 0.5 ? -1 : 1) * (40 + Math.random() * 120);
  el.style.transform = "translate(" + dx + "px," + dy + "px) rotate(" + Math.round(Math.random() * 40 - 20) + "deg)";
  setTimeout(function () {
    el.style.transform = "";
    setTimeout(function () { el.style.transition = ""; el.style.zIndex = ""; if (pos === "static") el.style.position = ""; el.__dodging = false; }, 450);
  }, 1100);
}
var recentClicks = [];
var tipTimer = null;
function tip(text, el) {
  var box = $("#prank-tip");
  box.textContent = text;
  if (el) {
    var r = el.getBoundingClientRect();
    box.style.left = Math.max(8, Math.min(window.innerWidth - 260, r.left + r.width / 2 - 125)) + "px";
    box.style.top = Math.max(8, r.top - 54) + "px";
  } else {
    box.style.left = Math.max(8, (window.innerWidth - 250) / 2) + "px";
    box.style.top = "16px";
  }
  box.hidden = false;
  clearTimeout(tipTimer);
  tipTimer = setTimeout(function () { box.hidden = true; }, 3000);
}

document.addEventListener("click", function (e) {
  if (!e.isTrusted || !isPranked()) return;
  var t = e.target && e.target.closest ? e.target.closest("button, a, input[type=submit], input[type=button]") : null;
  if (!t || t.closest(".nofx")) return;
  // Spamming (5 clicks within 10 seconds) gets a tip.
  var now = Date.now();
  recentClicks = recentClicks.filter(function (x) { return now - x < 10000; });
  recentClicks.push(now);
  if (recentClicks.length >= 5) tip("Yea keep clicking, it will work eventually", t);
  // 4 in 10 clicks do nothing. Of the rest, 8 in 10 make the button run away, and that one does not count either.
  if (Math.random() < 0.4) { e.preventDefault(); e.stopImmediatePropagation(); return; }
  if (Math.random() < 0.8) { e.preventDefault(); e.stopImmediatePropagation(); dodge(t); }
}, true);

function celebrate(d) {
  $("#party-text").textContent = d.name + " just hit " + d.weight + " kg" + (d.reps > 1 ? " x " + d.reps : "") + " on " + d.exercise + "!";
  $("#party").hidden = false;
  var icons = ["🎉", "🏆", "💪", "🔥", "⭐", "🎊"];
  for (var i = 0; i < 40; i++) {
    var c = document.createElement("span");
    c.className = "confetti";
    c.textContent = icons[i % icons.length];
    c.style.left = Math.random() * 100 + "vw";
    c.style.animationDuration = 2 + Math.random() * 2.5 + "s";
    c.style.animationDelay = Math.random() * 0.8 + "s";
    document.body.appendChild(c);
  }
  $("#party").addEventListener("click", reload);
  setTimeout(reload, 5000);
}

var memberForm = $("#member-form");
if (memberForm) memberForm.addEventListener("submit", function (e) {
  e.preventDefault();
  api("add-member", { name: memberForm.name.value }).then(function (d) { if (d.ok) { remember("gym-who", String(d.id)); reload(); } else say("#member-msg", d.error); });
});

document.addEventListener("click", function (e) {
  if (e.target === logm) return closeLog();
  var t = e.target.closest("button, img");
  if (!t) return;
  if (t.classList.contains("cell")) {
    openLog(t);
  } else if (t.id === "logm-x") {
    closeLog();
  } else if (t.dataset.remove) {
    if (confirm("Remove " + t.dataset.what + "? You can undo it from the Activity list.")) api("remove", { kind: t.dataset.remove, id: Number(t.dataset.id) }).then(function (d) { if (d.ok) reload(); else alert(d.error); });
  } else if (t.dataset.undo) {
    var p = t.dataset.undo.split(":");
    api("restore", { kind: p[0], id: Number(p[1]) }).then(function (d) { if (d.ok) reload(); else alert(d.error); });
  } else if (t.classList.contains("react")) {
    api("react", { id: Number(t.dataset.id), emoji: t.dataset.emoji }).then(function (d) { if (d.ok) t.querySelector("span").textContent = d.n; });
  } else if (t.dataset.photo) {
    var lb = $("#lightbox");
    lb.querySelector("img").src = t.src;
    lb.dataset.photo = t.dataset.photo;
    lb.hidden = false;
  } else if (t.id === "lb-close") {
    $("#lightbox").hidden = true;
  } else if (t.id === "lb-remove") {
    if (confirm("Remove this photo? You can undo it from the Activity list.")) api("remove", { kind: "photo", id: Number($("#lightbox").dataset.photo) }).then(function (d) { if (d.ok) reload(); else alert(d.error); });
  }
});
document.addEventListener("keydown", function (e) { if (e.key === "Escape" && !logm.hidden) closeLog(); });

var pager = $(".pager");
if (pager) {
  var weekCount = Number(pager.dataset.weeks);
  var week = Number(pager.dataset.current);
  try { var savedWeek = sessionStorage.getItem("gym-week"); if (savedWeek !== null) week = Math.min(weekCount - 1, Number(savedWeek)); } catch (e) {}
  var showWeek = function () {
    document.querySelectorAll(".wk").forEach(function (w) {
      var on = Number(w.dataset.week) === week;
      w.classList.toggle("on", on);
      if (on) { $("#wk-title").textContent = w.dataset.title; $("#wk-range").textContent = w.dataset.range; }
    });
    $("#wk-prev").disabled = week === 0;
    $("#wk-next").disabled = week === weekCount - 1;
    try { sessionStorage.setItem("gym-week", String(week)); } catch (e) {}
  };
  $("#wk-prev").addEventListener("click", function () { week = Math.max(0, week - 1); showWeek(); });
  $("#wk-next").addEventListener("click", function () { week = Math.min(weekCount - 1, week + 1); showWeek(); });
  showWeek();
}

var filter = $("#photo-filter");
if (filter) filter.addEventListener("change", function () {
  document.querySelectorAll(".photos figure").forEach(function (f) { f.hidden = filter.value !== "" && f.dataset.member !== filter.value; });
});
</script>`;
