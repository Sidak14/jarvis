import type Database from "better-sqlite3";
import { h, raw } from "../ui/html";
import { REACTIONS, START, END, CLOWN, activity, challengeDays, closedReason, isPranked, niceDay, photos, prs, records, standings, sydneyDay, workouts } from "./gym";

// The page at /bypass/gym-challenge. It has its own small layout (no Jarvis navigation), because the people who open it are friends
// with a link, not me. All the styling and the little bit of script are inline so the page needs no other files.
// Logging a workout happens in a pop-up opened from a cell of the Days grid (that person, that day).

const NUMBER_WORDS = ["Zero", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve"];

/** "Wed 9 Dec" */
function dayLabel(day: string): string {
  const parts = new Intl.DateTimeFormat("en-AU", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).formatToParts(new Date(`${day}T12:00:00Z`));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("weekday")} ${get("day")} ${get("month")}`;
}

const svg = (paths: string) => raw(`<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`);
const ICON = {
  trophy: svg('<path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0V4zM17 5h3v2a3 3 0 0 1-3 3M7 5H4v2a3 3 0 0 0 3 3"/>'),
  calendar: svg('<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/><path d="M8 14h.01M12 14h.01M16 14h.01M8 17.5h.01M12 17.5h.01"/>'),
  camera: svg('<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>'),
  dumbbell: svg('<path d="M14.4 14.4 9.6 9.6"/><path d="M18.657 21.485a2 2 0 1 1-2.829-2.828l-1.767 1.768a2 2 0 1 1-2.829-2.829l6.364-6.364a2 2 0 1 1 2.829 2.829l-1.768 1.767a2 2 0 1 1 2.828 2.829z"/><path d="m21.5 21.5-1.4-1.4"/><path d="M3.9 3.9 2.5 2.5"/><path d="M6.404 12.768a2 2 0 1 1-2.829-2.829l1.768-1.767a2 2 0 1 1-2.828-2.829l2.828-2.828a2 2 0 1 1 2.829 2.828l1.767-1.768a2 2 0 1 1 2.829 2.829z"/>'),
  users: svg('<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-3.5 3-6 6.5-6s6.5 2.5 6.5 6M16 4.5a3.5 3.5 0 0 1 0 7M18 14c2.2.7 3.5 2.7 3.5 6"/>'),
};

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
  const top = table[0]?.count || 1;
  const board = table.length === 0
    ? h`<p class="muted">Nobody has joined yet. Add yourself under Crew.</p>`
    : h`<div class="bh"><span>Rank / Member</span><span>Workouts</span></div><ol class="board">${table.map((r) => h`<li class="${r.zone ? "zone" : ""}">
        <span class="rk">${isPranked(r.name) ? CLOWN : String(r.rank).padStart(2, "0")}</span>
        <span class="who-name"><b>${r.name}${isPranked(r.name) ? ` ${CLOWN}` : ""}</b>${r.zone ? h`<span class="tag">Forfeit zone</span>` : ""}<small>${r.streak > 1 ? `${r.streak} day streak` : r.last ? `last: ${niceDay(r.last)}` : "no workouts yet"}</small><span class="bar"><i style="width:${Math.round((r.count / top) * 100)}%"></i></span></span>
        <span class="count">${r.count}</span></li>`)}</ol>`;
  const verdict = over
    ? h`<p class="lede">The challenge is over. ${zoneNames.length ? h`<b>${zoneNames.join(" and ")}</b> face the forfeit.` : "Nobody is in the forfeit zone."}</p>`
    : zoneNames.length
      ? h`<p class="lede">The two with the fewest workouts at the end of December face a forfeit. Right now that is <b>${zoneNames.join(" and ")}</b>.</p>`
      : h`<p class="lede">The two with the fewest workouts at the end of December face a forfeit.</p>`;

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
  const people = `${NUMBER_WORDS[table.length] ?? table.length} ${table.length === 1 ? "person" : "people"}`;

  return h`<!doctype html>
<html lang="en-AU"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="robots" content="noindex, nofollow">
<title>Gym Challenge · December</title>
<style>${raw(CSS)}</style></head><body>
<header class="top"><div class="wrap">
  <div class="topbar"><span class="brand">${ICON.dumbbell} Crew training log</span><span>Dec 2026</span></div>
  <div class="hero"><div><p class="kicker">01–31 December</p><h1>Gym Challenge<i>.</i></h1><p class="sub">${people}. One month. Bottom two owe a forfeit.</p></div>
  <dl class="stats"><div><dt>${over ? "Done" : daysLeft}</dt><dd>${over ? "finished" : daysLeft === 1 ? "day left" : "days left"}</dd></div><div><dt>${totalWorkouts}</dt><dd>workouts</dd></div><div><dt>${table.length}</dt><dd>members</dd></div></dl></div>
</div></header>
<div class="wrap">
<nav class="tabs" aria-label="Sections"><a href="#board">${ICON.trophy}<span>Board</span></a><a href="#days">${ICON.calendar}<span>Days</span></a><a href="#photos">${ICON.camera}<span>Photos</span></a><a href="#lifts">${ICON.dumbbell}<span>Lifts</span></a><a href="#crew">${ICON.users}<span>Crew</span></a></nav>
<main>
<section id="board" class="tab"><div class="card narrow"><p class="eyebrow">Standings <em>/</em> 01</p><h2>Leaderboard</h2>${verdict}${board}</div></section>
<section id="days" class="tab"><div class="card"><h2>Who went each day</h2><p class="lede">${closed ? closed : "Select a cell to log a workout or add photos for that person and date."}</p>${weekPager}</div></section>
<section id="photos" class="tab"><div class="card"><h2>Photos</h2>${closed ? "" : h`<p><a class="addlink" href="#days">Add photos from the calendar</a></p>`}${feed}</div></section>
<section id="lifts" class="tab"><div class="card"><h2>Personal records</h2>${liftsHtml}${liftForm}</div></section>
<section id="crew" class="tab"><div class="card"><h2>Members</h2>${members}<h2 class="gap">Activity</h2><ul class="log">${log.length ? log : h`<li class="muted">Nothing yet.</li>`}</ul><p class="muted small">Anyone with the link can change things, so every change shows here and removals can be undone.</p></div></section>
</main></div>
<div id="logm" class="modal" hidden role="dialog" aria-modal="true" aria-labelledby="logm-title"><div class="sheet">
  <button type="button" id="logm-x" class="close" aria-label="Close">✕</button>
  <p class="eyebrow">Training journal</p><h2 id="logm-title">Log a workout</h2><p class="who-line"><b id="logm-who"></b> · <span id="logm-day"></span></p>
  <form id="log-form">
    <div class="seg" role="radiogroup" aria-label="Photo type"><label><input type="radio" name="kind" value="workout" checked><span>${ICON.dumbbell} Workout</span></label><label><input type="radio" name="kind" value="progress"><span>${ICON.camera} Progress photo</span></label></div>
    <div class="field-l"><label for="log-note">Workout note</label><small>Optional</small></div>
    <input type="text" id="log-note" name="note" maxlength="140" placeholder="e.g. Legs, 5k run" autocomplete="off">
    <label class="drop" for="photo-input"><span class="drop-ic">${ICON.camera}</span><span class="drop-t"><b>Add photos</b><small>Up to 5 images</small></span><u>Browse</u></label>
    <input type="file" id="photo-input" accept="image/*" multiple hidden>
    <div id="previews" class="previews"></div>
    <button type="submit" class="primary"><span>Log workout</span><span aria-hidden="true">→</span></button><p id="log-msg" class="msg" role="status"></p>
    <p class="muted small">One workout counts per day. Logging again on the same day just adds your photo or note to it.</p>
  </form></div></div>
<div id="lightbox" hidden><img alt=""><div class="lb-bar"><button type="button" id="lb-remove" class="x">Remove photo</button><button type="button" id="lb-close">Close</button></div></div>
<div id="party" hidden><div class="party-card"><div class="big">🏆</div><h2>NEW PR!</h2><p id="party-text"></p></div></div>
<div id="prank-tip" hidden></div>
<div id="prank" hidden role="dialog" aria-modal="true"><div class="prank-box"><p id="prank-text"></p><button type="button" id="prank-ok">OK</button></div></div>
<div id="shake" hidden role="dialog" aria-modal="true"><div class="prank-box"><p>I'll disable this for 20 seconds if you jerk your phone really hard</p><button type="button" id="shake-ok" class="nofx">OK</button></div></div>
${raw(`<script>var BASE = ${JSON.stringify(base)}; var PRANKED = ${JSON.stringify(table.filter((r) => isPranked(r.name)).map((r) => r.id))}; var FLAGGED = ${flagged ? "true" : "false"};</script>`)}${raw(SCRIPT)}
</body></html>`.value;
}

const CSS = `
:root { --bg:#eeece6; --card:#fcfbf7; --ink:#211f1c; --muted:#6f6b62; --line:#e2ded2; --pale:#eeece5; --red:#b03325; --red2:#c0392b; --zone:#f7e3dc; --green:#2f6b4f;
  --serif: "Iowan Old Style","Charter","Palatino Linotype","Book Antiqua",Georgia,serif; --mono: ui-monospace,"SF Mono",Menlo,Consolas,monospace; }
* { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
html { scroll-behavior: smooth; }
body { margin:0; background:var(--bg); color:var(--ink); font:16px/1.5 -apple-system, system-ui, "Segoe UI", Roboto, sans-serif; }
.wrap { max-width: 1656px; margin: 0 auto; padding: 0 clamp(16px, 4vw, 48px); }
.muted { color: var(--muted); } .small { font-size: .85rem; } .gap { margin-top: 2.4rem; }
button, input, select { font: inherit; color: inherit; }
button { cursor: pointer; }
a { color: var(--red); }

.top { background: var(--ink); color: #fbf9f3; border-top: 5px solid var(--red2); }
.topbar { display:flex; justify-content:space-between; align-items:center; padding: 30px 0 22px; border-bottom: 1px solid rgba(255,255,255,.16); font: 700 .95rem var(--mono); letter-spacing: .18em; text-transform: uppercase; }
.brand { display:flex; align-items:center; gap: 12px; } .brand svg { color:#f2724f; }
.hero { display:flex; justify-content:space-between; align-items:flex-end; gap: 28px; flex-wrap:wrap; padding: 44px 0 38px; }
.kicker { margin:0 0 4px; font: 700 .95rem var(--mono); letter-spacing: .2em; color:#f08a6e; text-transform: uppercase; }
h1 { margin:0; font: 800 clamp(3rem, 9vw, 6.4rem)/1.02 var(--serif); letter-spacing: -.035em; } h1 i { font-style: normal; color:#f2724f; }
.sub { margin: 10px 0 0; color:#d8d3c6; font-size: 1.2rem; }
.stats { display:flex; margin:0; } .stats > div { padding: 0 28px; border-left: 1px solid rgba(255,255,255,.22); } .stats > div:last-child { padding-right: 0; }
.stats dt { font: 800 3.4rem/1 var(--mono); color:#fff; } .stats dd { margin: 8px 0 0; font: 500 .85rem var(--mono); letter-spacing: .12em; text-transform: uppercase; color:#c4beaf; }

.tabs { display:flex; gap: 4px; border-bottom: 1px solid var(--line); overflow-x:auto; overflow-y:hidden; }
.tabs a { display:flex; align-items:center; gap: 10px; padding: 20px 24px; color:#55524a; font-weight:600; text-decoration:none; border-bottom: 3px solid transparent; margin-bottom: -1px; white-space:nowrap; }
.tabs a.on { color: var(--red); border-bottom-color: var(--red); }
main { padding: 40px 0 90px; }
.tab { display:none; } .tab.on { display:block; }
.card { background: var(--card); border: 1px solid var(--line); border-radius: 4px; padding: 42px 44px; }
.card.narrow { max-width: 1140px; margin: 0 auto; }
.eyebrow { margin: 0 0 4px; font: 700 .85rem var(--mono); letter-spacing: .2em; text-transform: uppercase; color:#55524a; } .eyebrow em { font-style: normal; color: var(--red); }
h2 { margin: 0 0 14px; font: 800 3rem/1.1 var(--serif); letter-spacing: -.02em; }
h3 { margin: 0; }
.lede { margin: 0 0 22px; color:#4a473f; font-size: 1.08rem; }
.banner { margin:0 0 14px; padding: 12px 14px; background: var(--pale); border-radius: 3px; }

.bh { display:flex; justify-content:space-between; background: var(--ink); color:#fff; font: 700 .82rem var(--mono); letter-spacing: .16em; text-transform: uppercase; padding: 14px 16px; }
.board { list-style:none; margin:0; padding:0; }
.board li { display:grid; grid-template-columns: 64px 1fr auto; align-items:center; gap: 8px; padding: 18px 16px; border-bottom: 1px solid var(--line); }
.board li.zone { background: var(--zone); }
.rk { text-align:center; font: 700 1.25rem var(--mono); color:#6f6b62; }
.who-name b { font-size: 1.2rem; } .who-name small { display:block; color: var(--muted); font-size: 1rem; }
.tag { margin-left: 10px; padding: 4px 10px; border-radius: 3px; background:#a52a1f; color:#fff; font: 700 .72rem var(--mono); letter-spacing: .1em; text-transform: uppercase; vertical-align: middle; }
.tag.workout { background: var(--green); margin: 0; } .tag.progress { background:#3b5ea8; margin: 0; }
.who-name .bar { display:block; width: min(250px, 100%); height: 4px; background:#d9d4c8; margin-top: 10px; } .who-name .bar i { display:block; height:100%; background: var(--red); }
.count { font: 800 2rem var(--mono); } .zone .count { color: var(--red); }

.pager { display:grid; grid-template-columns: 66px 1fr 66px; align-items:center; margin: 22px 0 18px; }
.pager button { height: 66px; border: 1px solid var(--line); background: var(--pale); font-size: 1.7rem; border-radius: 2px; } .pager button:disabled { opacity:.4; cursor: default; }
.pager-mid { text-align:center; } .pager-mid b { display:block; font-size: 1.3rem; } .pager-mid small { color: var(--muted); font-size: 1.05rem; }
.wk { display:none; } .wk.on { display:block; }
.grid { display:grid; grid-template-columns: minmax(72px, 150px) repeat(var(--cols), 1fr); gap: 7px; align-items:center; margin-bottom: 8px; }
.g-h { text-align:center; font-weight:700; color:#3a3732; } .g-h small { display:block; font: 600 .85rem var(--mono); color: var(--muted); } .g-h.today { color: var(--red); } .g-h.today small { color: var(--red); }
.g-name { font-weight:600; padding-right: 8px; }
.cell { height: 58px; border: 0; border-radius: 3px; background: var(--pale); color:#6f6b62; font-size: 1.5rem; font-weight:700; }
.cell.on { background: var(--red); color:#fff; } .cell.today { outline: 2px solid var(--red); outline-offset: -2px; } .cell:disabled { opacity:.45; cursor: default; }
.day h3 { margin: 28px 0 6px; font-size: 1.05rem; color:#4a463e; } .day h3 small { font-weight: 400; color: var(--muted); }
.entry { display:flex; justify-content:space-between; align-items:center; gap: 12px; padding: 16px 0; border-bottom: 1px solid var(--line); }
.entry .actions { display:flex; gap: 8px; align-items:center; }
.react { border: 1px solid var(--line); background: var(--pale); border-radius: 3px; padding: 8px 14px; font-weight: 600; }
.x { border:0; background:transparent; color:#55524a; font-size: 1.2rem; padding: 6px 10px; } .undo { border:1px solid var(--line); background: var(--pale); border-radius: 3px; padding: 4px 10px; }

.addlink { display:inline-block; padding: 14px 22px; background: var(--pale); color: var(--red); font-weight:700; text-decoration:none; border-radius: 2px; }
#photo-filter, select.who { display:block; width:100%; max-width: 260px; height: 58px; margin: 18px 0; padding: 0 14px; border: 1px solid var(--line); background: var(--pale); border-radius: 2px; font-size: 1.15rem; }
select.who { max-width: none; margin: 0 0 12px; height: 70px; font-size: 1.3rem; padding: 0 22px; }
.photos { display:grid; grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)); gap: 18px 14px; }
.photos figure { margin:0; background: var(--pale); } .photos img { display:block; width:100%; aspect-ratio: 1; object-fit: cover; cursor: zoom-in; background:#000; }
.photos figcaption { display:flex; flex-wrap:wrap; align-items:center; gap: 6px 10px; padding: 12px 14px 14px; font-size: 1.02rem; }
.photos figure[hidden] { display:none; }

.prs { list-style:none; margin: 0 0 20px; padding: 0; } .prs li { padding: 10px 0; border-bottom: 1px solid var(--line); }
.scroll { overflow-x:auto; margin-bottom: 26px; }
.records { width:100%; border-collapse: collapse; } .records th { text-align:left; font: 600 .85rem var(--mono); letter-spacing: .08em; text-transform: uppercase; color: var(--muted); padding: 12px; } .records td { padding: 16px 12px; border-top: 1px solid var(--line); font-size: 1.1rem; }
#pr-form input, #member-form input, #log-form input[type=text] { width:100%; height: 70px; margin-bottom: 12px; padding: 0 22px; border: 1px solid var(--line); background: var(--pale); border-radius: 2px; font-size: 1.25rem; }
#pr-form input::placeholder, #member-form input::placeholder, #log-form input::placeholder { color:#8d897e; }
.two { display:grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.primary { width:100%; height: 68px; background: var(--red); color:#fff; border:0; border-radius: 2px; font-weight: 700; font-size: 1.2rem; display:flex; justify-content:space-between; align-items:center; padding: 0 26px; margin-top: 14px; }
.primary.solid { justify-content:center; height: 78px; font-size: 1.3rem; margin-top: 6px; }
.primary:disabled { opacity:.6; }
.plain { height: 62px; padding: 0 24px; border: 1px solid var(--line); background: var(--pale); border-radius: 2px; font-weight: 600; }
#member-form { margin-top: 18px; display:grid; gap: 0; }
.chips { display:flex; flex-wrap:wrap; gap: 10px; } .chip { display:inline-flex; align-items:center; gap: 8px; padding: 12px 18px; background: var(--pale); border-radius: 3px; font-weight:700; font-size: 1.15rem; }
.log { list-style:none; margin:0 0 16px; padding:0; } .log li { padding: 16px 0; border-bottom: 1px solid var(--line); font-size: 1.1rem; } .log small { margin-left: 4px; }
.msg { min-height: 1.3em; margin: 10px 0 0; color: var(--red); font-weight: 600; } .msg.ok { color: var(--green); }

.modal { position:fixed; inset:0; background: rgba(33,31,28,.55); display:flex; align-items:center; justify-content:center; z-index: 30; padding: 16px; }
.modal[hidden] { display:none; }
.sheet { position:relative; background: var(--card); width: min(680px, 100%); border-top: 4px solid var(--red2); padding: 32px 36px 30px; max-height: 94vh; overflow:auto; box-shadow: 0 20px 60px rgba(0,0,0,.35); }
.sheet h2 { font-size: 2.6rem; margin: 0 0 4px; } .who-line { margin: 0 0 22px; color:#4a473f; font-size: 1.1rem; }
.close { position:absolute; top: 26px; right: 26px; width: 54px; height: 54px; border: 1px solid var(--line); background: var(--pale); border-radius: 2px; font-size: 1.3rem; }
.seg { display:grid; grid-template-columns: 1fr 1fr; gap: 4px; background:#e6e3da; padding: 5px; border-radius: 3px; }
.seg input { position:absolute; opacity:0; pointer-events:none; }
.seg span { display:flex; align-items:center; justify-content:center; gap: 10px; height: 56px; font-weight: 600; cursor:pointer; border-radius: 2px; }
.seg input:checked + span { background:#fff; box-shadow: 0 1px 3px rgba(0,0,0,.15); }
.field-l { display:flex; justify-content:space-between; align-items:baseline; margin: 26px 0 8px; font-weight: 700; font-size: 1.1rem; } .field-l small { font-weight: 400; color: var(--muted); font-size: 1rem; }
.sheet #log-form input[type=text] { background:#fff; height: 74px; }
.drop { display:flex; align-items:center; gap: 16px; padding: 16px 18px; border: 1.5px dashed #b8b3a5; background: #fff; cursor:pointer; margin-top: 4px; }
.drop-ic { display:grid; place-items:center; width: 56px; height: 56px; background: var(--pale); } .drop-t { flex:1; } .drop-t b { display:block; font-size: 1.1rem; } .drop-t small { color: var(--muted); } .drop u { font-weight: 700; padding-right: 8px; }
.previews { display:flex; flex-wrap:wrap; gap: 10px; margin-top: 12px; } .preview { position:relative; } .preview img { width: 80px; height: 80px; object-fit: cover; border-radius: 3px; display:block; }
.preview button { position:absolute; top:-8px; right:-8px; width: 28px; height: 28px; border-radius: 50%; border:0; background: var(--ink); color:#fff; }

#lightbox, #party { position:fixed; inset:0; background: rgba(0,0,0,.88); display:flex; flex-direction:column; align-items:center; justify-content:center; z-index:40; padding:12px; }
#lightbox[hidden], #party[hidden] { display:none; } #lightbox img { max-width:100%; max-height: 78vh; border-radius:6px; } .lb-bar { margin-top:12px; display:flex; gap:10px; } .lb-bar button { color:#fff; background: rgba(255,255,255,.14); border:0; padding: 10px 16px; border-radius: 3px; }
.party-card { background: var(--card); border-radius: 6px; padding: 30px 36px; text-align:center; animation: pop .4s ease-out; max-width: 90vw; } .big { font-size: 4rem; animation: wiggle .6s ease-in-out 3; } .party-card h2 { font-size: 2rem; margin: 6px 0; color: var(--red); }
.confetti { position:fixed; top:-2rem; font-size:1.6rem; animation: fall linear forwards; pointer-events:none; z-index:41; }
@keyframes pop { from { transform: scale(.4); opacity:0; } to { transform: scale(1); opacity:1; } }
@keyframes wiggle { 0%,100% { transform: rotate(-10deg); } 50% { transform: rotate(10deg) scale(1.15); } }
@keyframes fall { to { transform: translateY(110vh) rotate(540deg); } }

#prank, #shake { position:fixed; inset:0; background: rgba(0,0,0,.8); display:flex; align-items:center; justify-content:center; z-index:50; padding:20px; }
#prank[hidden], #shake[hidden] { display:none; }
.prank-box { background: var(--card); color: var(--ink); border-radius: 4px; border-top: 4px solid var(--red2); padding: 26px 22px 20px; max-width: 360px; width:100%; text-align:center; box-shadow: 0 10px 40px rgba(0,0,0,.5); }
.prank-box p { font-size: 1.3rem; font-weight:700; margin: 0 0 20px; } .prank-box button { min-width: 120px; height: 52px; border: 0; background: var(--red); color:#fff; font-weight: 700; border-radius: 2px; }
#prank-tip { position:fixed; z-index:60; width:250px; padding:9px 12px; border-radius:6px; background:#111; color:#fff; font-size:.9rem; font-weight:600; text-align:center; box-shadow:0 6px 20px rgba(0,0,0,.45); pointer-events:none; }
#prank-tip[hidden] { display:none; }

@media (max-width: 760px) {
  .topbar { padding: 22px 0 16px; font-size: .78rem; } .hero { padding: 28px 0 26px; } .sub { font-size: 1.05rem; }
  .stats > div { padding: 0 14px; } .stats > div:first-child { padding-left: 0; border-left: 0; } .stats dt { font-size: 2.3rem; }
  .tabs a { padding: 16px 14px; gap: 8px; } main { padding: 20px 0 60px; }
  .card { padding: 24px 16px; } h2 { font-size: 2.1rem; }
  .board li { grid-template-columns: 44px 1fr auto; padding: 14px 6px; } .count { font-size: 1.6rem; }
  .grid { gap: 5px; grid-template-columns: 62px repeat(var(--cols), 1fr); } .cell { height: 46px; font-size: 1.2rem; } .g-name { font-size: .9rem; }
  .pager { grid-template-columns: 52px 1fr 52px; } .pager button { height: 52px; }
  .entry { flex-direction: column; align-items:flex-start; }
  .photos { grid-template-columns: repeat(2, 1fr); gap: 12px 10px; }
  .modal { align-items:flex-end; padding: 0; } .sheet { padding: 24px 18px 22px; border-radius: 0; } .sheet h2 { font-size: 2.1rem; padding-right: 60px; }
  .close { top: 16px; right: 14px; width: 46px; height: 46px; }
  #pr-form input, #member-form input, select.who { height: 58px; font-size: 1.1rem; }
}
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
// 36 in 100 count). Five clicks in ten seconds get a tip. Twenty presses offer a way out: shake the phone, and it is off for 20 seconds.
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
// Shaking the phone hard (four jolts in a second and a half) switches the clicking trouble off for 20 seconds.
var shakeOn = false;
function listenShake() {
  if (shakeOn) return;
  shakeOn = true;
  var hits = [];
  window.addEventListener("devicemotion", function (e) {
    var a = e.accelerationIncludingGravity;
    if (!a) return;
    var m = Math.sqrt((a.x || 0) * (a.x || 0) + (a.y || 0) * (a.y || 0) + (a.z || 0) * (a.z || 0));
    if (Math.abs(m - 9.8) < 16) return;
    var now = Date.now();
    hits = hits.filter(function (t) { return now - t < 1500; });
    hits.push(now);
    if (hits.length >= 4) { hits = []; remember("gym-calm", String(now + 20000)); tip("Fine. Everything works normally for 20 seconds."); }
  });
}
function armShake() {
  remember("gym-shake", "1");
  var D = window.DeviceMotionEvent;
  if (D && typeof D.requestPermission === "function") D.requestPermission().then(function (s) { if (s === "granted") listenShake(); }).catch(function () {});
  else listenShake();
}
var needsGesture = false;
if (remember("gym-shake") === "1") {
  var DM = window.DeviceMotionEvent;
  if (DM && typeof DM.requestPermission === "function") needsGesture = true; else listenShake();
}
$("#shake-ok").addEventListener("click", function () { $("#shake").hidden = true; armShake(); });
function calm() { return Date.now() < Number(remember("gym-calm") || 0); }

document.addEventListener("click", function (e) {
  if (!e.isTrusted || !isPranked()) return;
  var t = e.target && e.target.closest ? e.target.closest("button, a, input[type=submit], input[type=button]") : null;
  if (!t || t.closest(".nofx")) return;
  if (needsGesture) { needsGesture = false; armShake(); }
  if (calm()) return;
  // Twenty presses in all offers the way out.
  var presses = Number(remember("gym-presses") || 0) + 1;
  if (presses >= 20) { remember("gym-presses", "0"); $("#shake").hidden = false; } else remember("gym-presses", String(presses));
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
