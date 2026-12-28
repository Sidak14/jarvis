import { dumbbell, tabs } from "./art";
import type Database from "better-sqlite3";
import { h, raw } from "../ui/html";
import { REACTIONS, START, END, activity, challengeDays, closedReason, niceDay, photos, prs, records, standings, sydneyDay, workouts } from "./gym";

// The page at /bypass/gym-challenge. It has its own small layout (no Jarvis navigation), because the people who open it are friends
// with a link, not me. All the styling and the little bit of script are inline so the page needs no other files.
// The board opens today’s workout sheet. Calendar cells specify both the person and the date.

/** "Wed 9 Dec" */
function dayLabel(day: string): string {
  const parts = new Intl.DateTimeFormat("en-AU", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).formatToParts(new Date(`${day}T12:00:00Z`));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("weekday")} ${get("day")} ${get("month")}`;
}

export function gymPage(db: Database.Database, now: Date, base: string): string {
  const today = sydneyDay(now);
  const over = today > END;
  const closed = closedReason(now); // null while running
  const table = standings(db, now);
  const allWorkouts = workouts(db);
  const allPhotos = photos(db);
  const lifts = prs(db);
  const days = challengeDays();
  const day = over ? days.length : days.indexOf(today) + 1;
  const zoneNames = table.filter((r) => r.zone).map((r) => r.name);

  const memberOptions = table.map((m) => h`<option value="${m.id}">${m.name}</option>`);
  const picker = (id: string) => h`<select id="${id}" class="who" aria-label="Who are you?"><option value="">Who are you?</option>${memberOptions}</select>`;

  // ---------- leaderboard ----------
  const board = table.length === 0
    ? h`<p class="muted">Nobody has joined yet. Add yourself in Crew.</p>`
    : h`<ol class="board">${table.map((r) => h`<li class="${r.zone ? "zone" : ""} ${r.count > 0 && r.rank <= 3 ? `top${r.rank}` : ""}">
        <span class="rank">${r.rank}</span>
        <span class="who-name"><span class="nm">${r.name}${r.zone ? h` <span class="tag">forfeit zone</span>` : ""}</span><small>${r.streak > 1 ? `${r.streak}-day streak` : r.last ? `Last trained ${niceDay(r.last)}` : "No workouts yet"}</small><span class="bar"><i style="width:${Math.round((r.count / (table[0].count || 1)) * 100)}%"></i></span></span>
        <span class="count"><b>${r.count}</b><small>workouts</small></span></li>`)}</ol>`;
  const verdict = over
    ? h`<p class="banner end">The challenge is over. ${zoneNames.length ? h`<b>${zoneNames.join(" and ")}</b> face the forfeit.` : "Nobody is in the forfeit zone."}</p>`
    : zoneNames.length
      ? h`<p class="muted">The two with the fewest workouts at the end of December face a forfeit. Right now that is <b>${zoneNames.join(" and ")}</b>.</p>`
      : h`<p class="muted">The two with the fewest workouts at the end of December face a forfeit.</p>`;

  // ---------- who went each day: one panel per week (1-7 Dec is week 1, 8-14 week 2...) ----------
  const went = new Set(allWorkouts.map((w) => `${w.memberId}|${w.day}`));
  const byDay = new Map<string, typeof allWorkouts>();
  for (const w of allWorkouts) byDay.set(w.day, [...(byDay.get(w.day) ?? []), w]);
  const weeks = Array.from({ length: Math.ceil(days.length / 7) }, (_, i) => days.slice(i * 7, i * 7 + 7));
  const currentWeek = Math.max(0, Math.floor((day - 1) / 7));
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
  const liftsHtml = h`${recent.length ? h`<ul class="prs">${recent.map((l) => h`<li>
      <div><b>${l.name}</b><small>${l.exercise}</small></div>
      <div><b>${l.weight} kg${l.reps > 1 ? ` × ${l.reps}` : ""}</b><small>${niceDay(l.day)}</small></div>
      ${closed ? "" : h` <button type="button" class="x" data-remove="pr" data-id="${l.id}" data-what="${l.name}'s ${l.exercise} lift" aria-label="Remove this lift">✕</button>`}</li>`)}</ul>` : h`<p class="lede">No personal records yet.</p>`}
    ${best.length ? h`<div class="scroll"><table class="records"><thead><tr><th>Exercise</th><th>Best lift</th><th>Who</th></tr></thead><tbody>${best.map((l) => h`<tr><td>${l.exercise}</td><td>${l.weight} kg${l.reps > 1 ? ` x ${l.reps}` : ""}</td><td>${l.name}</td></tr>`)}</tbody></table></div>` : ""}`;
  const exercises = [...new Set(lifts.map((l) => l.exercise))];
  const liftForm = closed
    ? h`<p class="banner">${closed}</p>`
    : h`<form id="pr-form">${picker("pr-who")}
      <input type="text" name="exercise" list="exercises" maxlength="40" placeholder="Exercise, e.g. bench press" aria-label="Exercise" required><datalist id="exercises">${exercises.map((e) => h`<option value="${e}">`)}</datalist>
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
<header><h1>Gym Challenge</h1><span>${dayLabel(today)}</span></header>
<main>
<section id="board" class="tab">
<div class="hero">
${dumbbell}
<p class="eyebrow">December ${START.slice(0,4)}</p>
<div class="score">${over ? "Finished" : !day ? "Starts 1 Dec" : h`Day ${day} <small>/ ${days.length}</small>`}</div>
<div class="ticks" aria-hidden="true">${days.map(d => h`<i class="${d <= today ? "past" : ""}"></i>`)}</div>
<div class="stats"><span><b>${totalWorkouts}</b> workouts</span><span><b>${table.length}</b> members</span><span><b>${byDay.get(today)?.length ?? 0}</b> today</span></div>
</div>
${closed ? (!over ? h`<p>${closed}</p>` : "") : table.length ? h`<button class="primary" id="today" data-day="${today}" data-label="${dayLabel(today)}">＋ Log workout</button>` : h`<a class="addlink" href="#crew">＋ Join challenge</a>`}
<h2 class="gap">Leaderboard</h2>${over ? verdict : ""}${board}${over ? "" : h`<div class="rule">${verdict}</div>`}</section>
<section id="days" class="tab"><h2>Who went each day</h2><p class="muted">${closed ? closed : "Tap a cell to log a workout or add photos for that person and date."}</p>${weekPager}</section>
<section id="photos" class="tab"><h2>Photos</h2>${closed ? "" : h`<p><a class="addlink" href="#days">＋ Add photos from the calendar</a></p>`}${feed}</section>
<section id="lifts" class="tab">${closed ? "" : h`<h2>Log a lift</h2>`}${liftForm}<h2 class="gap">Personal records</h2>${liftsHtml}</section>
<section id="crew" class="tab"><h2>Members</h2>${members}<h2 class="gap">Activity</h2><ul class="log">${log.length ? log : h`<li class="muted">Nothing yet.</li>`}</ul><p class="muted small">This challenge is public. Anyone can make changes while it’s open. Undo removals here.</p></section>
</main>
<nav class="tabs" aria-label="Sections">${tabs}</nav>
<div id="logm" class="modal" hidden role="dialog" aria-modal="true" aria-labelledby="logm-title"><div class="sheet">
  <button type="button" id="logm-x" class="close" aria-label="Close">✕</button>
  <h2 id="logm-title">Log a workout</h2><p class="who-line"><b id="logm-who"></b> · <span id="logm-day"></span></p>
  <form id="log-form">
    ${picker("log-who")}
    <div class="seg" role="radiogroup" aria-label="Photo type"><label><input type="radio" name="kind" value="workout" checked><span>Workout</span></label><label><input type="radio" name="kind" value="progress"><span>Progress photo</span></label></div>
    <div class="field-l"><label for="log-note">Workout note</label><small>Optional</small></div>
    <input type="text" id="log-note" name="note" maxlength="140" placeholder="e.g. Legs, 5k run" autocomplete="off">
    <label class="drop" for="photo-input"><span class="drop-t"><b>Add photos</b><small>Up to 5 images · Publicly visible</small></span><u>Browse</u></label>
    <input type="file" id="photo-input" accept="image/*" multiple hidden>
    <div id="previews" class="previews"></div>
    <button type="submit" class="primary"><span>Log workout</span><span aria-hidden="true">→</span></button><p id="log-msg" class="msg" role="status"></p>
    <p class="muted small">One workout counts per day. Logging again on the same day just adds your photo or note to it.</p>
  </form></div></div>
