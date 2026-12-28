import type { AgentJobs, JobEvent, JobRow } from "../agentic/jobs";

// A Claude Code job followed live on a phone call. While it works, what it says (and, now and then, what it is doing: "Searching
// the web.") is spoken into the call through Vapi's live call control ("say"). While he is talking nothing is spoken: updates wait.
// When he finishes talking, the job is interrupted and his words go to the same Claude session, which carries on from there.
// "Call me back" lets it run on and rings him with the result; "stop" stops it; hanging up turns it into a call-back.

type Post = (url: string, body: unknown) => Promise<void>;

interface LiveCall {
  controlUrl?: string;
  jobId: number | null;
  /** The Claude session to send his next words to, once the job has finished. */
  session: string | null;
  task: string;
  userSpeaking: boolean;
  queue: string[];
  lastSaid: number;
  lastTool: { phrase: string; at: number } | null;
  /** The last thing said was "still...": say it another way next time. */
  toldStill?: boolean;
  flush?: NodeJS.Timeout;
  keepAlive?: NodeJS.Timeout;
  off?: () => void;
}

const CONTROL_URL = /^https:\/\/[a-z0-9.-]+\.vapi\.ai\/[\w\-./]+$/i;
export const validControlUrl = (u: unknown): u is string => typeof u === "string" && CONTROL_URL.test(u) && u.length < 500;

/** Words for a tool Claude Code is using, or null when it is not worth saying. */
export function toolPhrase(name: string, input: Record<string, unknown> = {}): string | null {
  const n = name.toLowerCase();
  if (n === "todowrite" || n === "toolsearch" || n.includes("task")) return null;
  if (n === "websearch") return typeof input.query === "string" ? `Searching the web for ${input.query.slice(0, 60)}.` : "Searching the web.";
  if (n === "webfetch") return "Reading a web page.";
  if (n === "bash") return "Running a command.";
  if (n === "read" || n === "grep" || n === "glob") return "Looking through files.";
  if (n === "edit" || n === "write" || n === "notebookedit") return "Editing a file.";
  if (n === "agent") return "Getting a helper on part of it.";
  if (n.includes("gmail")) return "Checking your email.";
  if (n.includes("calendar")) return "Checking your calendar.";
  if (n.includes("drive")) return "Looking in your Drive.";
  if (n.includes("notion")) return "Looking in Notion.";
  if (n.includes("hevy")) return "Looking at your workouts.";
  if (n.includes("browser") || n.includes("chrome")) return "Using the browser.";
  return "Working on it.";
}

