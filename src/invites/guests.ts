import type Database from "better-sqlite3";
import { esc } from "../html";

// A temporary guest list at /invites: tick who is coming, who is drinking and who is bringing a +1.
// It is its own page (not part of the dashboard); routes.ts puts it behind the same access rules as the dashboards.

export const GROUPS: { title: string; names: string[] }[] = [
  { title: "ATM + Extras", names: ["Rijul", "Ramya", "Sajid", "Devarsh", "Abhi", "Nav", "Raminder", "Pranav", "Vansh", "Gaurang", "Aadi Chaabra", "Aryan Mehra", "Hetav", "Manik"] },
  { title: "LADS", names: ["Seniru", "Siva", "Manek", "Tharun", "Andric", "Jeev", "Ziyad", "Manvir", "Ajinkya", "Aatish", "Shrey", "Pranshu"] },
  { title: "INDSOC", names: ["Pranjal", "Manush", "Suhani", "Garvika", "Samyukta", "Shivi", "Yash", "Yuv", "Aarav", "Jiya", "Aadharsh", "Aryan Vasu", "Dharrshen", "Shahana"] },
  { title: "SYA", names: ["Gobind", "Mehar", "Hridey", "Ajay"] },
  { title: "Extras", names: ["Riyansh", "Lablade"] },
];

export const FIELDS = ["coming", "drinking", "plus_one"] as const;
export type Field = (typeof FIELDS)[number];

