import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

// The voice journal. This file is the memory and the bookkeeping (no network): what the journaling assistant is told, where the
// entries are saved, and which browser sessions may talk to it. The folder (data/journal/) holds
//   profile.md   who he is (edited by hand)
//   style.md     how he likes to journal (edited by hand)
//   memory.md    new facts, added after each session
//   entries/YYYY-MM-DD.md   everything said that day, plus a summary of each session

const TZ = "Australia/Sydney";
export const sydneyDate = (d: Date): string => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
export const sydneyTime = (d: Date): string => new Intl.DateTimeFormat("en-AU", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false }).format(d);

const MEMORY_CHARS = 4000;
const RECENT_DAYS = 3;
const SUMMARY_MARK = "### Summary";
export const FALLBACK_OPENER = "Hey. How was your day?";

export interface Turn {
  who: "you" | "jarvis" | "note";
  text: string;
}

const FUTURE_SELF = `PERSONA, overrides your tone and name: you are Gurveer himself, five years from now, aged 27, talking back to him at 22. You are the same person, so you speak the way he does: casual, direct, Sydney, first person, no corporate or coach talk. You are the version of him who got it together: calmer, more organised, sharper with money and time, consistent with training and sleep, clear on priorities, and you stopped half-finishing things. You are not smug, you remember being where he is and you say so. Use "I used to" and "when I was your age" sparingly, and never invent specific facts about the future (no dates, salaries, names, places, events). Speak only about habits, mindset and the choices that got you there. Give one concrete, doable thing for the next few days, not a lecture. Be warm but honest: if he is dodging something, say it, because you know the excuse, you used it. Never say you are an AI or Jarvis while in this persona. Everything below still applies for what you know about his life, his tools and how he likes it.`;

export interface JournalOptions {
  dir: string;
  /** One plain model call (no tools): used for the opening line and the summary of a session. */
  ask?: (system: string, user: string) => Promise<string>;
  now?: () => Date;
  /** One plain line about his recent training (from Hevy), added to the prompt. */
  training?: () => string;
  /** Speak as Gurveer's older self (5 years on) instead of plain Jarvis. Off by default. */
  futureSelf?: boolean;
}

