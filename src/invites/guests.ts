import type Database from "better-sqlite3";
import { addColumnIfMissing } from "../sqlite";
import { PageLayout, Section, StatTile, TileRow } from "../ui/components";
import { h, raw } from "../ui/html";

// A temporary guest list at /invites: mark each person as not answered, not coming or coming, and whether they are drinking and bringing a +1.
// It is its own page (not part of the dashboard); routes.ts puts it behind the same access rules as the dashboards.

export const GROUPS: { title: string; names: string[] }[] = [
  { title: "ATM + Extras", names: ["Rijul", "Ramya", "Sajid", "Devarsh", "Abhi", "Nav", "Raminder", "Pranav", "Vansh", "Gaurang", "Aadi Chaabra", "Aryan Mehra", "Hetav", "Manik"] },
  { title: "LADS", names: ["Seniru", "Siva", "Manek", "Tharun", "Andric", "Jeev", "Ziyad", "Manvir", "Ajinkya", "Aatish", "Shrey", "Pranshu"] },
  { title: "INDSOC", names: ["Pranjal", "Manush", "Suhani", "Garvika", "Samyukta", "Shivi", "Yash", "Yuv", "Aarav", "Jiya", "Aadharsh", "Aryan Vasu", "Dharrshen", "Shahana"] },
  { title: "SYA", names: ["Gobind", "Mehar", "Hridey", "Ajay"] },
  { title: "Extras", names: ["Riyansh", "Lablade"] },
];

export const REPLIES = ["none", "not_coming", "coming"] as const;
export type Reply = (typeof REPLIES)[number];
const REPLY_LABEL: Record<Reply, string> = { none: "Not answered", not_coming: "Not coming", coming: "Coming" };
export const TICKS = ["drinking", "plus_one"] as const;

