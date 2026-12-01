import type Database from "better-sqlite3";
import { h, raw } from "../ui/html";
import { REACTIONS, START, END, activity, challengeDays, closedReason, niceDay, photos, prs, records, standings, sydneyDay, workouts } from "./gym";

// The page at /gym-challenge. It has its own small layout (no Jarvis navigation), because the people who open it are friends
// with a link, not me. All the styling and the little bit of script are inline so the page needs no other files.

const MEDAL = ["🥇", "🥈", "🥉"];

export function gymPage(db: Database.Database, now: Date, base: string): string {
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
    : h`<ol class="board">${table.map((r) => h`<li class="${r.zone ? "zone" : ""}">
        <span class="rank">${r.count > 0 && r.rank <= 3 ? MEDAL[r.rank - 1] : r.rank}</span>
        <span class="who-name">${r.name}${r.zone ? h` <span class="tag">forfeit zone</span>` : ""}<small>${r.streak > 1 ? `🔥 ${r.streak} day streak` : r.last ? `last: ${niceDay(r.last)}` : "no workouts yet"}</small></span>
        <span class="count"><b>${r.count}</b> workouts</span></li>`)}</ol>`;
  const verdict = over
    ? h`<p class="banner end">The challenge is over. ${zoneNames.length ? h`<b>${zoneNames.join(" and ")}</b> face the forfeit.` : "Nobody is in the forfeit zone."}</p>`
    : zoneNames.length
      ? h`<p class="muted">The two with the fewest workouts at the end of December face a forfeit. Right now that is <b>${zoneNames.join(" and ")}</b>.</p>`
      : h`<p class="muted">The two with the fewest workouts at the end of December face a forfeit.</p>`;

  // ---------- who went each day ----------
  const days = challengeDays();
  const went = new Set(allWorkouts.map((w) => `${w.memberId}|${w.day}`));
  const grid = table.length === 0 ? "" : h`<div class="scroll"><table class="grid"><thead><tr><th></th>${days.map((d) => h`<th class="${d === today ? "today" : ""}">${Number(d.slice(8))}</th>`)}</tr></thead><tbody>
    ${table.map((m) => h`<tr><th>${m.name}</th>${days.map((d) => h`<td class="${d > today ? "future" : ""} ${d === today ? "today" : ""}">${went.has(`${m.id}|${d}`) ? "✓" : ""}</td>`)}</tr>`)}</tbody></table></div>`;

  const byDay = new Map<string, typeof allWorkouts>();
  for (const w of allWorkouts) byDay.set(w.day, [...(byDay.get(w.day) ?? []), w]);
  const dayList = [...byDay.keys()].sort().reverse();
  const entries = dayList.length === 0
    ? h`<p class="muted">No workouts logged yet. Be the first.</p>`
    : dayList.map((d) => h`<div class="day"><h3>${niceDay(d)} <small>${byDay.get(d)?.length} went</small></h3>${(byDay.get(d) ?? []).map((w) => h`<div class="entry">
        <div><b>${w.name}</b>${w.note ? h` <span class="muted">${w.note}</span>` : ""}</div>
        <div class="actions">${REACTIONS.map((e) => h`<button type="button" class="react" data-id="${w.id}" data-emoji="${e}" ${closed ? "disabled" : ""}>${e} <span>${w.reactions[e] ?? 0}</span></button>`)}
        ${closed ? "" : h`<button type="button" class="x" data-remove="workout" data-id="${w.id}" data-what="${w.name}'s workout on ${niceDay(d)}" aria-label="Remove this workout">✕</button>`}</div></div>`)}</div>`);

  // ---------- photos ----------
  const feed = allPhotos.length === 0
    ? h`<p class="muted">No photos yet.</p>`
    : h`<select id="photo-filter" aria-label="Show photos of"><option value="">Everyone</option>${table.map((m) => h`<option value="${m.id}">${m.name}</option>`)}</select>
      <div class="photos">${allPhotos.map((p) => h`<figure data-member="${p.memberId}"><img src="${base}/photo/${p.file}" loading="lazy" alt="${p.kind === "progress" ? "Progress pic" : "Workout"} by ${p.name}" data-photo="${p.id}"><figcaption><b>${p.name}</b> · ${niceDay(p.day)}<span class="tag ${p.kind}">${p.kind === "progress" ? "progress" : "workout"}</span></figcaption></figure>`)}</div>`;

  // ---------- lifts ----------
  const recent = lifts.filter((l) => l.isPr).slice(0, 8);
  const best = records(db);
  const liftsHtml = h`${recent.length ? h`<ul class="prs">${recent.map((l) => h`<li>🏆 <b>${l.name}</b> hit a new PR: ${l.exercise} <b>${l.weight} kg</b>${l.reps > 1 ? ` x ${l.reps}` : ""} <small class="muted">${niceDay(l.day)}</small>${closed ? "" : h` <button type="button" class="x" data-remove="pr" data-id="${l.id}" data-what="${l.name}'s ${l.exercise} lift" aria-label="Remove this lift">✕</button>`}</li>`)}</ul>` : h`<p class="muted">No PRs yet. Log a lift below, and when you beat your own best on it, it gets celebrated.</p>`}
    ${best.length ? h`<div class="scroll"><table class="records"><thead><tr><th>Exercise</th><th>Best lift</th><th>Who</th></tr></thead><tbody>${best.map((l) => h`<tr><td>${l.exercise}</td><td>${l.weight} kg${l.reps > 1 ? ` x ${l.reps}` : ""}</td><td>${l.name}</td></tr>`)}</tbody></table></div>` : ""}`;
  const exercises = [...new Set(lifts.map((l) => l.exercise))];

  // ---------- log ----------
  const logForm = closed
    ? h`<p class="banner">${closed}</p>`
    : h`<form id="log-form"><div class="row">${picker("log-who")}<input type="date" name="day" min="${START}" max="${today < END ? today : END}" value="${today < END ? today : END}" aria-label="Date"></div>
      <input type="text" name="note" maxlength="140" placeholder="What did you do? (optional) e.g. legs, 5k run" aria-label="Note">
      <div class="row"><input type="file" name="photo" accept="image/*" aria-label="Photo"><select name="kind" aria-label="Photo type"><option value="workout">Workout screenshot</option><option value="progress">Progress pic</option></select></div>
      <button type="submit" class="primary">Log workout</button><p id="log-msg" class="msg" role="status"></p>
      <p class="muted small">One workout counts per day. Logging again on the same day just adds your photo or note to it.</p></form>`;
  const liftForm = closed
    ? ""
    : h`<form id="pr-form"><div class="row">${picker("pr-who")}</div>
      <div class="row"><input type="text" name="exercise" list="exercises" maxlength="40" placeholder="Exercise e.g. dumbbell bench press" aria-label="Exercise" required><datalist id="exercises">${exercises.map((e) => h`<option value="${e}">`)}</datalist></div>
      <div class="row"><input type="number" name="weight" min="0.5" max="1000" step="0.5" inputmode="decimal" placeholder="Weight (kg)" aria-label="Weight in kg" required><input type="number" name="reps" min="1" max="50" step="1" inputmode="numeric" placeholder="Reps (1 = max)" aria-label="Reps"></div>
      <button type="submit" class="primary">Log lift</button><p id="pr-msg" class="msg" role="status"></p>
      <p class="muted small">Beat your own best on an exercise and you get a PR. A set of several reps is compared by its estimated one-rep max.</p></form>`;

  const members = h`<div class="chips">${table.map((m) => h`<span class="chip">${m.name}${closed ? "" : h` <button type="button" class="x" data-remove="member" data-id="${m.id}" data-what="${m.name} (and their workouts from the board)" aria-label="Remove ${m.name}">✕</button>`}</span>`)}</div>
    ${closed ? "" : h`<form id="member-form" class="row"><input type="text" name="name" maxlength="30" placeholder="Add a name" aria-label="Name to add" required><button type="submit">Add member</button></form><p id="member-msg" class="msg" role="status"></p>`}`;

  const log = activity(db).map((l) => h`<li><span>${l.text}</span> <small class="muted">${new Date(l.at).toLocaleString("en-AU", { timeZone: "Australia/Sydney", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}</small>${l.undo && !closed ? h` <button type="button" class="undo" data-undo="${l.undo}">Undo</button>` : ""}</li>`);

  const totalWorkouts = table.reduce((n, r) => n + r.count, 0);

  return h`<!doctype html>
<html lang="en-AU"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="robots" content="noindex, nofollow">
<title>Gym Challenge · December</title>
<style>${raw(CSS)}</style></head><body>
<main>
<header><h1>🏋️ Gym Challenge</h1><p class="muted">December · ${over ? "finished" : `${daysLeft} day${daysLeft === 1 ? "" : "s"} left`} · ${totalWorkouts} workout${totalWorkouts === 1 ? "" : "s"} logged · fewest workouts face a forfeit</p></header>

<section><h2>Leaderboard</h2>${verdict}${board}</section>
<section><h2>Log a workout</h2>${logForm}</section>
<section><h2>Who went each day</h2>${grid}${entries}</section>
<section><h2>Photos</h2>${feed}</section>
<section><h2>Personal records</h2>${liftsHtml}${liftForm}</section>
<section><h2>Members</h2>${members}</section>
<section><h2>Activity</h2><ul class="log">${log.length ? log : h`<li class="muted">Nothing yet.</li>`}</ul><p class="muted small">Anyone with the link can change things, so every change shows here and removals can be undone.</p></section>
</main>
<div id="lightbox" hidden><img alt=""><div class="lb-bar"><button type="button" id="lb-remove" class="x">Remove photo</button><button type="button" id="lb-close">Close</button></div></div>
<div id="party" hidden><div class="party-card"><div class="big">🏆</div><h2>NEW PR!</h2><p id="party-text"></p></div></div>
${raw(`<script>var BASE = ${JSON.stringify(base)};</script>`)}${raw(SCRIPT)}
</body></html>`.value;
}

