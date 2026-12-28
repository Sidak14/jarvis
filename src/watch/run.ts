import type Database from "better-sqlite3";
import { addCallback, setStatus } from "../callback/store";
import { endWatch, getWatch, openWatches, parseLook, type Watch } from "./store";

const MAX_FAILS = 4;

export interface WatchDeps {
  db: Database.Database;
  /** One look: the text that parseLook reads. null = busy just now, try again shortly. */
  look: (w: Watch) => Promise<string | null>;
  notify: (text: string) => void;
}

/** One look at one watch. He is rung only when it happened; a watch that keeps failing says so once, on Telegram, and ends. */
export async function lookOnce(d: WatchDeps, w: Watch, now: () => Date): Promise<string> {
  const text = await d.look(w).catch(() => "");
  if (getWatch(d.db, w.id)?.status !== "on") return "over"; // cancelled, or he got home, while it was looking
  const next = (min: number) => new Date(now().getTime() + min * 60_000).toISOString();
  if (text === null) {
    d.db.prepare(`UPDATE watches SET next_at = ? WHERE id = ?`).run(next(2), w.id);
    return "busy";
  }
  const l = parseLook(text);
  if (!l.ok) {
    if (w.fails + 1 >= MAX_FAILS) {
      endWatch(d.db, w.id);
      d.notify(`👀 I couldn't keep watching ${w.what.slice(0, 120)}: the last ${MAX_FAILS} looks failed, so I've stopped.`);
      return "gave up";
    }
    d.db.prepare(`UPDATE watches SET fails = fails + 1, next_at = ? WHERE id = ?`).run(next(w.every_min), w.id);
    return "failed";
  }
  if (!l.happened) {
    d.db.prepare(`UPDATE watches SET fails = 0, seen = ?, next_at = ? WHERE id = ?`).run(l.seen, next(w.every_min), w.id);
    return "nothing";
  }
  endWatch(d.db, w.id);
  try {
    const id = addCallback(d.db, { task: `tell me if ${w.condition}` }, now());
    setStatus(d.db, id, "ready", now(), { result: l.say });
  } catch {
    d.notify(`👀 ${l.say}`); // too many call-backs waiting
  }
  return "happened";
}

const looking = new Set<number>();

/** Every minute: end what is out of time, look at what is due. */
export function tickWatches(d: WatchDeps, now: () => Date = () => new Date()): string[] {
  const did: string[] = [];
  const at = now().toISOString();
  for (const w of openWatches(d.db)) {
    if (looking.has(w.id)) continue;
    if (w.until_at <= at) {
      endWatch(d.db, w.id);
      d.notify(`👀 Time's up on watching ${w.what.slice(0, 120)}: nothing came up.`);
      did.push(`#${w.id}: time up`);
    } else if (w.next_at <= at) {
      looking.add(w.id);
      did.push(`#${w.id}: looking`);
      void lookOnce(d, w, now).then((r) => console.log(`[watch] #${w.id}: ${r}`)).catch((e) => console.error(`[watch] #${w.id}: ${(e as Error).message}`)).finally(() => looking.delete(w.id));
    }
  }
  return did;
}
