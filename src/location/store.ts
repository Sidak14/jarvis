import type Database from "better-sqlite3";

// Where I am, from the phone's "enter" / "leave" automations (Shortcuts). The places the phone knows
// are home, work and gym; anywhere else is "Other".

/** Who can report a location: the webhook path (/webhook/location/me) and the name shown on the home screen. */
export const PEOPLE = [
  { key: "me", name: "Gurveer" },
  { key: "mom", name: "Mom" },
  { key: "sukhleen", name: "Sukhleen" },
] as const;
export type PersonKey = (typeof PEOPLE)[number]["key"];

export const PLACES = ["home", "work", "gym"] as const;
export const EVENTS = ["enter", "leave"] as const;
export type KnownPlace = (typeof PLACES)[number];
export type LocationEvent = (typeof EVENTS)[number];
export type Where = "Home" | "Work" | "Gym" | "Other";

const label = (p: KnownPlace): Where => (p === "home" ? "Home" : p === "work" ? "Work" : "Gym");

/** Reads {"kind": "location", "place": "home|work|gym", "event": "enter|leave"}. null if it is anything else. */
export function parseLocation(body: unknown): { place: KnownPlace; event: LocationEvent } | null {
  if (typeof body !== "object" || body === null) return null;
  const b = body as Record<string, unknown>;
  if (b.kind !== undefined && String(b.kind).trim().toLowerCase() !== "location") return null;
  const place = String(b.place ?? "").trim().toLowerCase();
  const event = String(b.event ?? "").trim().toLowerCase();
  if (!(PLACES as readonly string[]).includes(place) || !(EVENTS as readonly string[]).includes(event)) return null;
  return { place: place as KnownPlace, event: event as LocationEvent };
}

export function currentLocation(db: Database.Database, person: PersonKey): { place: Where; since: string } | null {
  return (db.prepare(`SELECT place, since FROM person_location WHERE person = ?`).get(person) as { place: Where; since: string } | undefined) ?? null;
}

/**
 * Enter X: I am at X. Leave X: I am "Other", but only if I was at X (a late "leave work" that arrives after
 * "enter gym" must not undo the gym). Every report is logged.
 */
export function applyLocation(db: Database.Database, person: PersonKey, report: { place: KnownPlace; event: LocationEvent }, now: Date): Where {
  const at = now.toISOString();
  db.prepare(`INSERT INTO location_events (person, place, event, received_at) VALUES (?, ?, ?, ?)`).run(person, report.place, report.event, at);
  const current = currentLocation(db, person);
  const next: Where = report.event === "enter" ? label(report.place) : current?.place === label(report.place) ? "Other" : (current?.place ?? "Other");
  if (current?.place !== next || !current) {
    db.prepare(`INSERT INTO person_location (person, place, since) VALUES (?, ?, ?) ON CONFLICT(person) DO UPDATE SET place = excluded.place, since = excluded.since`).run(person, next, at);
  }
  return next;
}

/** Reads {"kind": "driving", "event": "start|stop"} (CarPlay connected / disconnected). null if it is anything else. */
export function parseDriving(body: unknown): { driving: boolean } | null {
  if (typeof body !== "object" || body === null) return null;
  const b = body as Record<string, unknown>;
  if (String(b.kind ?? "").trim().toLowerCase() !== "driving") return null;
  const event = String(b.event ?? "").trim().toLowerCase();
  if (event !== "start" && event !== "stop") return null;
  return { driving: event === "start" };
}

export function currentDriving(db: Database.Database, person: PersonKey): { driving: boolean; since: string } | null {
  const row = db.prepare(`SELECT driving, since FROM person_driving WHERE person = ?`).get(person) as { driving: number; since: string } | undefined;
  return row ? { driving: row.driving === 1, since: row.since } : null;
}

/** Records that the phone connected to / left the car. The time only changes when the state does (a repeated "start" keeps the first). */
export function applyDriving(db: Database.Database, person: PersonKey, driving: boolean, now: Date): void {
  const current = currentDriving(db, person);
  if (current?.driving === driving) return;
  db.prepare(`INSERT INTO person_driving (person, driving, since) VALUES (?, ?, ?) ON CONFLICT(person) DO UPDATE SET driving = excluded.driving, since = excluded.since`).run(person, driving ? 1 : 0, now.toISOString());
}

/** Reads {"kind": "position", "lat": -33.7, "lng": 150.9, "accuracy": 12}. null if it is anything else. */
export function parsePosition(body: unknown): { lat: number; lng: number; accuracy: number | null } | null {
  if (typeof body !== "object" || body === null) return null;
  const b = body as Record<string, unknown>;
  if (String(b.kind ?? "").trim().toLowerCase() !== "position") return null;
  const num = (v: unknown) => (typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN);
  const lat = num(b.lat);
  const lng = num(b.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) return null;
  const acc = num(b.accuracy);
  return { lat, lng, accuracy: Number.isFinite(acc) && acc >= 0 ? Math.round(acc) : null };
}

export function currentPosition(db: Database.Database, person: PersonKey): { lat: number; lng: number; accuracy: number | null; at: string } | null {
  return (db.prepare(`SELECT lat, lng, accuracy, at FROM person_position WHERE person = ?`).get(person) as { lat: number; lng: number; accuracy: number | null; at: string } | undefined) ?? null;
}

export function applyPosition(db: Database.Database, person: PersonKey, p: { lat: number; lng: number; accuracy: number | null }, now: Date): void {
  db.prepare(`INSERT INTO person_position (person, lat, lng, accuracy, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(person) DO UPDATE SET lat = excluded.lat, lng = excluded.lng, accuracy = excluded.accuracy, at = excluded.at`).run(person, p.lat, p.lng, p.accuracy, now.toISOString());
}