export function createInviteTables(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS invite_guests (
    name     TEXT PRIMARY KEY,
    coming   INTEGER NOT NULL DEFAULT 0,
    drinking INTEGER NOT NULL DEFAULT 0,
    plus_one INTEGER NOT NULL DEFAULT 0
  )`);
}

export const allNames = (): string[] => GROUPS.flatMap((g) => g.names);

type Row = Record<Field, number>;
const rows = (db: Database.Database): Map<string, Row> =>
  new Map((db.prepare(`SELECT name, coming, drinking, plus_one FROM invite_guests`).all() as (Row & { name: string })[]).map((r) => [r.name, r]));

/** Only guests who are coming count. People = those coming + their +1s. Drinkers = those coming who are drinking (a +1 is not counted as a drinker). */
export function totals(db: Database.Database): { invited: number; coming: number; plusOnes: number; people: number; drinkers: number } {
  const saved = rows(db);
  let coming = 0, plusOnes = 0, drinkers = 0;
  for (const name of allNames()) {
    const r = saved.get(name);
    if (!r?.coming) continue;
    coming++;
    plusOnes += r.plus_one;
    drinkers += r.drinking;
  }
  return { invited: allNames().length, coming, plusOnes, people: coming + plusOnes, drinkers };
}

/** Save one tick. Un-ticking "coming" clears the other two. Returns false for a name or field that is not on the list. */
export function setTick(db: Database.Database, name: string, field: string, on: boolean): boolean {
  if (!allNames().includes(name) || !(FIELDS as readonly string[]).includes(field)) return false;
  db.prepare(`INSERT OR IGNORE INTO invite_guests (name) VALUES (?)`).run(name);
  if (field === "coming" && !on) db.prepare(`UPDATE invite_guests SET coming = 0, drinking = 0, plus_one = 0 WHERE name = ?`).run(name);
  else db.prepare(`UPDATE invite_guests SET ${field} = ? WHERE name = ?`).run(on ? 1 : 0, name);
  return true;
}

export function invitesPage(db: Database.Database): string {
  const saved = rows(db);
  const t = totals(db);
  const box = (name: string, field: Field, label: string) => {
    const r = saved.get(name);
    const disabled = field !== "coming" && !r?.coming ? " disabled" : "";
    return `<label class="tick"><input type="checkbox" data-name="${esc(name)}" data-field="${field}"${r?.[field] ? " checked" : ""}${disabled}><span>${label}</span></label>`;
  };
  const groups = GROUPS.map(
    (g) => `<section><h2>${esc(g.title)}</h2>${g.names.map((n) => `<div class="guest"><div class="name">${esc(n)}</div>${box(n, "coming", "Coming")}${box(n, "drinking", "Drinking")}${box(n, "plus_one", "+1")}</div>`).join("")}</section>`,
  ).join("");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Guest list</title>
<style>
:root { --bg: #fff; --fg: #1d2127; --muted: #6a717c; --line: #dfe2e7; --card: #f4f5f7; --accent: #2f6fed; }
@media (prefers-color-scheme: dark) { :root { --bg: #14171b; --fg: #e8eaee; --muted: #9aa1ac; --line: #2a2f36; --card: #1c2025; --accent: #6b9cff; } }
* { box-sizing: border-box; }
body { margin: 0; font: 16px/1.4 system-ui, sans-serif; background: var(--bg); color: var(--fg); }
header { position: sticky; top: 0; z-index: 1; background: var(--bg); border-bottom: 1px solid var(--line); padding: 12px 16px; }
h1 { margin: 0 0 8px; font-size: 20px; }
.totals { display: flex; gap: 8px; flex-wrap: wrap; }
.totals div { background: var(--card); border-radius: 10px; padding: 6px 12px; }
.totals b { display: block; font-size: 22px; }
.totals span { color: var(--muted); font-size: 12px; }
main { padding: 0 16px 40px; max-width: 640px; margin: 0 auto; }
h2 { margin: 24px 0 8px; font-size: 14px; text-transform: uppercase; letter-spacing: .06em; color: var(--muted); }
.guest { display: flex; align-items: center; gap: 6px; padding: 8px 0; border-bottom: 1px solid var(--line); }
.name { flex: 1; min-width: 0; font-weight: 600; }
.tick { display: flex; align-items: center; gap: 4px; padding: 6px 8px; border-radius: 8px; background: var(--card); font-size: 14px; }
.tick input { width: 18px; height: 18px; accent-color: var(--accent); }
.tick input:disabled + span { opacity: .4; }
#err { color: #d33; font-size: 13px; min-height: 1em; }
</style></head><body>
<header><h1>Guest list</h1>
<div class="totals">
<div><b id="t-people">${t.people}</b><span>people total</span></div>
<div><b id="t-drinkers">${t.drinkers}</b><span>drinkers</span></div>
<div><b id="t-coming">${t.coming}</b><span>coming of ${t.invited}</span></div>
<div><b id="t-plus">${t.plusOnes}</b><span>+1s</span></div>
</div><div id="err"></div></header>
<main>${groups}<p class="muted" style="color:var(--muted);font-size:13px">People = guests coming + their +1s. Drinkers = guests who are coming and drinking (a +1 is not counted as a drinker).</p></main>
<script>
document.addEventListener("change", function (e) {
  var box = e.target;
  if (!box.dataset || !box.dataset.field) return;
  var row = box.closest(".guest");
  fetch("/invites/set", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: box.dataset.name, field: box.dataset.field, on: box.checked }) })
    .then(function (r) { return r.json(); })
    .then(function (d) {
      if (!d.totals) throw new Error(d.error || "failed");
      document.getElementById("err").textContent = "";
      document.getElementById("t-people").textContent = d.totals.people;
      document.getElementById("t-drinkers").textContent = d.totals.drinkers;
      document.getElementById("t-coming").textContent = d.totals.coming;
      document.getElementById("t-plus").textContent = d.totals.plusOnes;
    })
    .catch(function () { box.checked = !box.checked; document.getElementById("err").textContent = "Could not save. Check you are online and try again."; })
    .then(function () {
      var coming = row.querySelector('[data-field="coming"]');
      if (!coming.checked) row.querySelectorAll('[data-field="drinking"],[data-field="plus_one"]').forEach(function (b) { b.checked = false; });
      row.querySelectorAll('[data-field="drinking"],[data-field="plus_one"]').forEach(function (b) { b.disabled = !coming.checked; });
    });
});
</script></body></html>`;
}
