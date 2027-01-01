import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type Database from "better-sqlite3";
import { browseArgs } from "./browse";
import { AGENT_SYSTEM } from "./run";
import { hookSettings } from "../card/guard";

// Claude Code jobs that outlive the server. Each job is `claude -p` started in its own process group with its output going to a
// file (data/agent-jobs/<id>.jsonl), so restarting Jarvis does not kill it: on startup a job that is still running is watched
// again, one that finished while Jarvis was down is delivered, and one that died half way is resumed from its Claude session.
// A job can be followed live (every thing it says and does is an event), stopped, and continued later with --resume.

/** watch: one look for a watch (jobs/watch.ts), which takes the answer itself. */
export type JobMode = "live" | "callback" | "telegram" | "watch";
export type JobStatus = "running" | "done" | "failed" | "stopped";

export interface JobRow {
  id: number;
  /** What he asked for, in his words: used to label the result. */
  task: string;
  session_id: string | null;
  status: JobStatus;
  mode: JobMode;
  call_id: string | null;
  pid: number | null;
  out_path: string;
  result: string | null;
  started_at: string;
  finished_at: string | null;
  /** 1: a look-only browser job (browse.ts), and so is anything that continues it. 2: the same, and it may read his chats with sellers. */
  browse: number;
}

export type JobEvent = { kind: "session"; id: string } | { kind: "text"; text: string } | { kind: "tool"; name: string; input: Record<string, unknown> } | { kind: "done"; ok: boolean; text: string };

