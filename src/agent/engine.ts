import { z } from "zod";
import { clean } from "../voice/sanitize";
import type { ChatMessage, Gateway, ToolSpec } from "./gateway";
import { askedAgain, isShortAttempt, lookslikeAttempt, saidPassphrase } from "./passphrase";
import { ToolNote, type AgentTool, type Channel, type ToolContext } from "./types";

// The agent: one loop that is the same for Telegram and for phone calls. The model decides which tools to call; THIS code decides
// whether a tool may run. A tool that needs a yes or the passphrase is parked, the owner is asked, and the owner's next message
// is checked here, in code, before the model sees it. The model cannot confirm anything itself, and what the owner says as the
// passphrase is never shown to it.

export const MAX_STEPS = 8;
const HISTORY_MESSAGES = 60; // counted in messages, but whole turns are dropped, oldest first
const KEPT_TOOL_CHARS = 1500;
const PENDING_MS = 5 * 60_000;
const PHRASE_TRIES = 3;
const LONG_MISSES = 8;
const MAX_TOOL_TEXT = 6000;

export interface Pending {
  tool: AgentTool;
  args: unknown;
  summary: string;
  gate: "yes" | "passphrase";
  createdAt: number;
  /** The question has been put to him. Until then, nothing he says is an answer to it. */
  asked: boolean;
}

/** What is remembered between messages of one conversation (one Telegram chat, or one phone call). */
export class Conversation {
  history: ChatMessage[] = [];
  pending: Pending | null = null;
  failures = 0;
  /** Longer things said while the passphrase was awaited, which had no passphrase in them (so guesses can't be hidden in sentences for ever). */
  longMisses = 0;
  /** Set when a parked tool has run and the model must tell him about it: what to pass to the model instead of his words. */
  carryOn: string | null = null;
  locked = false;
  /** The passphrase was given on this phone call: nothing else on this call asks for it again. */
  verified = false;
  /** The last wrong-sounding attempt at the passphrase and when (speech-to-text can split the phrase across two messages). */
  lastAttempt: { text: string; at: number } | null = null;
  touched = 0;
  /** The phone call this conversation is (voice only). */
  callId?: string;
  /** The owner's own Telegram chat (not a phone call, not a background job). */
  owner = false;
}

export interface EngineDeps {
  gateway: Gateway;
  tools: AgentTool[];
  systemPrompt: (channel: Channel, now: Date, extra?: string) => string;
  /** The passphrase (VOICE_OPEN_PHRASE). Never given to the model. */
  phrase: () => string | undefined;
  /** What a "confirm" tool needs on this channel: a yes, or the passphrase. Opening the garage always needs the passphrase. */
  confirmWith: (channel: Channel) => "yes" | "passphrase";
  now?: () => Date;
  onLocked?: () => void;
  log?: (m: string) => void;
}

/** His own Telegram chat, or a call on which he gave the passphrase (caller ID alone can be faked). */
export const isTrusted = (c: Conversation, channel: Channel) => !c.locked && (channel === "voice" ? c.verified : c.owner);