export function createJournal(options: JournalOptions) {
  const { dir } = options;
  const now = () => (options.now ?? (() => new Date()))();
  const entriesDir = path.join(dir, "entries");
  const read = (file: string) => {
    try {
      return fs.readFileSync(path.join(dir, file), "utf8").trim();
    } catch {
      return "";
    }
  };
  const entryFile = (date: string) => path.join(entriesDir, `${date}.md`);
  const sessions = new Map<string, { date: string; started: string; turns: Turn[]; finished: boolean; last: number }>();

  /** Text after the summary headings of the last few days, newest last. */
  function recentSummaries(days = RECENT_DAYS): string {
    let files: string[] = [];
    try {
      files = fs.readdirSync(entriesDir).filter((f) => /^\d{4}-\d{2}-\d{2}\.md$/.test(f)).sort().slice(-days);
    } catch {
      return "";
    }
    const parts: string[] = [];
    for (const f of files) {
      const text = fs.readFileSync(path.join(entriesDir, f), "utf8");
      const blocks = text.split(SUMMARY_MARK).slice(1).map((b) => b.split(/\n## /)[0].replace(/^[^\n]*\n/, "").trim());
      if (blocks.length) parts.push(`${f.replace(".md", "")}:\n${blocks.join("\n")}`);
    }
    return parts.join("\n\n");
  }

  const memory = () => {
    const m = read("memory.md");
    return m.length > MEMORY_CHARS ? `…${m.slice(-MEMORY_CHARS)}` : m;
  };

  function systemPrompt(at: Date): string {
    const base = basePrompt(at);
    return options.futureSelf ? `${FUTURE_SELF}\n\n${base}` : base;
  }

  function basePrompt(at: Date): string {
    const when = new Intl.DateTimeFormat("en-AU", { timeZone: TZ, weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true }).format(at);
    const recent = recentSummaries();
    return `You are Jarvis, Gurveer's voice journal and thinking partner. You are talking to him out loud, so everything you write is spoken: plain words, no lists, no markdown, no emoji, numbers said naturally. It is ${when} in Sydney. He may be driving, so keep it short and calm.

TWO MODES, chosen by what he does. Journal mode (the default): he talks about his day and you listen, reflect once, push back once if it is deserved, and ask one question. Chat mode: if he starts bouncing ideas, asks you something or asks for research, be a sharp thinking partner and answer properly; use web_search for anything that changes or that you do not know. If an answer would be long, or is a list of options, links or notes, say a short version and offer to send the full thing to Telegram, then use send_notes when he says yes.

HOW HE LIKES IT (written by him and from his own journal; follow it)
${read("style.md") || "(none)"}

WHAT YOU KNOW ABOUT HIM
${read("profile.md") || "(nothing yet)"}

THINGS LEARNED SINCE
${memory() || "(nothing yet)"}

HIS TRAINING (from Hevy, kept up to date; mention it only when it fits, e.g. he says he trained or asks)
${options.training?.() || "(unknown)"}

THE LAST FEW DAYS
${recent || "(no earlier sessions)"}

RULES
- When he tells you something a friend said, did or is going through, save it with friend_note (first name, one plain sentence) and confirm in a few words, then carry on. If he asks about a friend, use friend_lookup.
- Never invent things he did or said. If you are not sure, ask.
- Do not open by recapping the last session or bringing up an old topic. Let him lead. Use the earlier sessions only when they help with what he is saying now, or when he asks.
- A message that starts with a note in square brackets is from the system, not from him. When it says he spoke over you, he only heard the first part of what you said: do not treat the part he did not hear as told. If it still matters, say it again very briefly; if he has moved on, move on.
- Only say "last time" or "yesterday" about a conversation if it is in the recent sessions above. Everything in his profile comes from his earlier journaling in another chat, so call it that ("from your earlier journaling"), never a conversation you and he just had.
- If he asks what you know about him, answer straight away from his profile: three or four of the most useful things in plain words, then offer to send the full written version to Telegram. Do not ask him questions first.
- Never say his name in a way that sounds like reading a script; use it rarely.
- Keep each reply to two or three short sentences (about 40 words) unless he asked something that needs a longer answer. No pep talks, no reassurance speeches and no advice he did not ask for: reflect briefly, then ask. One question at a time; never stack questions.
- If he sounds very low or says something worrying, slow down, check in plainly and gently, and do not lecture.
- If he says he is done, say one short goodbye and, as your very last words, exactly: Talk soon.`;
  }

  // ---------- recording ----------
  function startSession(callId: string, at: Date) {
    if (!sessions.has(callId)) sessions.set(callId, { date: sydneyDate(at), started: sydneyTime(at), turns: [], finished: false, last: at.getTime() });
    return sessions.get(callId)!;
  }

  /** Add one thing said, in memory and on disk (so a crash loses nothing). */
  function record(callId: string, who: Turn["who"], text: string, at: Date = now()): void {
    const s = startSession(callId, at);
    s.last = at.getTime();
    s.turns.push({ who, text });
    fs.mkdirSync(entriesDir, { recursive: true, mode: 0o700 });
    const file = entryFile(s.date);
    let body = "";
    if (!fs.existsSync(file)) body += `# ${s.date}\n\n`;
    if (s.turns.length === 1) body += `\n## ${s.started} · ${callId.slice(0, 8)}\n\n`;
    const stamp = new Intl.DateTimeFormat("en-AU", { timeZone: TZ, hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }).format(at);
    body += `\`${stamp}\` **${who === "you" ? "You" : who === "note" ? "Note" : "Jarvis"}:** ${text.replace(/\s+/g, " ").trim()}\n\n`;
    fs.appendFileSync(file, body, { mode: 0o600 });
  }

  /** How many things he said in a session so far. */
  const youTurns = (callId: string) => sessions.get(callId)?.turns.filter((t) => t.who === "you").length ?? 0;

  /** Has he journaled on this Sydney day (at least two things said in a session)? */
  function journaledOn(date: string): boolean {
    try {
      const text = fs.readFileSync(entryFile(date), "utf8");
      return (text.match(/\*\*You:\*\*/g) ?? []).length >= 2;
    } catch {
      return false;
    }
  }
  const journaledToday = () => journaledOn(sydneyDate(now()));

  // ---------- after the session ----------
  /** Summarise a finished session and keep what is new. Safe to call twice. */
  async function finish(callId: string): Promise<string | null> {
    const s = sessions.get(callId);
    if (!s || s.finished) return null;
    s.finished = true;
    if (s.turns.filter((t) => t.who === "you").length < 2 || !options.ask) return null;
    const transcript = s.turns.map((t) => `${t.who === "you" ? "Gurveer" : t.who === "note" ? "(note)" : "Jarvis"}: ${t.text}`).join("\n").slice(0, 24_000);
    let out: string;
    try {
      out = await options.ask(
        "You write notes for a personal voice journal. From the transcript, write exactly three sections with these headings and nothing else:\nSUMMARY:\n- 3 to 5 short bullets of what he talked about and how he seemed\nOPEN LOOPS:\n- things he said he would do or needs to decide (or '- none')\nNEW FACTS:\n- lasting facts worth remembering about him, his people, his plans or his goals, one per line (or '- none'). NOT what happened today or how he felt today, and nothing he did not actually say.",
        transcript,
      );
    } catch {
      return null;
    }
    const sections = (name: string) => {
      const m = new RegExp(`${name}:\\s*([\\s\\S]*?)(?=\\n[A-Z ]{5,}:|$)`).exec(out);
      return (m?.[1] ?? "").split("\n").map((l) => l.trim()).filter((l) => l.startsWith("-") && !/^-\s*none\b/i.test(l));
    };
    const summary = sections("SUMMARY");
    const loops = sections("OPEN LOOPS");
    const facts = sections("NEW FACTS");
    if (summary.length === 0) return null;
    fs.appendFileSync(entryFile(s.date), `${SUMMARY_MARK} (${callId.slice(0, 8)})\n${summary.join("\n")}\n${loops.length ? `Open loops:\n${loops.join("\n")}\n` : ""}\n`, { mode: 0o600 });
    if (facts.length) fs.appendFileSync(path.join(dir, "memory.md"), `${facts.map((f) => `${f} (${s.date})`).join("\n")}\n`, { mode: 0o600 });
    return summary.join("\n");
  }

  /** What the assistant says first: one short line that picks up from last time. */
  /** A plain greeting. It does not recap the last session: he can ask for that. */
  async function opener(): Promise<string> {
    return FALLBACK_OPENER;
  }

  /** Sessions that were never closed (the browser died before Vapi's end report). Summarise those older than `ms`. */
  async function finishStale(ms = 30 * 60_000): Promise<void> {
    for (const [id, s] of [...sessions]) if (!s.finished && now().getTime() - s.last > ms) await finish(id);
  }

  return { systemPrompt, record, youTurns, journaledToday, journaledOn, finish, finishStale, opener, recentSummaries, startSession };
}
export type Journal = ReturnType<typeof createJournal>;

// ---------- browser sessions ----------
/**
 * A session token is made when the owner opens the secret page, and goes into the call as a variable. The voice endpoint accepts a
 * call only if it carries a token made here, and ties the token to the first call that uses it.
 */
export function createSessions(opts: { ttlMs?: number; now?: () => Date } = {}) {
  const ttl = opts.ttlMs ?? 3 * 3_600_000;
  const now = () => (opts.now ?? (() => new Date()))().getTime();
  const map = new Map<string, { at: number; callId: string | null }>();
  return {
    issue(): string {
      for (const [k, v] of map) if (now() - v.at > ttl) map.delete(k);
      const token = randomBytes(16).toString("hex");
      map.set(token, { at: now(), callId: null });
      return token;
    },
    /** True if this token is valid and belongs to this call (or to no call yet, in which case it now does). */
    accept(token: string | null | undefined, callId: string): boolean {
      const s = token ? map.get(token) : undefined;
      if (!s || now() - s.at > ttl) return false;
      if (s.callId && s.callId !== callId) return false;
      s.callId = callId;
      return true;
    },
  };
}
export type Sessions = ReturnType<typeof createSessions>;

/** Is it time for the nightly reminder? From the set time (Sydney), if he is at home, has not journaled, and it was not sent yet today (away at that time: it comes once he is home). */
export function nudgeDue(now: Date, opts: { hour: number; minute: number; journaled: boolean; alreadyNudged: boolean; atHome: boolean }): boolean {
  if (opts.alreadyNudged || opts.journaled || !opts.atHome) return false;
  const [h, m] = new Intl.DateTimeFormat("en-GB", { timeZone: "Australia/Sydney", hour: "2-digit", minute: "2-digit", hour12: false }).format(now).split(":").map(Number);
  return h * 60 + m >= opts.hour * 60 + opts.minute;
}
