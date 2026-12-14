// The photo timeline's data: which files go on it, in what order, and the data.js / other.js text the page reads. The pure part;
// the file work (sips, avconvert) is in build-cli.ts. Photo clocks are not trustworthy (phones export with the wrong date, WhatsApp
// photos have none), so every file's time lives in data/timeline/timeline.json and is only guessed for a file that is not in there yet.

export const PHOTO = /\.(jpe?g|heic|png|dng)$/i;
export const VIDEO = /\.(mov|mp4|m4v)$/i;

export type Kind = "photo" | "video";
/** The little clip an iPhone saves beside a Live Photo (IMG_1234_live.MOV) is not a video of its own. */
export const LIVE_CLIP = /_live\.(mov|mp4)$/i;
export const kindOf = (name: string): Kind | null => (LIVE_CLIP.test(name) ? null : PHOTO.test(name) ? "photo" : VIDEO.test(name) ? "video" : null);

export interface TimelineConfig {
  /** The weekend itself: photos inside go on the timeline, the rest go to other.js. */
  from: string;
  to: string;
  /** name -> when it was taken (ISO with offset). */
  times: Record<string, string>;
  /** Names to leave out (duplicates, chat files). */
  skip: string[];
}

export interface Entry {
  name: string;
  time: string;
  kind: Kind;
  dur: number | null;
}
export interface Placed extends Entry {
  view: string;
  thumb: string;
}

/** Sydney's offset from UTC on that day, as "+11:00". */
export function sydneyOffset(y: number, mo: number, d: number, h = 12): string {
  const probe = new Date(Date.UTC(y, mo - 1, d, h));
  const parts = new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Sydney", timeZoneName: "shortOffset" }).formatToParts(probe);
  const m = /GMT([+-]\d+)(?::(\d+))?/.exec(parts.find((p) => p.type === "timeZoneName")?.value ?? "");
  const hours = m ? Number(m[1]) : 10;
  return `${hours < 0 ? "-" : "+"}${String(Math.abs(hours)).padStart(2, "0")}:${m?.[2] ?? "00"}`;
}

const two = (n: string | number) => String(n).padStart(2, "0");
const iso = (y: number, mo: number, d: number, h: number, mi: number, s: number) =>
  `${y}-${two(mo)}-${two(d)}T${two(h)}:${two(mi)}:${two(s)}${sydneyOffset(y, mo, d, h)}`;

/** Phones and Facetune put the time in the name: 20261205_174632.jpg, Facetune_06-12-2026-22-54-43.heic. null if it isn't there. */
export function timeFromName(name: string): string | null {
  let m = /(?:^|\D)(20\d\d)(\d\d)(\d\d)[_-](\d\d)(\d\d)(\d\d)(?:\D|$)/.exec(name);
  if (m) return iso(+m[1], +m[2], +m[3], +m[4], +m[5], +m[6]);
  m = /(\d\d)-(\d\d)-(20\d\d)-(\d\d)-(\d\d)-(\d\d)/.exec(name);
  if (m) return iso(+m[3], +m[2], +m[1], +m[4], +m[5], +m[6]);
  return null;
}

/** A naive camera time ("2026:12:05 04:56:53", as sips prints it) read as Sydney time. */
export function timeFromExif(text: string): string | null {
  const m = /(\d{4})[:-](\d\d)[:-](\d\d)[ T](\d\d):(\d\d):(\d\d)/.exec(text);
  return m ? iso(+m[1], +m[2], +m[3], +m[4], +m[5], +m[6]) : null;
}

export interface Plan {
  items: Placed[];
  other: Placed[];
  skipped: string[];
}

const OTHER_FIRST = 900;
const pad3 = (n: number) => String(n).padStart(3, "0");

/** Splits the files into the timeline and the rest, in time order, and gives each its view/thumb name (items 000.., other 900..). */
export function planTimeline(files: Entry[], cfg: Pick<TimelineConfig, "from" | "to" | "skip">): Plan {
  const skip = new Set(cfg.skip);
  const skipped: string[] = [];
  const keep: Entry[] = [];
  for (const f of files) {
    if (skip.has(f.name) || !kindOf(f.name)) skipped.push(f.name);
    else keep.push(f);
  }
  keep.sort((a, b) => Date.parse(a.time) - Date.parse(b.time) || a.name.localeCompare(b.name));
  const from = Date.parse(cfg.from);
  const to = Date.parse(cfg.to);
  const place = (e: Entry, n: number): Placed => ({ ...e, view: `view/${pad3(n)}.${e.kind === "video" ? "mp4" : "jpg"}`, thumb: `thumbs/${pad3(n)}.jpg` });
  const items: Placed[] = [];
  const other: Placed[] = [];
  for (const e of keep) {
    const t = Date.parse(e.time);
    if (t >= from && t < to) items.push(place(e, items.length));
    else other.push(place(e, OTHER_FIRST + other.length));
  }
  return { items, other, skipped };
}

/** The text of data.js: the same shape the page has always read. */
export const itemsJs = (items: Placed[]): string =>
  `const ITEMS=${JSON.stringify(items.map((e) => ({ name: e.name, time: e.time, video: e.kind === "video", dur: e.kind === "video" ? e.dur : null, view: e.view, thumb: e.thumb })))};\n`;
export const otherJs = (other: Placed[]): string =>
  `const OTHER=${JSON.stringify(other.map((e) => ({ name: e.name, time: e.time, view: e.view, thumb: e.thumb })))};\n`;