export function createAgentJobTables(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS agent_jobs (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      task        TEXT NOT NULL,
      session_id  TEXT,
      status      TEXT NOT NULL,
      mode        TEXT NOT NULL,
      call_id     TEXT,
      pid         INTEGER,
      out_path    TEXT NOT NULL,
      result      TEXT,
      started_at  TEXT NOT NULL,
      finished_at TEXT
    );
  `);
  const cols = db.prepare(`PRAGMA table_info(agent_jobs)`).all() as { name: string }[];
  if (!cols.some((c) => c.name === "browse")) db.exec(`ALTER TABLE agent_jobs ADD COLUMN browse INTEGER NOT NULL DEFAULT 0`);
}

/** One line of `claude -p --output-format stream-json --verbose`, as the events Jarvis cares about. Anything else is []. */
export function parseLine(line: string): JobEvent[] {
  let d: Record<string, unknown>;
  try {
    d = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return [];
  }
  if (d.type === "system" && d.subtype === "init" && typeof d.session_id === "string") return [{ kind: "session", id: d.session_id }];
  if (d.type === "assistant") {
    const content = (d.message as { content?: unknown } | undefined)?.content;
    if (!Array.isArray(content)) return [];
    const out: JobEvent[] = [];
    for (const c of content as Record<string, unknown>[]) {
      if (c.type === "text" && typeof c.text === "string" && c.text.trim()) out.push({ kind: "text", text: c.text.trim() });
      if (c.type === "tool_use" && typeof c.name === "string") out.push({ kind: "tool", name: c.name, input: (c.input as Record<string, unknown>) ?? {} });
    }
    return out;
  }
  if (d.type === "result") {
    const ok = d.subtype === "success" && d.is_error !== true;
    const text = typeof d.result === "string" && d.result.trim() ? d.result.trim() : ok ? "Done, nothing to report." : `It stopped with an error (${String(d.subtype ?? "unknown")}).`;
    const out: JobEvent[] = typeof d.session_id === "string" ? [{ kind: "session", id: d.session_id }] : [];
    return [...out, { kind: "done", ok, text }];
  }
  return [];
}

export interface Proc {
  pid: number;
}
/** Starts claude with these arguments, its output appended to outPath, in a process of its own that survives Jarvis. */
export type Launch = (args: string[], outPath: string) => Proc;
const alive = (pid: number | null) => {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const killGroup = (pid: number) => {
  try {
    process.kill(-pid, "SIGTERM"); // the whole group: claude and anything it started
  } catch {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      /* already gone */
    }
  }
};

export const realLaunch: Launch = (args, outPath) => {
  const bin = process.env.CLAUDE_BIN ?? path.join(os.homedir(), ".local", "bin", "claude");
  const fd = fs.openSync(outPath, "a", 0o600);
  try {
    const child = spawn(bin, args, { cwd: os.homedir(), detached: true, stdio: ["ignore", fd, fd] });
    child.on("error", (err) => fs.appendFileSync(outPath, `${JSON.stringify({ type: "result", subtype: "error_spawn", is_error: true, result: `Claude Code didn't start: ${err.message}` })}\n`));
    child.unref();
    if (!child.pid) throw new Error("Claude Code didn't start");
    return { pid: child.pid };
  } finally {
    fs.closeSync(fd);
  }
};

export const MAX_RUNNING = 2;
const LIMIT_MS = 45 * 60_000;
const RESUME_PROMPT =
  "The Jarvis server restarted while you were working and your process was cut off. Check what you had already done (do not repeat anything that was already sent, booked or changed), then finish the task and give the result.";

export interface StartOptions {
  /** What he asked, for the label. */
  task: string;
  /** What to send to Claude Code (default: the task). */
  prompt?: string;
  mode: JobMode;
  callId?: string | null;
  /** A Claude session to continue (--resume). */
  resume?: string | null;
  /** Look-only, in the browser, with no other access. A continued session keeps what it started with. */
  browse?: boolean;
  /** With browse: may also read his own chats with sellers. */
  chats?: boolean;
}

export class AgentJobs {
  /** Called once when a job ends by itself (not when it was stopped, and not when someone already took the answer with waitFor). */
  onFinish: (job: JobRow) => void = () => {};
  private readonly feeds = new Map<number, EventEmitter>();
  private readonly timers = new Map<number, NodeJS.Timeout>();
  private readonly claimed = new Set<number>();

  constructor(
    private readonly o: { db: Database.Database; dir: string; browser?: string; launch?: Launch; pollMs?: number; isAlive?: (pid: number | null) => boolean; kill?: (pid: number) => void; now?: () => Date; log?: (m: string) => void },
  ) {
    createAgentJobTables(o.db);
  }

  private now = () => (this.o.now ?? (() => new Date()))();
  private log = (m: string) => (this.o.log ?? (() => {}))(m);
  private alive = (pid: number | null) => (this.o.isAlive ?? alive)(pid);

  get(id: number): JobRow | undefined {
    return this.o.db.prepare(`SELECT * FROM agent_jobs WHERE id = ?`).get(id) as JobRow | undefined;
  }
  running(): JobRow[] {
    return this.o.db.prepare(`SELECT * FROM agent_jobs WHERE status = 'running' ORDER BY id`).all() as JobRow[];
  }
  get canBrowse(): boolean {
    return Boolean(this.o.browser);
  }
  /** The latest job that has a Claude session to continue. */
  latest(): JobRow | undefined {
    return this.o.db.prepare(`SELECT * FROM agent_jobs WHERE session_id IS NOT NULL AND mode != 'watch' ORDER BY id DESC LIMIT 1`).get() as JobRow | undefined;
  }
  setMode(id: number, mode: JobMode, callId?: string | null): void {
    this.o.db.prepare(`UPDATE agent_jobs SET mode = ?, call_id = COALESCE(?, call_id) WHERE id = ?`).run(mode, callId ?? null, id);
  }
  /** Every event of a running job (text, tool, session, done). */
  feed(id: number): EventEmitter {
    let f = this.feeds.get(id);
    if (!f) {
      f = new EventEmitter();
      this.feeds.set(id, f);
    }
    return f;
  }

  start(s: StartOptions): JobRow {
    if (this.running().length >= MAX_RUNNING) throw new Error("two computer jobs are already running; wait for one or stop one");
    // A session that read strangers' pages must never be carried on with full access.
    const browse = s.resume ? ((this.o.db.prepare(`SELECT max(browse) b FROM agent_jobs WHERE session_id = ?`).get(s.resume) as { b: number | null }).b ?? 0) : s.browse ? (s.chats ? 2 : 1) : 0;
    if (browse && !this.o.browser) throw new Error("the browser isn't set up on this server");
    fs.mkdirSync(this.o.dir, { recursive: true, mode: 0o700 });
    const info = this.o.db
      .prepare(`INSERT INTO agent_jobs (task, status, mode, call_id, out_path, started_at, session_id, browse) VALUES (?, 'running', ?, ?, '', ?, ?, ?)`)
      .run(s.task.slice(0, 3000), s.mode, s.callId ?? null, this.now().toISOString(), s.resume ?? null, browse);
    const id = Number(info.lastInsertRowid);
    const out = path.join(this.o.dir, `${id}.jsonl`);
    const prompt = (s.prompt ?? s.task).slice(0, 8000);
    const args = browse ? browseArgs(prompt, this.o.browser!, browse === 2) : ["-p", prompt, "--dangerously-skip-permissions", "--settings", hookSettings(), "--append-system-prompt", AGENT_SYSTEM, "--output-format", "stream-json", "--verbose"];
    if (s.resume) args.push("--resume", s.resume);
    let proc: Proc;
    try {
      proc = (this.o.launch ?? realLaunch)(args, out);
    } catch (err) {
      this.o.db.prepare(`UPDATE agent_jobs SET status = 'failed', result = ?, finished_at = ?, out_path = ? WHERE id = ?`).run((err as Error).message, this.now().toISOString(), out, id);
      throw err;
    }
    this.o.db.prepare(`UPDATE agent_jobs SET pid = ?, out_path = ? WHERE id = ?`).run(proc.pid, out, id);
    this.log(`job #${id} started (${s.mode}${s.resume ? ", continuing a session" : ""})`);
    this.watch(id, 0, true);
    return this.get(id)!;
  }

  /** The answer if the job ends within ms (and then nobody else is told), or null if it is still going. */
  waitFor(id: number, ms: number): Promise<JobRow | null> {
    const row = this.get(id);
    if (row && row.status !== "running") return Promise.resolve(row);
    return new Promise((resolve) => {
      const f = this.feed(id);
      const timer = setTimeout(() => {
        f.off("event", on);
        resolve(null);
      }, ms);
      const on = (e: JobEvent) => {
        if (e.kind !== "done") return;
        clearTimeout(timer);
        f.off("event", on);
        this.claimed.add(id);
        resolve(this.get(id) ?? null);
      };
      f.on("event", on);
    });
  }

  /** Stops a running job on purpose: it is not delivered. Its session can still be continued. */
  stop(id: number): void {
    const row = this.get(id);
    if (!row || row.status !== "running") return;
    this.o.db.prepare(`UPDATE agent_jobs SET status = 'stopped', finished_at = ? WHERE id = ?`).run(this.now().toISOString(), id);
    this.unwatch(id);
    if (row.pid) (this.o.kill ?? killGroup)(row.pid);
    this.log(`job #${id} stopped`);
  }

  /** After a restart: watch what is still running, deliver what finished meanwhile, resume what died half way. */
  recover(): void {
    for (const row of this.running()) {
      if (row.mode === "watch") {
        this.stop(row.id); // the watch looks again by itself
        continue;
      }
      if (row.mode === "live") this.setMode(row.id, "callback"); // the call it was speaking on is gone
      const events = this.readAll(row.out_path);
      const done = events.find((e) => e.kind === "done");
      const session = [...events].reverse().find((e) => e.kind === "session");
      if (session?.kind === "session") this.o.db.prepare(`UPDATE agent_jobs SET session_id = ? WHERE id = ?`).run(session.id, row.id);
      if (done?.kind === "done") {
        this.finish(row.id, done.ok, done.text);
        continue;
      }
      if (this.alive(row.pid)) {
        this.log(`job #${row.id} is still running after the restart: watching it again`);
        this.watch(row.id, fs.existsSync(row.out_path) ? fs.statSync(row.out_path).size : 0, false);
        continue;
      }
      const fresh = this.get(row.id)!;
      this.o.db.prepare(`UPDATE agent_jobs SET status = 'stopped', finished_at = ?, result = 'cut off by a restart' WHERE id = ?`).run(this.now().toISOString(), row.id);
      try {
        const again = this.start({ task: fresh.task, prompt: fresh.session_id ? RESUME_PROMPT : fresh.task, mode: fresh.mode, callId: fresh.call_id, resume: fresh.session_id, browse: fresh.browse > 0, chats: fresh.browse === 2 });
        this.log(`job #${row.id} was cut off by a restart: carrying on as #${again.id}`);
      } catch (err) {
        this.finish(row.id, false, `It was cut off by a restart and couldn't be started again: ${(err as Error).message}`, true);
      }
    }
  }

  private readAll(file: string): JobEvent[] {
    try {
      return fs.readFileSync(file, "utf8").split("\n").flatMap(parseLine);
    } catch {
      return [];
    }
  }

  private unwatch(id: number): void {
    clearInterval(this.timers.get(id));
    this.timers.delete(id);
  }

  private watch(id: number, from: number, emit: boolean): void {
    let offset = from;
    let partial = "";
    let lastText = "";
    const started = Date.parse(this.get(id)!.started_at);
    const tick = () => {
      const row = this.get(id);
      if (!row || row.status !== "running") return this.unwatch(id);
      let chunk = "";
      try {
        const size = fs.statSync(row.out_path).size;
        if (size > offset) {
          const fd = fs.openSync(row.out_path, "r");
          const buf = Buffer.alloc(size - offset);
          fs.readSync(fd, buf, 0, buf.length, offset);
          fs.closeSync(fd);
          offset = size;
          chunk = buf.toString("utf8");
        }
      } catch {
        /* not written yet */
      }
      const lines = (partial + chunk).split("\n");
      partial = lines.pop() ?? "";
      for (const line of lines) {
        if (line.trim() && !line.trim().startsWith("{")) lastText = line.trim().slice(0, 300); // stderr: kept for the error message
        for (const e of parseLine(line)) {
          if (e.kind === "session") this.o.db.prepare(`UPDATE agent_jobs SET session_id = ? WHERE id = ?`).run(e.id, id);
          if (e.kind === "done") return this.finish(id, e.ok, e.text);
          if (emit) this.feed(id).emit("event", e);
        }
      }
      if (this.now().getTime() - started > LIMIT_MS) {
        this.stop(id);
        return this.finish(id, false, "It took longer than 45 minutes, so I stopped it.", true);
      }
      if (!this.alive(row.pid) && !chunk) {
        const rest = partial.split("\n").flatMap(parseLine).find((e) => e.kind === "done");
        if (rest?.kind === "done") return this.finish(id, rest.ok, rest.text);
        this.finish(id, false, `It stopped without an answer${lastText ? `: ${lastText}` : "."}`);
      }
    };
    this.unwatch(id);
    this.timers.set(id, setInterval(tick, this.o.pollMs ?? 500));
    this.timers.get(id)!.unref?.();
  }

  private finish(id: number, ok: boolean, text: string, force = false): void {
    this.unwatch(id);
    const row = this.get(id);
    if (!row || (row.status !== "running" && !force)) return;
    this.o.db.prepare(`UPDATE agent_jobs SET status = ?, result = ?, finished_at = ? WHERE id = ?`).run(ok ? "done" : "failed", text.slice(0, 20_000), this.now().toISOString(), id);
    this.log(`job #${id} ${ok ? "finished" : "failed"}`);
    const done = this.get(id)!;
    this.feed(id).emit("event", { kind: "done", ok, text } satisfies JobEvent);
    this.feeds.delete(id);
    if (this.claimed.delete(id)) return;
    try {
      this.onFinish(done);
    } catch (err) {
      this.log(`delivering job #${id} failed: ${(err as Error).message}`);
    }
  }
}