const YES = /^(yes|yeah|yep|yup|sure|ok|okay|confirm|confirmed|do it|go ahead|go for it|please do|yes please|that's right|correct)\b[\s.!]*$/i;
const NO = /^(no|nope|nah|cancel|stop|never ?mind|forget it|don'?t|leave it|abort)\b/i;

const specOf = (t: AgentTool): ToolSpec => {
  const { $schema, ...parameters } = z.toJSONSchema(t.schema) as Record<string, unknown>;
  void $schema;
  return { name: t.name, description: t.description, parameters };
};

/**
 * The part that decides whether a tool may run, shared by every engine (this loop and the Claude Agent SDK one in sdk.ts).
 * The model only ever asks; this code parks, checks the owner's answer and runs.
 */
export function createGate(deps: Omit<EngineDeps, "gateway" | "tools" | "systemPrompt">) {
  const now = () => (deps.now ?? (() => new Date()))();
  const log = deps.log ?? (() => {});

  async function execute(tool: AgentTool, rawArgs: unknown, ctx: ToolContext): Promise<string> {
    const parsed = tool.schema.safeParse(rawArgs ?? {});
    if (!parsed.success) return "That request wasn't in the right form.";
    try {
      const out = await Promise.race([
        tool.run(parsed.data as never, ctx),
        new Promise<string>((_, reject) => setTimeout(() => reject(new Error("timeout")), 25_000).unref?.()),
      ]);
      return clean(out, MAX_TOOL_TEXT);
    } catch (err) {
      if (err instanceof ToolNote) return err.message;
      log(`tool ${tool.name} failed: ${(err as Error).message}`);
      return (err as Error).message === "timeout" ? "That took too long." : "That didn't work.";
    }
  }

  /** Keep a finished turn: what was said, AND the tool calls and what they returned, so a follow-up ("any other ones?") can use the full data. */
  const rememberTurn = (c: Conversation, turn: ChatMessage[]) => {
    for (const m of turn) c.history.push(m.role === "tool" && m.content.length > KEPT_TOOL_CHARS ? { ...m, content: `${m.content.slice(0, KEPT_TOOL_CHARS)}…` } : m);
    // Drop whole turns (from one user message to the next) so a tool result is never left without its call.
    while (c.history.length > HISTORY_MESSAGES) {
      const next = c.history.findIndex((m, i) => i > 0 && m.role === "user");
      if (next < 0) break;
      c.history.splice(0, next);
    }
  };
  const remember = (c: Conversation, user: string, assistant: string) => rememberTurn(c, [{ role: "user", content: user }, { role: "assistant", content: assistant }]);

  /** Runs the parked tool. Its result is what he hears, unless it was written for the model (then c.carryOn holds it). */
  async function finish(c: Conversation, p: Pending, ctx: ToolContext, how: string): Promise<string> {
    if (p.tool.working && !p.tool.forModel) ctx.say?.(p.tool.working);
    const result = await execute(p.tool, p.args, { ...ctx, approved: true });
    if (p.tool.forModel) c.carryOn = `(He ${how}. ${p.tool.name} has now run, do not call it again for this. What it returned, for you and not to be read out: ${result})`;
    else remember(c, `(${how})`, result);
    return result;
  }

  /** Deals with the owner's answer to a parked action, in code. Returns the reply, or null if the message is something else. */
  async function answerPending(c: Conversation, text: string, ctx: ToolContext): Promise<string | null> {
    const p = c.pending;
    if (!p) return null;
    if (now().getTime() - p.createdAt > PENDING_MS) {
      c.pending = null;
      return null;
    }
    const short = text.trim();
    if (NO.test(short) && short.split(/\s+/).length <= 4) {
      c.pending = null;
      remember(c, "(cancelled)", "OK, cancelled.");
      return "OK, cancelled.";
    }
    if (p.gate === "yes") {
      if (!YES.test(short)) {
        c.pending = null; // something else: carry on as a new request
        return null;
      }
      c.pending = null;
      return finish(c, p, ctx, "confirmed");
    }
    // passphrase
    if (c.locked) {
      c.pending = null;
      return "I can't do that on this call.";
    }
    const heard = saidPassphrase(short, deps.phrase());
    if (!p.asked && !heard) {
      c.pending = null; // he was still talking when the question was being prepared: carry on with what he says
      return null;
    }
    if (askedAgain(short)) return "What's the passphrase?";
    if (!heard && !isShortAttempt(short, deps.phrase()) && lookslikeAttempt(short, deps.phrase()) && ++c.longMisses < LONG_MISSES) {
      c.pending = null;
      return null;
    }
    if (!lookslikeAttempt(short, deps.phrase())) {
      log(`pending ${p.tool.name} dropped: the message was too long to be a passphrase attempt`);
      c.pending = null;
      return null;
    }
    // The recogniser sometimes splits one phrase into two messages ("Bro," then "just do it, please"): try them together too.
    const joined = c.lastAttempt && now().getTime() - c.lastAttempt.at < 20_000 ? `${c.lastAttempt.text} ${short}` : null;
    if (heard || (joined !== null && saidPassphrase(joined, deps.phrase()))) {
      log(`passphrase accepted${joined !== null && !saidPassphrase(short, deps.phrase()) ? " (from two messages)" : ""}; running ${p.tool.name}`);
      c.lastAttempt = null;
      c.failures = 0;
      c.pending = null;
      if (ctx.channel === "voice") c.verified = true; // once per call
      ctx.trusted = true;
      return finish(c, p, ctx, "gave the passphrase");
    }
    c.failures++;
    c.lastAttempt = { text: short, at: now().getTime() };
    log(`wrong passphrase attempt ${c.failures} of ${PHRASE_TRIES} (${short.split(/\s+/).length} words heard)`);
    if (c.failures >= PHRASE_TRIES) {
      c.locked = true;
      c.pending = null;
      deps.onLocked?.();
      remember(c, "(wrong passphrase)", "That's not right. I can't do that on this call.");
      return "That's not right. I can't do that on this call.";
    }
    remember(c, "(wrong passphrase)", "That's not right.");
    return `That's not right. ${PHRASE_TRIES - c.failures === 1 ? "One more try." : "Try again, or say cancel."}`;
  }

  /** One tool call from the model: run it now, or park it and tell the model what to ask. */
  async function runTool(c: Conversation, tool: AgentTool, args: unknown, ctx: ToolContext): Promise<string> {
    const checked = tool.gateFor ? tool.schema.safeParse(args ?? {}) : null;
    const needs = checked?.success ? tool.gateFor!(checked.data as never, ctx) : tool.gate;
    if (needs === "free" || (c.verified && ctx.channel === "voice" && !c.locked && !tool.everyTime)) return execute(tool, args, ctx);
    const gate = needs === "passphrase" || deps.confirmWith(ctx.channel) === "passphrase" ? "passphrase" : "yes";
    const parsed = tool.schema.safeParse(args);
    if (!parsed.success) return "That request wasn't in the right form.";
    if (c.pending && c.pending.tool !== tool) return "One thing at a time: ask the owner about the first action before this one.";
    const summary = tool.describe ? tool.describe(parsed.data as never) : tool.name;
    c.pending = { tool, args: parsed.data, summary, gate, createdAt: now().getTime(), asked: false };
    return gate === "passphrase"
      ? `NOT DONE YET. This needs the owner's passphrase. Say in one short sentence that you can do it (${summary}) and ask: what's the passphrase? You do not know the passphrase and must never guess, hint at it or discuss it. Their next message is checked by a separate program, not by you.`
      : `NOT DONE YET. This needs the owner's confirmation. Ask in one short sentence: ${summary}? They will answer yes or no. Do not say it is done.`;
  }

  return { now, answerPending, runTool, remember, rememberTurn };
}

export function createEngine(deps: EngineDeps) {
  const { now, answerPending, runTool, remember, rememberTurn } = createGate(deps);
  const byName = new Map(deps.tools.map((t) => [t.name, t]));
  const specs = deps.tools.map(specOf);

  /** One owner message in, the words to say or send out. `onWorking` is called once if tools are about to take a moment. */
  async function respond(c: Conversation, text: string, channel: Channel, onProgress?: (text: string) => void, extra?: string, onText?: (delta: string) => void): Promise<string> {
    const ctx: ToolContext = { now: now(), channel, callId: c.callId, trusted: isTrusted(c, channel), say: onProgress };
    c.touched = now().getTime();

    const direct = await answerPending(c, text, ctx);
    if (c.carryOn !== null) {
      text = c.carryOn;
      c.carryOn = null;
    } else if (direct !== null) return direct;

    const messages: ChatMessage[] = [{ role: "system", content: deps.systemPrompt(channel, ctx.now, extra) }, ...c.history, { role: "user", content: text }];
    const turnStart = messages.length - 1; // the owner's message
    const alreadySaid = new Set<string>();
    let retried = false;
    for (let step = 0; step < MAX_STEPS; step++) {
      const turn = await deps.gateway(messages, specs, onText);
      if (turn.toolCalls.length === 0) {
        // Now and then the model answers with nothing at all: ask it once more before giving up.
        if (!(turn.content ?? "").trim() && !retried) {
          retried = true;
          messages.push({ role: "system", content: "Your last answer was empty. Answer his message now, or call a tool." });
          continue;
        }
        const said = (turn.content ?? "").trim() || "Sorry, I didn't get that. Could you say it another way?";
        if (c.pending) c.pending.asked = true;
        rememberTurn(c, [...messages.slice(turnStart).filter((m) => m.role !== "system"), { role: "assistant", content: said }]);
        return said;
      }
      // Say what is being done, once per kind of step, before the tools run (a call is never silent while they work).
      const notes = [...new Set(turn.toolCalls.map((tc) => byName.get(tc.name)).filter((t): t is AgentTool => Boolean(t && t.gate === "free" && t.working)).map((t) => t.working!))];
      const fresh = notes.filter((n) => !alreadySaid.has(n));
      fresh.forEach((n) => alreadySaid.add(n));
      if (fresh.length) onProgress?.(fresh.join(" "));
      messages.push({ role: "assistant", content: turn.content, tool_calls: turn.toolCalls.map((t) => ({ id: t.id, type: "function", function: { name: t.name, arguments: t.raw } })) });
      for (const call of turn.toolCalls) {
        const tool = byName.get(call.name);
        const result = !tool ? "I don't have a tool for that." : call.args === null ? "That request wasn't in the right form." : await runTool(c, tool, call.args, ctx);
        messages.push({ role: "tool", tool_call_id: call.id, content: result });
      }
    }
    const said = "That's taking too many steps. Could you ask it a simpler way?";
    remember(c, text, said);
    return said;
  }

  return { respond, specs };
}