const CSS = `
:root { --bg:#f6f7f9; --card:#fff; --text:#16181d; --muted:#667085; --line:#e4e7ec; --accent:#2563eb; --red:#c2261f; --redbg:#fdecea; --green:#12805c; }
@media (prefers-color-scheme: dark) { :root { --bg:#0f1115; --card:#181b22; --text:#eceef2; --muted:#98a2b3; --line:#2a2f3a; --accent:#6ea0ff; --red:#ff7b72; --redbg:#3a1a1a; --green:#4cc9a0; } }
* { box-sizing: border-box; }
body { margin:0; background:var(--bg); color:var(--text); font:16px/1.45 -apple-system, system-ui, "Segoe UI", sans-serif; }
main { max-width: 720px; margin: 0 auto; padding: 16px; }
h1 { margin: 8px 0 2px; font-size: 1.7rem; } h2 { margin: 0 0 10px; font-size: 1.15rem; } h3 { margin: 14px 0 6px; font-size: .95rem; } h3 small { color: var(--muted); font-weight: 400; }
section { background:var(--card); border:1px solid var(--line); border-radius: 14px; padding: 14px; margin: 14px 0; }
.muted { color: var(--muted); } .small { font-size: .82rem; margin: 8px 0 0; }
.board { list-style:none; margin:0; padding:0; } .board li { display:flex; align-items:center; gap:10px; padding:10px 8px; border-radius:10px; border-bottom:1px solid var(--line); }
.board li.zone { background: var(--redbg); border-bottom-color: transparent; margin: 2px 0; } .board li.zone .count b { color: var(--red); }
.rank { width: 2rem; text-align:center; font-weight:700; } .who-name { flex:1; display:flex; flex-direction:column; } .who-name small { color: var(--muted); }
.count b { font-size: 1.25rem; }
.tag { font-size:.7rem; font-weight:600; padding:1px 7px; border-radius:99px; background:var(--line); color:var(--text); vertical-align:middle; margin-left:6px; }
.zone .tag { background: var(--red); color:#fff; } .tag.progress { background: var(--accent); color:#fff; } .tag.workout { background: var(--green); color:#fff; }
.banner { padding:10px 12px; border-radius:10px; background:var(--line); } .banner.end { background: var(--redbg); }
form { display:flex; flex-direction:column; gap:8px; } .row { display:flex; gap:8px; flex-wrap:wrap; } .row > * { flex:1; min-width: 130px; }
input, select, button { font: inherit; padding: 9px 10px; border-radius: 9px; border:1px solid var(--line); background: var(--bg); color: var(--text); }
button { cursor:pointer; } button:disabled { opacity:.5; cursor:default; }
button.primary { background: var(--accent); color:#fff; border-color: transparent; font-weight:600; }
.msg { margin: 0; min-height: 1.2em; font-size:.9rem; color: var(--red); } .msg.ok { color: var(--green); }
.scroll { overflow-x:auto; } .grid { border-collapse: collapse; font-size:.78rem; } .grid th, .grid td { padding: 3px 5px; text-align:center; min-width: 22px; border-bottom:1px solid var(--line); }
.grid tbody th { text-align:left; position: sticky; left:0; background: var(--card); padding-right: 10px; white-space: nowrap; font-weight:500; }
.grid td.future { background: var(--bg); } .grid .today { background: color-mix(in srgb, var(--accent) 18%, transparent); } .grid td { color: var(--green); font-weight:700; }
.day .entry { display:flex; justify-content:space-between; align-items:center; gap:8px; padding:6px 0; border-bottom:1px solid var(--line); flex-wrap:wrap; }
.actions { display:flex; gap:4px; } .react { padding:3px 8px; border-radius:99px; font-size:.85rem; } .x { padding:2px 8px; color: var(--muted); border-color: transparent; background: transparent; }
.photos { display:grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap:10px; margin-top:10px; } .photos figure { margin:0; }
.photos img { width:100%; aspect-ratio: 1; object-fit: cover; border-radius:10px; cursor:zoom-in; background: var(--line); } figcaption { font-size:.8rem; margin-top:3px; }
.prs { padding-left: 0; list-style:none; margin: 0 0 12px; } .prs li { padding: 4px 0; } .records { border-collapse: collapse; width:100%; margin-bottom:12px; font-size:.9rem; } .records th, .records td { text-align:left; padding:5px 8px; border-bottom:1px solid var(--line); }
.chips { display:flex; flex-wrap:wrap; gap:6px; margin-bottom:10px; } .chip { background:var(--bg); border:1px solid var(--line); border-radius:99px; padding:2px 4px 2px 12px; }
.log { list-style:none; padding:0; margin:0; font-size:.88rem; } .log li { padding:5px 0; border-bottom:1px solid var(--line); } .undo { padding:1px 8px; font-size:.78rem; }
#lightbox, #party { position:fixed; inset:0; background: rgba(0,0,0,.88); display:flex; flex-direction:column; align-items:center; justify-content:center; z-index:10; padding:12px; }
#lightbox[hidden], #party[hidden] { display:none; } #lightbox img { max-width:100%; max-height: 78vh; border-radius:10px; } .lb-bar { margin-top:12px; display:flex; gap:10px; }
.party-card { background: var(--card); border-radius: 20px; padding: 28px 34px; text-align:center; animation: pop .4s ease-out; max-width: 90vw; } .big { font-size: 4rem; animation: wiggle .6s ease-in-out 3; }
.confetti { position:fixed; top:-2rem; font-size:1.6rem; animation: fall linear forwards; pointer-events:none; z-index:11; }
@keyframes pop { from { transform: scale(.4); opacity:0; } to { transform: scale(1); opacity:1; } }
@keyframes wiggle { 0%,100% { transform: rotate(-10deg); } 50% { transform: rotate(10deg) scale(1.15); } }
@keyframes fall { to { transform: translateY(110vh) rotate(540deg); } }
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

// Remember who you are on this phone.
document.querySelectorAll("select.who").forEach(function (s) {
  var saved = remember("gym-who");
  if (saved && s.querySelector('option[value="' + saved + '"]')) s.value = saved;
  s.addEventListener("change", function () { remember("gym-who", s.value); document.querySelectorAll("select.who").forEach(function (o) { o.value = s.value; }); });
});

var logForm = $("#log-form");
if (logForm) logForm.addEventListener("submit", function (e) {
  e.preventDefault();
  var who = $("#log-who").value;
  if (!who) return say("#log-msg", "Pick who you are first.");
  var data = new FormData(logForm);
  data.set("memberId", who);
  if (!data.get("photo") || !data.get("photo").size) data.delete("photo");
  say("#log-msg", data.get("photo") ? "Uploading..." : "Saving...", true);
  fetch(BASE + "/log", { method: "POST", body: data }).then(function (r) { return r.json(); }).catch(function () { return { ok: false, error: "No connection. Try again." }; })
    .then(function (d) { if (d.ok) reload(); else say("#log-msg", d.error); });
});

var prForm = $("#pr-form");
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
  var t = e.target.closest("button, img");
  if (!t) return;
  if (t.dataset.remove) {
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

var filter = $("#photo-filter");
if (filter) filter.addEventListener("change", function () {
  document.querySelectorAll(".photos figure").forEach(function (f) { f.hidden = filter.value !== "" && f.dataset.member !== filter.value; });
});
</script>`;
