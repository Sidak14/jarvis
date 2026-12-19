import fs from "node:fs";

// Says abbreviations in full on phone calls ("idk" -> "I don't know"), from data/abbreviations.json (built from how Gurveer texts).
// Voice only: the custom-LLM route runs what it sends to Vapi through this; Telegram never does.
// Whole words only, any case, never inside another word. Entries with "skip": true are left alone.
// A missing or broken file means: change nothing, warn once, never break a call.

export interface Expansions {
  /** lower-case abbreviation -> full spoken form */
  map: Map<string, string>;
  re: RegExp;
}

interface FileShape {
  entries?: Record<string, { full?: unknown; skip?: unknown }>;
}

const WORD = "[\\p{L}\\p{N}'’]";
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Parse the JSON text. null if it is not usable. */
export function parseExpansions(json: string): Expansions | null {
  let data: FileShape;
  try {
    data = JSON.parse(json) as FileShape;
  } catch {
    return null;
  }
  if (!data || typeof data !== "object" || !data.entries || typeof data.entries !== "object") return null;
  const map = new Map<string, string>();
  for (const [abbr, e] of Object.entries(data.entries)) {
    if (!e || typeof e !== "object" || e.skip === true || typeof e.full !== "string" || !e.full.trim()) continue;
    const key = abbr.trim().toLowerCase();
    if (!/^[\p{L}\p{N}]+$/u.test(key)) continue;
    map.set(key, e.full.trim());
  }
  if (map.size === 0) return null;
  // Longest first, so "ykwim" wins over "yk".
  const alts = [...map.keys()].sort((a, b) => b.length - a.length).map(escape).join("|");
  return { map, re: new RegExp(`(?<!${WORD})(${alts})(?!${WORD})`, "giu") };
}

/** Replace every abbreviation in a complete piece of text. */
export function expand(text: string, ex: Expansions | null): string {
  if (!ex || !text) return text;
  return text.replace(ex.re, (m: string) => {
    const full = ex.map.get(m.toLowerCase()) ?? m;
    // "Idk" or "IDK" at the start of a sentence: capitalise the first letter of the full form too.
    return /^\p{Lu}/u.test(m) ? full.charAt(0).toUpperCase() + full.slice(1) : full;
  });
}

/**
 * For streamed output: text may arrive split anywhere ("i" + "dk"). Holds back the last, possibly unfinished word and only lets
 * through text that ends at a word boundary, so nothing is missed or half-replaced. Call flush() at the end.
 */
export class StreamExpander {
  private pending = "";
  constructor(private readonly ex: Expansions | null) {}

  push(chunk: string): string {
    this.pending += chunk;
    const m = new RegExp(`${WORD}+$`, "u").exec(this.pending);
    const cut = m ? m.index : this.pending.length;
    const ready = this.pending.slice(0, cut);
    this.pending = this.pending.slice(cut);
    return expand(ready, this.ex);
  }

  flush(): string {
    const rest = expand(this.pending, this.ex);
    this.pending = "";
    return rest;
  }
}

/** Reads the file, again only when it changes. Warns once when it is missing or broken. */
export function createExpansionLoader(file: string, log: (m: string) => void = console.warn): () => Expansions | null {
  let mtime = -1;
  let cached: Expansions | null = null;
  let warned = false;
  const warn = (why: string) => {
    if (!warned) log(`[voice] abbreviations not used: ${why}`);
    warned = true;
  };
  return () => {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(file);
    } catch {
      cached = null;
      mtime = -1;
      warn(`${file} not found`);
      return null;
    }
    if (stat.mtimeMs === mtime) return cached;
    mtime = stat.mtimeMs;
    try {
      cached = parseExpansions(fs.readFileSync(file, "utf8"));
    } catch {
      cached = null;
    }
    if (!cached) warn(`${file} is not valid`);
    else warned = false;
    return cached;
  };
}
