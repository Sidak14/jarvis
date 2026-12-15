import type Database from "better-sqlite3";

// A private notebook about his friends: what they told him, what they are up to, what he promised. Only what HE tells Jarvis is
// saved (never anyone's messages). It lives in data/jarvis.db (git-ignored) and is not shown on any page.

export const KINDS = ["news", "fact", "loop", "promise"] as const;
export type Kind = (typeof KINDS)[number];

export interface Friend {
  id: number;
  name: string;
}
export interface Note {
  id: number;
  friend_id: number;
  friend: string;
  at: string;
  kind: Kind;
  text: string;
  on_date: string | null;
}

export function createFriendTables(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS friends (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      name       TEXT NOT NULL UNIQUE COLLATE NOCASE,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS friend_notes (
      id        INTEGER PRIMARY KEY AUTOINCREMENT,
      friend_id INTEGER NOT NULL REFERENCES friends(id) ON DELETE CASCADE,
      at        TEXT NOT NULL,
      kind      TEXT NOT NULL DEFAULT 'news',
      text      TEXT NOT NULL,
      on_date   TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_friend_notes ON friend_notes (friend_id, at DESC);
  `);
}

const TZ = "Australia/Sydney";
export const sydneyDay = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);

/** A name as he says it: trimmed, one line, capitalised first letter. */
export const cleanName = (s: string) => {
  const n = s.replace(/\s+/g, " ").trim().slice(0, 40);
  return n.charAt(0).toUpperCase() + n.slice(1);
};

/** The friend called this (any case), or, failing that, the one friend whose name starts with it. */
export function findFriend(db: Database.Database, name: string): Friend | null {
  const n = cleanName(name);
  if (!n) return null;
  const exact = db.prepare(`SELECT id, name FROM friends WHERE name = ?`).get(n) as Friend | undefined;
  if (exact) return exact;
  const starts = db.prepare(`SELECT id, name FROM friends WHERE name LIKE ? ESCAPE '\\'`).all(`${n.replace(/[%_\\]/g, "\\$&")}%`) as Friend[];
  return starts.length === 1 ? starts[0] : null;
}

/** Saves a note, creating the friend the first time. The same note again within a day is not saved twice. */
export function addNote(db: Database.Database, opts: { friend: string; text: string; kind?: Kind; onDate?: string | null }, now: Date): { note: Note; created: boolean; duplicate: boolean } {
  let friend = findFriend(db, opts.friend);
  let created = false;
  if (!friend) {
    const name = cleanName(opts.friend);
    if (!name) throw new Error("no name");
    const r = db.prepare(`INSERT INTO friends (name, created_at) VALUES (?, ?)`).run(name, now.toISOString());
    friend = { id: Number(r.lastInsertRowid), name };
    created = true;
  }
  const text = opts.text.replace(/\s+/g, " ").trim().slice(0, 500);
  const dup = db.prepare(`SELECT id FROM friend_notes WHERE friend_id = ? AND text = ? AND at > ?`).get(friend.id, text, new Date(now.getTime() - 86_400_000).toISOString()) as { id: number } | undefined;
  if (dup) return { note: getNote(db, dup.id)!, created, duplicate: true };
  const r = db.prepare(`INSERT INTO friend_notes (friend_id, at, kind, text, on_date) VALUES (?, ?, ?, ?, ?)`).run(friend.id, now.toISOString(), opts.kind ?? "news", text, opts.onDate ?? null);
  return { note: getNote(db, Number(r.lastInsertRowid))!, created, duplicate: false };
}

export const getNote = (db: Database.Database, id: number) =>
  db.prepare(`SELECT n.id, n.friend_id, f.name AS friend, n.at, n.kind, n.text, n.on_date FROM friend_notes n JOIN friends f ON f.id = n.friend_id WHERE n.id = ?`).get(id) as Note | undefined;

export const deleteNote = (db: Database.Database, id: number): boolean => db.prepare(`DELETE FROM friend_notes WHERE id = ?`).run(id).changes > 0;

export const notesFor = (db: Database.Database, friendId: number, limit = 20) =>
  db.prepare(`SELECT n.id, n.friend_id, f.name AS friend, n.at, n.kind, n.text, n.on_date FROM friend_notes n JOIN friends f ON f.id = n.friend_id WHERE n.friend_id = ? ORDER BY n.at DESC, n.id DESC LIMIT ?`).all(friendId, limit) as Note[];

const when = (iso: string) => new Intl.DateTimeFormat("en-AU", { timeZone: TZ, day: "numeric", month: "short" }).format(new Date(iso));
const dateText = (d: string) => new Intl.DateTimeFormat("en-AU", { timeZone: "UTC", weekday: "long", day: "numeric", month: "short" }).format(new Date(`${d}T00:00:00Z`));

/** Everything about one friend, or a list of all friends with what is coming up, in plain words for the assistant. */
export function lookup(db: Database.Database, name: string | undefined, now: Date): string {
  const today = sydneyDay(now);
  if (name?.trim()) {
    const f = findFriend(db, name);
    if (!f) return `I have nothing saved about ${cleanName(name)}.`;
    const notes = notesFor(db, f.id);
    if (!notes.length) return `${f.name}: no notes yet.`;
    return `${f.name}:\n${notes.map((n) => `- [#${n.id}] ${n.kind}, told ${when(n.at)}: ${n.text}${n.on_date ? ` (date: ${dateText(n.on_date)}${n.on_date < today ? ", already passed" : ""})` : ""}`).join("\n")}`;
  }
  const friends = db.prepare(`SELECT f.name, count(n.id) AS notes, max(n.at) AS last FROM friends f LEFT JOIN friend_notes n ON n.friend_id = f.id GROUP BY f.id ORDER BY last DESC`).all() as { name: string; notes: number; last: string | null }[];
  if (!friends.length) return "No friends saved yet.";
  const upcoming = db.prepare(`SELECT f.name, n.text, n.on_date FROM friend_notes n JOIN friends f ON f.id = n.friend_id WHERE n.on_date >= ? ORDER BY n.on_date LIMIT 10`).all(today) as { name: string; text: string; on_date: string }[];
  return `Friends: ${friends.map((f) => `${f.name} (${f.notes} note${f.notes === 1 ? "" : "s"}${f.last ? `, last ${when(f.last)}` : ""})`).join("; ")}.${upcoming.length ? `\nComing up: ${upcoming.map((u) => `${dateText(u.on_date)}: ${u.name}, ${u.text}`).join("; ")}.` : ""}`;
}

/** 9am Sydney on a date (YYYY-MM-DD), as a real time. */
export function morningOf(date: string, hour = 9, minute = 0): Date {
  const [y, m, d] = date.split("-").map(Number);
  for (const off of [10, 11]) {
    const t = new Date(Date.UTC(y, m - 1, d, hour - off, minute));
    if (Number(new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", hour12: false }).format(t)) % 24 === hour && sydneyDay(t) === date) return t;
  }
  return new Date(Date.UTC(y, m - 1, d, hour - 11, minute));
}