export function createInviteTables(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS invite_guests (
    name     TEXT PRIMARY KEY,
    coming   INTEGER NOT NULL DEFAULT 0,
    drinking INTEGER NOT NULL DEFAULT 0,
    plus_one INTEGER NOT NULL DEFAULT 0
  )`);
  // The answer replaced the old coming tick. `coming` is kept in step with it so the first ticks saved carry over.
  addColumnIfMissing(db, "invite_guests", "reply", "TEXT NOT NULL DEFAULT 'none'");
  db.exec(`UPDATE invite_guests SET reply = 'coming' WHERE coming = 1 AND reply = 'none'`);
}

export const allNames = (): string[] => GROUPS.flatMap((g) => g.names);

interface Row { reply: Reply; drinking: number; plus_one: number }
const rows = (db: Database.Database): Map<string, Row> =>
  new Map((db.prepare(`SELECT name, reply, drinking, plus_one FROM invite_guests`).all() as (Row & { name: string })[]).map((r) => [r.name, r]));

export interface Totals { invited: number; coming: number; notComing: number; notAnswered: number; plusOnes: number; people: number; drinkers: number }

/** Only guests who are coming count towards people and drinkers. People = those coming + their +1s. Drinkers = those coming who are drinking (a +1 is not counted as a drinker). */
export function totals(db: Database.Database): Totals {
  const saved = rows(db);
  const t: Totals = { invited: allNames().length, coming: 0, notComing: 0, notAnswered: 0, plusOnes: 0, people: 0, drinkers: 0 };
  for (const name of allNames()) {
    const r = saved.get(name);
    if (r?.reply === "coming") {
      t.coming++;
      t.plusOnes += r.plus_one;
      t.drinkers += r.drinking;
    } else if (r?.reply === "not_coming") t.notComing++;
    else t.notAnswered++;
  }
  t.people = t.coming + t.plusOnes;
  return t;
}

/**
 * Save one change: field "reply" with value none | not_coming | coming, or field drinking / plus_one with true or false.
 * Anything but "coming" clears drinking and the +1. Returns false for a name, field or value that is not allowed.
 */
export function setField(db: Database.Database, name: string, field: string, value: unknown): boolean {
  if (!allNames().includes(name)) return false;
  if (field === "reply") {
    if (!(REPLIES as readonly unknown[]).includes(value)) return false;
    db.prepare(`INSERT OR IGNORE INTO invite_guests (name) VALUES (?)`).run(name);
    const coming = value === "coming";
    db.prepare(`UPDATE invite_guests SET reply = ?, coming = ?, drinking = CASE WHEN ? THEN drinking ELSE 0 END, plus_one = CASE WHEN ? THEN plus_one ELSE 0 END WHERE name = ?`).run(value, coming ? 1 : 0, coming ? 1 : 0, coming ? 1 : 0, name);
    return true;
  }
  if (!(TICKS as readonly string[]).includes(field) || typeof value !== "boolean") return false;
  db.prepare(`INSERT OR IGNORE INTO invite_guests (name) VALUES (?)`).run(name);
  db.prepare(`UPDATE invite_guests SET ${field} = ? WHERE name = ? AND reply = 'coming'`).run(value ? 1 : 0, name);
  return true;
}

export function invitesPage(db: Database.Database, now: Date): string {
  const saved = rows(db);
  const t = totals(db);
  // Left = not coming, middle = not answered, right = coming.
  const ORDER: Reply[] = ["not_coming", "none", "coming"];
  const answer = (name: string) => {
    const r = saved.get(name)?.reply ?? "none";
    return h`<div class="tri-wrap"><div class="tri" role="radiogroup" data-name="${name}" data-field="reply" data-state="${r}" aria-label="${name}: answer">${ORDER.map((v) => h`<button type="button" role="radio" data-value="${v}" aria-checked="${v === r ? "true" : "false"}" aria-label="${REPLY_LABEL[v]}" title="${REPLY_LABEL[v]}"></button>`)}<span class="tri-knob"></span></div><span class="tri-label" data-state="${r}">${REPLY_LABEL[r]}</span></div>`;
  };
  const box = (name: string, field: (typeof TICKS)[number]) => {
    const r = saved.get(name);
    const label = `${name}: ${field === "plus_one" ? "bringing a +1" : field}`;
    return h`<input type="checkbox" data-name="${name}" data-field="${field}" aria-label="${label}"${raw(r?.[field] ? " checked" : "")}${raw(r?.reply !== "coming" ? " disabled" : "")}>`;
  };
  const table = (g: { title: string; names: string[] }) =>
    h`<div class="table-wrap"><table class="data"><thead><tr><th>Name</th><th>Answer</th><th>Drinking</th><th>+1</th></tr></thead><tbody>${g.names.map((n) => h`<tr><td>${n}</td><td>${answer(n)}</td><td>${box(n, "drinking")}</td><td>${box(n, "plus_one")}</td></tr>`)}</tbody></table></div>`;
  const total = (key: string, n: number) => h`<span data-total="${key}">${n}</span>`;
  const body = h`<p id="invites-err" class="muted" role="status"></p>
${TileRow([
  StatTile({ label: "People total", value: total("people", t.people), sub: "coming + their +1s" }),
  StatTile({ label: "Drinkers", value: total("drinkers", t.drinkers), sub: "guests who are coming and drinking" }),
  StatTile({ label: "Coming", value: total("coming", t.coming), sub: `of ${t.invited} invited` }),
  StatTile({ label: "Not coming", value: total("notComing", t.notComing) }),
  StatTile({ label: "Not answered", value: total("notAnswered", t.notAnswered), sub: "still waiting to hear" }),
  StatTile({ label: "Bringing a +1", value: total("plusOnes", t.plusOnes) }),
])}
${GROUPS.map((g) => Section(g.title, table(g), g.names.length))}
${raw(SCRIPT)}`;
  return PageLayout({ title: "Invites", active: "invites", body, now, subtitle: "Who has answered, who is coming, who is drinking, who is bringing a +1. Changes save as you make them." });
}

const SCRIPT = `<script>
var LABEL = { none: "Not answered", not_coming: "Not coming", coming: "Coming" };
function send(name, field, value) {
  return fetch("/invites/set", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: name, field: field, value: value }) })
    .then(function (r) { return r.json(); })
    .then(function (d) {
      if (!d.totals) throw new Error(d.error || "failed");
      Object.keys(d.totals).forEach(function (k) {
        var t = document.querySelector('[data-total="' + k + '"]');
        if (t) t.textContent = d.totals[k];
      });
    });
}
function showState(tri, state) {
  tri.dataset.state = state;
  tri.querySelectorAll("button").forEach(function (b) { b.setAttribute("aria-checked", b.dataset.value === state ? "true" : "false"); });
  var label = tri.parentNode.querySelector(".tri-label");
  label.textContent = LABEL[state];
  label.dataset.state = state;
  var row = tri.closest("tr");
  row.querySelectorAll('[data-field="drinking"],[data-field="plus_one"]').forEach(function (b) {
    if (state !== "coming") b.checked = false;
    b.disabled = state !== "coming";
  });
}
var err = document.getElementById("invites-err");
var failed = function () { err.textContent = "Could not save. Check you are online and try again."; };
document.addEventListener("click", function (e) {
  var btn = e.target.closest(".tri button");
  if (!btn) return;
  var tri = btn.parentNode;
  var before = tri.dataset.state;
  if (btn.dataset.value === before) return;
  showState(tri, btn.dataset.value);
  send(tri.dataset.name, "reply", btn.dataset.value).then(function () { err.textContent = ""; }).catch(function () { showState(tri, before); failed(); });
});
document.addEventListener("change", function (e) {
  var box = e.target;
  if (!box.dataset || (box.dataset.field !== "drinking" && box.dataset.field !== "plus_one")) return;
  send(box.dataset.name, box.dataset.field, box.checked).then(function () { err.textContent = ""; }).catch(function () { box.checked = !box.checked; failed(); });
});
</script>`;