<div id="lightbox" hidden><img alt=""><div class="lb-bar"><button type="button" id="lb-remove" class="x" ${closed ? "hidden" : ""}>Remove photo</button><button type="button" id="lb-close">Close</button></div></div>
<div id="party" hidden><div class="party-card"><div class="big">🏆</div><h2>NEW PR!</h2><p id="party-text"></p></div></div>
${raw(`<script>var BASE = ${JSON.stringify(base)};</script>`)}${raw(SCRIPT)}
</body></html>`.value;
}

const CSS = `
:root {
  color-scheme:light;
  --bg:#f5f5fa; --card:#fff; --text:#201e2c; --muted:#646276; --line:#e4e3ee;
  --accent:#6043bd; --accent2:#8567e2; --on-accent:#fff; --soft:#eee9ff;
  --red:#a22940; --redbg:#ffeaed; --green:#10664d; --greenbg:#d8f6ed; --nav:#fffffff5;
  --hero:radial-gradient(ellipse at 84% 17%,#ccc1ff,transparent 60%),linear-gradient(110deg,#f1eeff,#e7e1fc);
  --hero-line:#dcd4f7; --hero-detail:#595075; --tick:#cbc3e2;
}
@media (prefers-color-scheme: dark) {
  :root {
    color-scheme:dark;
    --bg:#101015; --card:#1b1b23; --text:#f5f4fb; --muted:#adadbf; --line:#30303c;
    --accent:#bfafff; --accent2:#9180f9; --on-accent:#1d1633; --soft:#302a45;
    --red:#ff9a9d; --redbg:#40262f; --green:#78dec4; --greenbg:#1e3936; --nav:#19191ff5;
    --hero:radial-gradient(ellipse at 84% 17%,#524088,transparent 60%),linear-gradient(110deg,#262236,#201d32);
    --hero-line:#463e65; --hero-detail:#cac5df; --tick:#ffffff29;
  }
}
* { box-sizing:border-box; -webkit-tap-highlight-color:transparent }
body { margin:0; padding:0 17px calc(98px + env(safe-area-inset-bottom)); background:var(--bg); color:var(--text); font:16px/1.45 -apple-system,system-ui,sans-serif; font-variant-numeric:tabular-nums; overflow-wrap:anywhere }
header,main { max-width:640px; margin:auto }
header { display:flex; align-items:center; justify-content:space-between; padding:24px 0 20px; gap:8px }
header span { font-size:13px; color:var(--muted); white-space:nowrap }
h1,h2,h3,p { margin:0 }
h1 { font-size:clamp(22px,6.6vw,30px); letter-spacing:-.055em }
h2 { margin-bottom:14px; font-size:20px; letter-spacing:-.035em }
h2.gap { margin-top:24px }
h3 { margin:20px 0 4px; font-size:16px }
h3 small { font-weight:400; color:var(--muted) }
.tab { display:none }
.tab.on { display:block; animation:in .2s ease-out }
.tab:not(#board),.board,.hero { border:1px solid var(--line); border-radius:21px; background:var(--card); padding:16px }
.tab > p { margin-bottom:16px }
@keyframes in { from { opacity:0; transform:translateY(4px) } }
.hero { position:relative; isolation:isolate; overflow:hidden; background:var(--hero); padding:20px; border-color:var(--hero-line); margin-bottom:12px }
.dumbbell { position:absolute; z-index:-1; width:min(43%,143px); top:-7px; right:2%; filter:drop-shadow(0 10px 10px #10092880) }
.eyebrow { text-transform:uppercase; font-size:11px; letter-spacing:.14em; color:var(--accent); font-weight:700 }
.score { font-weight:720; font-size:clamp(30px,9vw,42px); letter-spacing:-.055em; margin:4px 0 22px }
.score small { font-size:.6em; color:var(--hero-detail); letter-spacing:-.035em }
.ticks,.stats { display:flex; gap:3px; justify-content:space-between }
.ticks i { flex:1; height:12px; border-radius:2px; background:var(--tick) }
.ticks .past { background:var(--accent) }
.stats { color:var(--hero-detail); font-size:13px; margin-top:14px }
.stats b { font-size:16px; color:var(--text) }
.muted { color:var(--muted) }
.small,.rule { font-size:13px; margin-top:12px }
.board { list-style:none; margin:0; padding:0 16px }
.board li { display:flex; gap:14px; align-items:center; padding:15px 0; border-bottom:1px solid var(--line) }
.board li:last-child { border:0 }
.rank { display:grid; place-items:center; width:32px; height:32px; border-radius:50%; color:var(--muted); font-size:15px; font-weight:650 }
.top1 .rank { background:#ffda87; color:#593706 }
.top2 .rank { background:#d5daec; color:#383f56 }
.top3 .rank { background:#efaf87; color:#572b16 }
.who-name { flex:1; min-width:0; display:grid }
.nm { font-weight:650; letter-spacing:-.02em }
.who-name small,.count small { color:var(--muted); font-size:12px }
.bar { height:4px; border-radius:4px; background:var(--line); margin-top:9px }
.bar i { display:block; height:100%; border-radius:inherit; background:linear-gradient(90deg,var(--accent2),var(--accent)) }
.zone .bar i { background:var(--red) }
.count { text-align:right }
.count b { display:block; font-size:24px; letter-spacing:-.04em; line-height:1.1 }
.tag { display:inline-block; font-size:11px; font-weight:600; padding:3px 7px; border-radius:8px; background:var(--soft); color:var(--accent); vertical-align:middle }
.zone .tag,.banner.end { background:var(--redbg); color:var(--red) }
.tag.workout { color:var(--green); background:var(--greenbg) }
.banner { padding:12px; border-radius:12px; background:var(--bg); margin-bottom:12px }
form { display:flex; flex-direction:column; gap:10px; } .row { display:flex; gap:8px; flex-wrap:wrap; } .row > * { flex:1; min-width: 130px; }
input, select, button { font: inherit; padding: 12px; border-radius: 12px; border:1px solid var(--line); background: var(--bg); color: var(--text); } input:focus, select:focus { outline: 2px solid var(--accent); outline-offset: 0; }
button { cursor:pointer; } button:disabled { opacity:.5; cursor:default; }
button.primary,.plain { background:var(--accent); color:var(--on-accent); font-weight:680; width:100%; border:none; min-height:48px }
input,select { min-width:0; width:100% }
.msg { margin:0; font-size:.9rem; color:var(--red) }
.msg:empty { display:none }
.msg.ok { color: var(--green); }
.scroll { overflow-x:auto; }
.pager { display:flex; align-items:center; justify-content:space-between; gap:10px; margin-bottom:12px; } .pager-mid { text-align:center; display:flex; flex-direction:column; } .pager-mid small { color: var(--muted); }
.pager button { width: 44px; height: 44px; padding:0; border-radius:50%; font-size:1.6rem; line-height:1; background: var(--bg); } .pager button:disabled { opacity:.3; }
.wk { display:none; } .wk.on { display:block; animation: in .2s ease-out; }
.seg { display:flex; background: var(--bg); border-radius: 12px; padding:4px; gap:4px; } .seg label { flex:1; } .seg input { position:absolute; opacity:0; pointer-events:none; }
.seg span { display:block; text-align:center; padding: 10px 6px; border-radius: 9px; font-weight:600; font-size:.9rem; cursor:pointer; color: var(--muted); } .seg input:checked + span { background: var(--card); color: var(--text); box-shadow: 0 2px 8px rgba(0,0,0,.12); }
.drop { display:flex; flex-direction:column; align-items:center; gap:2px; padding: 20px 12px; border:2px dashed var(--line); border-radius: 16px; text-align:center; cursor:pointer; } .drop:active { background: var(--bg); } .drop small { color: var(--muted); }
.previews { display:flex; gap:8px; flex-wrap:wrap; } .previews:empty { display:none; } .preview { position:relative; width:84px; height:84px; } .preview img { width:100%; height:100%; object-fit:cover; border-radius:12px; }
.preview button { position:absolute; top:-6px; right:-6px; width:24px; height:24px; padding:0; border-radius:50%; background: var(--text); color: var(--card); font-size:.7rem; border:0; }
.addlink { display:inline-block; padding: 8px 14px; border-radius: 99px; background: var(--bg); color: var(--accent); font-weight:700; text-decoration:none; }
.day .entry { display:flex; justify-content:space-between; align-items:center; gap:8px; padding:9px 0; border-bottom:1px solid var(--line); flex-wrap:wrap; }
.actions { display:flex; gap:4px; } .react { padding:4px 10px; border-radius:99px; font-size:.85rem; } .x { padding:2px 8px; color: var(--muted); border-color: transparent; background: transparent; }
.photos { display:grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap:12px; margin-top:12px; } .photos figure { margin:0; background: var(--bg); border-radius:14px; overflow:hidden; }
.photos img { display:block; width:100%; aspect-ratio: 1; object-fit: cover; cursor:zoom-in; background: var(--line); } figcaption { font-size:.8rem; padding:8px 10px; }
.prs { padding-left: 0; list-style:none; margin: 0 0 14px; } .prs li { display:flex; align-items:center; gap:8px; padding:12px 0; border-bottom:1px solid var(--line) }
.prs li div:first-child { flex:1 }
.prs li div:nth-child(2) { text-align:right; color:var(--accent) }
.prs small { display:block; color:var(--muted); font-size:12px }
.records { border-collapse: collapse; width:100%; margin-bottom:16px; font-size:.9rem; } .records th, .records td { text-align:left; padding:8px; border-bottom:1px solid var(--line); } .records th { color: var(--muted); font-weight:600; font-size:.78rem; text-transform:uppercase; }
.chips { display:flex; flex-wrap:wrap; gap:8px; margin-bottom:12px; } .chip { background:var(--bg); border-radius:99px; padding:5px 6px 5px 14px; font-weight:600; }
.log { list-style:none; padding:0; margin:0; font-size:.88rem; } .log li { padding:8px 0; border-bottom:1px solid var(--line); } .undo { padding:2px 10px; font-size:.78rem; border-radius:99px; }
.tabs { position:fixed; bottom:0; left:50%; transform:translateX(-50%); width:min(100%,640px); display:flex; background:var(--nav); backdrop-filter:blur(16px); border-top:1px solid var(--line); padding:6px 4px calc(6px + env(safe-area-inset-bottom)); z-index:5 }
.tabs a { flex:1; display:flex; flex-direction:column; align-items:center; gap:5px; padding:9px 0; text-decoration:none; color:var(--muted); font-size:12px; border-radius:14px; font-weight:520 }
.tabs svg { width:21px; height:21px; fill:none; stroke:currentColor; stroke-linecap:round; stroke-linejoin:round; stroke-width:1.7 }
.tabs a[aria-current] { background:var(--soft); color:var(--accent) }
@media(min-width:680px) { .tabs { bottom:16px; border:1px solid var(--line); border-radius:20px } }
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
.cell.on { background:var(--accent); color:var(--on-accent); } .cell.today { box-shadow:inset 0 0 0 2px var(--accent); } .cell:disabled:not(.on) { opacity:.35; cursor:default; }
.two { display:grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.modal { position:fixed; inset:0; background: rgba(0,0,0,.55); display:flex; align-items:center; justify-content:center; z-index:30; padding:16px; }
.modal[hidden] { display:none; }
.sheet { position:relative; background: var(--card); width: min(460px, 100%); max-height: 92vh; overflow:auto; border-radius: 22px; padding: 22px 18px 18px; box-shadow: 0 20px 60px rgba(0,0,0,.4); animation: pop .25s ease-out; }
.sheet h2 { padding-right:36px; margin: 0 0 2px; } .who-line { margin: 0 0 14px; color: var(--muted); }
.close { position:absolute; top:12px; right:12px; width:38px; height:38px; padding:0; border-radius:50%; }
.field-l { display:flex; justify-content:space-between; align-items:baseline; font-weight:600; } .field-l small { color: var(--muted); font-weight:400; }
.drop u { color: var(--accent); font-weight:700; } .drop-t { display:flex; flex-direction:column; }
.cell.on:disabled { opacity:1 }
#pr-form { margin-top:18px }
.react,.x,.undo { min-height:36px }
.actions { flex-wrap:wrap }
.seg input:focus-visible + span { outline:2px solid var(--accent) }
@media (prefers-reduced-motion:reduce) { * { animation:none!important } }
@media(max-width:480px) {
  .modal { align-items:flex-end; padding:0 }
  .sheet { border-radius:24px 24px 0 0; padding-bottom:calc(18px + env(safe-area-inset-bottom)); max-height:94dvh }
  .grid { gap:3px; grid-template-columns:minmax(55px,24%) repeat(var(--cols),minmax(0,1fr)) }
  .stats { font-size:12px }
  .hero { padding:16px }
}
button.primary { display:flex; align-items:center; justify-content:center; gap:8px; }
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
  document.querySelectorAll(".tabs a").forEach(function (a) { if (a.hash === "#" + id) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current"); });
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
  box.querySelectorAll("img").forEach(function (img) { URL.revokeObjectURL(img.src); });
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
  if (saved) s.value = saved;
  s.addEventListener("change", function () {
    remember("gym-who", s.value);
    document.querySelectorAll("select.who").forEach(function (o) { o.value = s.value; });
  });
});
var trigger;
function openLog(cell) {
  trigger = cell;
  logForm.reset();
  var member = cell.dataset.member;
  $("#log-who").hidden = !!member;
  $("#log-who").value = member || remember("gym-who") || "";
  logm.dataset.member = member || "";
  logm.dataset.day = cell.dataset.day;
  $("#logm-who").textContent = cell.dataset.name || "Today";
  $("#logm-day").textContent = cell.dataset.label;
  picked = [];
  drawPreviews();
  say("#log-msg", "");
  logm.hidden = false;
  $("main").inert = $(".tabs").inert = true;
  $("#logm-x").focus();
}
function closeLog() { logm.hidden = true; $("main").inert = $(".tabs").inert = false; trigger.focus(); }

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
  var who = logm.dataset.member || $("#log-who").value;
  if (!who) return say("#log-msg", "Choose your name first.");
  var base = { memberId: who, day: logm.dataset.day, note: logForm.note.value, kind: logForm.kind.value };
  var button = logForm.querySelector("button.primary");
  button.disabled = true;
  var n = picked.length;
  // The workout is logged with the first photo; the rest are added to the same day (it still counts once).
  var next = function (i) {
    say("#log-msg", n ? "Uploading photo " + (i + 1) + " of " + n + "..." : "Saving...", true);
    var step = n ? shrink(picked[i]).then(function (f) { return sendLog(i === 0 ? base : { memberId: who, day: base.day, kind: base.kind, note: "" }, f); }) : sendLog(base, null);
    return step.then(function (d) {
      if (!d.ok) { button.disabled = false; return say("#log-msg", d.error + (i > 0 ? " (the earlier photos were saved)" : "")); }
      if (i + 1 < n) return next(i + 1);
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
    if (!d.ok) return say("#pr-msg", d.error);
    if (d.isPr) return celebrate(d);
    say("#pr-msg", d.firstTime ? "Saved. That is your starting point for " + d.exercise + ", now beat it!" : "Saved. Not a PR this time.", true);
    setTimeout(reload, 1500);
  });
});

function celebrate(d) {
  $("#party-text").textContent = d.name + " just hit " + d.weight + " kg" + (d.reps > 1 ? " x " + d.reps : "") + " on " + d.exercise + "!";
  $("#party").hidden = false;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) { $("#party").addEventListener("click", reload); return setTimeout(reload, 3000); }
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
  if (t.id === "today" || t.classList.contains("cell")) {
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