/** Claude's text, made fit to read aloud: no markdown, no links, not too long. */
export function speakable(text: string, max = 450): string {
  const s = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "a link")
    .replace(/^\s*[-*•]\s+/gm, "")
    .replace(/^#+\s*/gm, "")
    .replace(/[*_~|>#]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("? "), cut.lastIndexOf("! "));
  return `${end > max / 2 ? cut.slice(0, end + 1) : `${cut}...`}`;
}

const CALL_BACK = /\b(call|ring|phone|get back to|come back to) me (back|later|when|once)|\bcall me back\b|\bring me back\b|\bcome back to me\b/i;
const STOP = /^(please |ok(ay)? |just |yeah,? )*(stop|cancel|kill|abort)( it| that| the job| everything)?( please| now)?[.!]*$/i;
const DETACH = /\b(that'?s all|that'?s it|back to jarvis|i'?m done with (it|that|the computer)|leave it running)\b/i;
const BYE = /\b(bye|goodbye|hang up|talk (to you )?later|see ya|cya)\b/i;

export class LiveCalls {
  private readonly calls = new Map<string, LiveCall>();
  private readonly urls = new Map<string, string>();

  constructor(
    private readonly o: {
      jobs: AgentJobs;
      post: Post;
      /** Looks up a call's control URL when no message has brought it yet. */
      fetchControlUrl?: (callId: string) => Promise<string | null>;
      /** Sends a long final answer to Telegram as well. */
      notify?: (text: string) => void;
      now?: () => number;
      log?: (m: string) => void;
      debounceMs?: number;
      keepAliveMs?: number;
    },
  ) {}

  private now = () => (this.o.now ?? Date.now)();
  private log = (m: string) => (this.o.log ?? (() => {}))(m);

  /** Every Vapi message that carries call.monitor.controlUrl passes it here. */
  noteControlUrl(callId: string, url: unknown): void {
    if (!validControlUrl(url)) return;
    this.urls.set(callId, url);
    const c = this.calls.get(callId);
    if (c) c.controlUrl = url;
  }

  attached(callId: string): boolean {
    return this.calls.has(callId);
  }

  /** Speaks this job's progress into the call. Returns false when the call cannot be controlled (then use a call-back). */
  async attach(callId: string, job: JobRow): Promise<boolean> {
    let url = this.urls.get(callId);
    if (!url && this.o.fetchControlUrl) {
      url = (await this.o.fetchControlUrl(callId).catch(() => null)) ?? undefined;
      if (url) this.noteControlUrl(callId, url);
    }
    if (!url) return false;
    const old = this.calls.get(callId);
    if (old) this.cleanup(old);
    const c: LiveCall = { controlUrl: url, jobId: job.id, session: job.session_id, task: job.task, userSpeaking: false, queue: [], lastSaid: this.now(), lastTool: null };
    this.calls.set(callId, c);
    this.follow(callId, c, job.id);
    c.keepAlive = setInterval(() => {
      // Long quiet stretches: a short word now and then, so he knows it is still going (and the call is not ended for silence).
      if (c.jobId !== null && !c.userSpeaking && this.now() - c.lastSaid > (this.o.keepAliveMs ?? 12_000)) this.queue(callId, c.lastTool && this.now() - c.lastTool.at < 60_000 && !c.toldStill ? `Still ${c.lastTool.phrase[0].toLowerCase()}${c.lastTool.phrase.slice(1)}` : "Still working on it.", false, true);
    }, 5_000);
    c.keepAlive.unref?.();
    return true;
  }

  private follow(callId: string, c: LiveCall, jobId: number): void {
    const feed = this.o.jobs.feed(jobId);
    const on = (e: JobEvent) => {
      if (c.jobId !== jobId) return;
      if (e.kind === "session") c.session = e.id;
      if (e.kind === "text") this.queue(callId, speakable(e.text));
      if (e.kind === "tool") {
        const phrase = toolPhrase(e.name, e.input);
        // Say what it is doing only now and then: not twice in a row, and not while words are flowing anyway.
        if (phrase && phrase !== c.lastTool?.phrase && this.now() - c.lastSaid > 8_000) {
          c.lastTool = { phrase, at: this.now() };
          this.queue(callId, phrase);
        }
      }
    };
    feed.on("event", on);
    c.off = () => feed.off("event", on);
  }

  /** The job finished while he was on the line: say the answer. He can keep talking to it. */
  finished(callId: string, job: JobRow): boolean {
    const c = this.calls.get(callId);
    if (!c || c.jobId !== job.id) return false;
    c.off?.();
    c.jobId = null;
    c.session = job.session_id ?? c.session;
    const text = job.result ?? "";
    const answer = job.status === "done" ? speakable(text, 700) : `That didn't work. ${speakable(text, 300)}`;
    c.queue = []; // the answer replaces whatever was still waiting
    this.queue(callId, `${answer} Anything else for it?`, true);
    if (text.length > 600) this.o.notify?.(`✅ ${job.task.slice(0, 80)}\n\n${text}`);
    return true;
  }

  /** speech-update from Vapi: while he talks nothing is spoken; when he stops, waiting updates follow unless he said something. */
  speech(callId: string, role: string, status: string): void {
    const c = this.calls.get(callId);
    if (!c || role !== "user") return;
    if (status === "started") {
      c.userSpeaking = true;
      clearTimeout(c.flush);
    } else if (status === "stopped") {
      c.userSpeaking = false;
      this.schedule(callId, 2_500);
    }
  }

  /**
   * His words while a job is followed. Returns what to say, or null when the normal assistant should answer (he is saying bye).
   * Anything else is for Claude Code: the running job is interrupted and his words are sent to the same session.
   */
  turn(callId: string, said: string): string | null {
    const c = this.calls.get(callId);
    if (!c) return null;
    c.userSpeaking = false;
    c.queue = []; // what it was about to say is out of date now
    clearTimeout(c.flush);
    const running = c.jobId !== null && this.o.jobs.get(c.jobId)?.status === "running";
    if (CALL_BACK.test(said)) {
      if (running) this.o.jobs.setMode(c.jobId!, "callback", callId);
      this.detach(callId);
      return running ? "No worries, I'll ring you back when it's done." : "Nothing's running right now, it's all done.";
    }
    if (STOP.test(said.trim())) {
      if (running) this.o.jobs.stop(c.jobId!);
      this.detach(callId);
      return running ? "Stopped it." : "Okay.";
    }
    if (DETACH.test(said) || BYE.test(said)) {
      if (running) this.o.jobs.setMode(c.jobId!, "callback", callId);
      this.detach(callId);
      if (BYE.test(said)) return null; // the assistant says goodbye and hangs up
      return running ? "Sure. It'll keep going and I'll ring you when it's done." : "Sure.";
    }
    // Interrupt and carry on with what he just said.
    const session = (c.jobId !== null ? this.o.jobs.get(c.jobId)?.session_id : null) ?? c.session;
    if (running) this.o.jobs.stop(c.jobId!);
    try {
      const prompt = session ? said : `${c.task}\n\nHe then added: ${said}`;
      const job = this.o.jobs.start({ task: c.task, prompt, mode: "live", callId, resume: session });
      c.off?.();
      c.jobId = job.id;
      c.lastSaid = this.now();
      c.lastTool = null;
      this.follow(callId, c, job.id);
      this.log(`call ${callId.slice(0, 8)}: his words went to the job (now #${job.id})`);
      return "Got it.";
    } catch (err) {
      this.detach(callId);
      return `I couldn't pass that on: ${(err as Error).message}.`;
    }
  }

  /** The call ended: a job still running carries on and rings him back with the result. */
  callEnded(callId: string): void {
    const c = this.calls.get(callId);
    this.urls.delete(callId);
    if (!c) return;
    if (c.jobId !== null && this.o.jobs.get(c.jobId)?.status === "running") this.o.jobs.setMode(c.jobId, "callback", callId);
    this.detach(callId);
  }

  private detach(callId: string): void {
    const c = this.calls.get(callId);
    if (!c) return;
    this.cleanup(c);
    this.calls.delete(callId);
  }

  private cleanup(c: LiveCall): void {
    c.off?.();
    clearTimeout(c.flush);
    clearInterval(c.keepAlive);
  }

  private queue(callId: string, text: string, now = false, still = false): void {
    const c = this.calls.get(callId);
    if (!c || !text) return;
    c.toldStill = still && !c.toldStill;
    c.queue.push(text);
    this.schedule(callId, now ? 0 : (this.o.debounceMs ?? 700));
  }

  private schedule(callId: string, ms: number): void {
    const c = this.calls.get(callId);
    if (!c) return;
    clearTimeout(c.flush);
    c.flush = setTimeout(() => void this.say(callId), ms);
    c.flush.unref?.();
  }

  private async say(callId: string): Promise<void> {
    const c = this.calls.get(callId);
    if (!c || c.userSpeaking || !c.queue.length || !c.controlUrl) return;
    const content = c.queue.join(" ").slice(0, 1200);
    c.queue = [];
    c.lastSaid = this.now();
    try {
      await this.o.post(c.controlUrl, { type: "say", content, interruptionsEnabled: true });
    } catch (err) {
      this.log(`call ${callId.slice(0, 8)}: couldn't speak an update (${(err as Error).message})`);
    }
  }
}
