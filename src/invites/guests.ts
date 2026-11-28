import type Database from "better-sqlite3";
import { PageLayout, Section, StatTile, TileRow } from "../ui/components";
import { h, raw } from "../ui/html";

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

export function invitesPage(db: Database.Database, now: Date): string {
  const saved = rows(db);
  const t = totals(db);
  const box = (name: string, field: Field) => {
    const r = saved.get(name);
    const label = `${name}: ${field === "plus_one" ? "bringing a +1" : field}`;
    return h`<input type="checkbox" data-name="${name}" data-field="${field}" aria-label="${label}"${raw(r?.[field] ? " checked" : "")}${raw(field !== "coming" && !r?.coming ? " disabled" : "")}>`;
  };
  const table = (g: { title: string; names: string[] }) =>
    h`<div class="table-wrap"><table class="data"><thead><tr><th>Name</th><th>Coming</th><th>Drinking</th><th>+1</th></tr></thead><tbody>${g.names.map((n) => h`<tr><td>${n}</td><td>${box(n, "coming")}</td><td>${box(n, "drinking")}</td><td>${box(n, "plus_one")}</td></tr>`)}</tbody></table></div>`;
  const total = (key: string, n: number) => h`<span data-total="${key}">${n}</span>`;
  const body = h`<p id="invites-err" class="muted" role="status"></p>
${TileRow([
  StatTile({ label: "People total", value: total("people", t.people), sub: "coming + their +1s" }),
  StatTile({ label: "Drinkers", value: total("drinkers", t.drinkers), sub: "guests who are coming and drinking" }),
  StatTile({ label: "Coming", value: total("coming", t.coming), sub: `of ${t.invited} invited` }),
  StatTile({ label: "Bringing a +1", value: total("plusOnes", t.plusOnes) }),
])}
${GROUPS.map((g) => Section(g.title, table(g), g.names.length))}
${raw(SCRIPT)}`;
  return PageLayout({ title: "Invites", active: "invites", body, now, subtitle: "Who is coming, who is drinking, who is bringing a +1. Ticks save as you tap." });
}

const SCRIPT = `<script>
document.addEventListener("change", function (e) {
  var box = e.target;
  if (!box.dataset || !box.dataset.field) return;
  var row = box.closest("tr");
  var err = document.getElementById("invites-err");
  fetch("/invites/set", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: box.dataset.name, field: box.dataset.field, on: box.checked }) })
    .then(function (r) { return r.json(); })
    .then(function (d) {
      if (!d.totals) throw new Error(d.error || "failed");
      err.textContent = "";
      Object.keys(d.totals).forEach(function (k) {
        var el = document.querySelector('[data-total="' + k + '"]');
        if (el) el.textContent = d.totals[k];
      });
    })
    .catch(function () { box.checked = !box.checked; err.textContent = "Could not save. Check you are online and try again."; })
    .then(function () {
      var coming = row.querySelector('[data-field="coming"]');
      row.querySelectorAll('[data-field="drinking"],[data-field="plus_one"]').forEach(function (b) {
        if (!coming.checked) b.checked = false;
        b.disabled = !coming.checked;
      });
    });
});
</script>`;
