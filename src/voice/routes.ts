import { spokenName } from "./spoken";
import { maskCards } from "../card/mask";
import { takeOpening } from "../callback/store";
import { createHash, timingSafeEqual } from "node:crypto";
import { settings } from "../settings";
import fs from "node:fs";
import path from "node:path";
import type Database from "better-sqlite3";
import { Hono } from "hono";
import { config, ROOT } from "../config";
import { db } from "../db";
import { notify } from "../telegram";
import { budget, budgetAlert, recordUsage } from "./budget";
import { acceptCall, finishCall, logToolCall, maskPhone, registerCall, samePhone, type CallRow } from "./calls";
import { StreamExpander, createExpansionLoader, type Expansions } from "./expand";
import { realRegistry } from "./wiring";
import { assistant, liveCalls } from "../agent";
import type { LiveCalls } from "./live";
import { HANG_UP_PHRASE } from "../agent/tools";
import { journal, journalEngine } from "../journal";
import { phoneJournal } from "../journal/phone";
import type { ToolRegistry } from "./registry";
import { CallSecurity } from "./session";
import { DISABLED_MESSAGE, LIMIT_MESSAGE, STRANGER_MESSAGE } from "./settings";
import { messageOf, parseCall, parseEndReport, parseToolCalls, toolResponse } from "./vapi";

// POST <prefix>/tools   every tool call from the assistant (one endpoint, dispatched by name)
// POST <prefix>/events  status updates, the end-of-call report, and "who is calling?" (assistant-request)
// Vapi sends "Authorization: Bearer <VAPI_WEBHOOK_SECRET>". Anything else gets 401 and no detail.

const sha = (s: string) => createHash("sha256").update(s).digest();

export interface VoiceDeps {
  db: Database.Database;
  registry: ToolRegistry;
  security: CallSecurity;
  enabled: boolean;
  /** Without a secret nothing is accepted. */
  secret: string | undefined;
  ownerPhone: string | undefined;
  /** US$ per month; at 100% the tools stop answering. */
  capUsd: number | (() => number);
  /** The saved Vapi assistant to connect an accepted caller to. */
  assistantId: () => string | null;
  notify: (text: string, options?: { dedupeKey?: string; cooldownMs?: number; canWait?: boolean }) => unknown;
  /** Called with the finished call (for the alert follow-up: Telegram if nobody answered). */
  onCallEnded?: (call: CallRow) => void;
  /** The assistant that answers on a call (see /llm/chat/completions below). null = off. */
  assistant?: {
    reply(key: string, channel: "voice", text: string, onProgress?: (text: string) => void, extra?: string, onText?: (delta: string) => void): Promise<string>;
    warm?: (key: string) => void;
    end?: (key: string) => void;
    /** Something was said on this call without the model. */
    heard?: (key: string, channel: "voice", him: string, jarvis: string) => void;
  } | null;
  /** The words that open a call-back, once per call; null on any other call. */
  opening?: (callId: string) => string | null;
  now?: () => Date;
  log?: (m: string) => void;
  /** Abbreviations to say in full on calls (data/abbreviations.json), or null to leave the text as it is. */
  expansions?: () => Expansions | null;
  /** A Claude Code job followed live on the call (voice/live.ts): his words go to it, and its updates are spoken. */
  live?: Pick<LiveCalls, "noteControlUrl" | "attached" | "turn" | "speech" | "callEnded"> | null;
}

/** call.monitor.controlUrl, where a Vapi message carries it. */
const controlUrlOf = (call: unknown): unknown => (call as { monitor?: { controlUrl?: unknown } } | null)?.monitor?.controlUrl;

const isAuthorized = (header: string | undefined, secret: string | undefined): boolean => {
  const supplied = /^Bearer (.+)$/.exec(header ?? "")?.[1];
  if (!secret || !supplied) return false;
  return timingSafeEqual(sha(supplied), sha(secret)); // hashing first makes the lengths equal
};


/** One spoken answer in OpenAI chat-completions form: a stream of server-sent events (what Vapi asks for), or plain JSON. */

const chunkOf = (delta: object, finish: string | null) =>
  `data: ${JSON.stringify({ id: "chatcmpl-jarvis", created: Math.floor(Date.now() / 1000), model: "jarvis", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
export const sse = (text: string) => chunkOf({ role: "assistant", content: text }, null);
export const sseEnd = () => chunkOf({}, "stop") + "data: [DONE]\n\n";
export function reply(c: import("hono").Context, text: string, stream: boolean): Response {
  if (!stream) return c.json({ id: "chatcmpl-jarvis", created: Math.floor(Date.now() / 1000), model: "jarvis", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }] });
  return new Response(sse(text) + sseEnd(), { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" } });
}

export function createVoiceApp(deps: VoiceDeps): Hono {
  const app = new Hono();
  const now = () => (deps.now ?? (() => new Date()))();
  const log = deps.log ?? (() => {});
  const cap = () => (typeof deps.capUsd === "function" ? deps.capUsd() : deps.capUsd);

  app.use("*", async (c, next) => {
    if (!isAuthorized(c.req.header("authorization"), deps.secret)) return c.body(null, 401);
    await next();
  });

  app.post("/tools", async (c) => {
    const body = await c.req.json().catch(() => null);
    const message = messageOf(body);
    if (!message || message.type !== "tool-calls") return c.json({ error: "not a tool call" }, 400);
    const requests = parseToolCalls(message);
    const answer = (error: string) => c.json(toolResponse(requests.map((r) => ({ id: r.id, name: r.name, error }))));
    if (!deps.enabled) return answer(DISABLED_MESSAGE);
    const call = parseCall(message.call);
    if (call) deps.live?.noteControlUrl(call.id, controlUrlOf(message.call));
    if (!acceptCall(deps.db, call, deps.ownerPhone, now())) {
      log("tool call refused: unknown call");
      return answer("I can't do that on this call.");
    }
    if (budget(deps.db, now(), cap()).level === "capped") return answer(LIMIT_MESSAGE);
    const items = [];
    for (const r of requests) {
      const started = performance.now();
      const outcome = await deps.registry.run(r.name, r.args, { callId: call!.id, now: now(), security: deps.security });
      logToolCall(deps.db, call!.id, r.name, outcome.ok ? "ok" : "error", performance.now() - started, r.args, now());
      items.push(outcome.ok ? { id: r.id, name: r.name, result: JSON.stringify({ say: outcome.result.speech, data: outcome.result.data ?? null }) } : { id: r.id, name: r.name, error: outcome.error });
    }
    return c.json(toolResponse(items));
  });

  // Vapi's "custom LLM": it listens and speaks, and for every thing the caller says it asks THIS endpoint (OpenAI chat-completions
  // format) what to say back. Jarvis's assistant (a stronger model with all the tools) answers; Vapi only does speech.
  app.post("/llm/chat/completions", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { messages?: { role?: string; content?: unknown }[]; stream?: boolean; call?: unknown } | null;
    if (!body || !Array.isArray(body.messages)) return c.json({ error: "bad request" }, 400);
    const call = parseCall(body.call);
    const done = (text: string) => reply(c, text, body.stream !== false);
    if (!deps.enabled) return done(DISABLED_MESSAGE);
    if (!acceptCall(deps.db, call, deps.ownerPhone, now()) || !call) {
      log(`assistant request refused: unknown call (body keys: ${Object.keys(body).join(",")})`);
      return done("I can't do that on this call.");
    }
    if (budget(deps.db, now(), cap()).level === "capped") return done(LIMIT_MESSAGE);
    if (!deps.assistant) return done("My assistant isn't set up yet.");
    const last = [...body.messages].reverse().find((m) => m.role === "user");
    const heard = typeof last?.content === "string" ? last.content : Array.isArray(last?.content) ? (last.content as { text?: string }[]).map((p) => p.text ?? "").join(" ") : "";
    const said = maskCards(heard, true); // a card number said by accident goes no further
    if (!said.trim()) return done("Sorry, I didn't catch that.");
    deps.live?.noteControlUrl(call.id, controlUrlOf(body.call));
    // A computer job he is following live: what he says goes to it (or stops it, or turns it into a call-back).
    if (deps.live?.attached(call.id)) {
      const handled = deps.live.turn(call.id, said.trim().slice(0, 2000));
      if (handled !== null) {
        logToolCall(deps.db, call.id, "live", "ok", 0, undefined, now());
        return done(handled);
      }
    }
    // The assistant's own prompt is built in Jarvis. The one thing taken from Vapi's is the paragraph about an outbound alert call.
    const system = body.messages.find((m) => m.role === "system");
    const extra = typeof system?.content === "string" ? system.content.trim().slice(0, 1500) : "";
    const started = performance.now();
    const assistant = deps.assistant;
    const id = call.id;
    // A call-back he has just picked up: what to say was written before it rang, so it is said at once.
    const opening = deps.opening?.(id);
    if (opening) {
      assistant.heard?.(id, "voice", said.trim().slice(0, 1000), opening);
      logToolCall(deps.db, id, "assistant", "ok", 0, undefined, now());
      return done(spokenName(opening));
    }
    const run = (progress?: (text: string) => void, onText?: (delta: string) => void) => assistant.reply(id, "voice", said.trim().slice(0, 1000), progress, extra || undefined, onText);
    const expander = new StreamExpander(deps.expansions?.() ?? null);
    if (body.stream === false) {
      const text = spokenName(expander.push(await run()) + expander.flush());
      logToolCall(deps.db, id, "assistant", "ok", performance.now() - started, undefined, now());
      return reply(c, text, false);
    }
    // Streaming: every note about what it is doing ("Looking at your route first.") is spoken the moment it arrives, so the line is never silent while it works.
    const enc = new TextEncoder();
    // Vapi hangs up on an answer when he talks over it. Nothing more can be sent then, but the assistant must carry on unharmed.
    let gone = false;
    return new Response(
      new ReadableStream({
        cancel() {
          gone = true;
        },
        async start(controller) {
          const raw = (text: string) => {
            if (text && !gone) controller.enqueue(enc.encode(sse(text)));
          };
          // Every piece goes through the expander, which holds back a word that may be cut off and lets it out with the next piece.
          const send = (text: string) => raw(spokenName(expander.push(text)));
          // With the SDK engine the answer arrives piece by piece; otherwise (and for answers made by code) all at once.
          let streamed = "";
          try {
            const answer = await run(
              (note) => send(`${streamed && !streamed.endsWith(" ") ? " " : ""}${note} `),
              (delta) => {
                streamed += delta;
                send(delta);
              },
            );
            if (!streamed.includes(answer.trim())) send(`${streamed ? " " : ""}${answer}`);
          } catch {
            send("Something went wrong on my side.");
          }
          raw(spokenName(expander.flush()));
          logToolCall(deps.db, id, "assistant", "ok", performance.now() - started, undefined, now());
          if (gone) return;
          controller.enqueue(enc.encode(sseEnd()));
          controller.close();
        },
      }),
      { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" } },
    );
  });

  app.post("/events", async (c) => {
    const body = await c.req.json().catch(() => null);
    const message = messageOf(body);
    if (!message) return c.json({ error: "not a Vapi message" }, 400);
    const call = parseCall(message.call);
    if (message.type !== "speech-update") log(`event ${message.type}`);
    if (call) deps.live?.noteControlUrl(call.id, controlUrlOf(message.call));
    if (message.type === "speech-update" && call) {
      deps.live?.speech(call.id, String(message.role ?? ""), String(message.status ?? ""));
      return c.json({});
    }

    if (message.type === "assistant-request") {
      if (!deps.enabled) return c.json({ error: DISABLED_MESSAGE });
      if (call && call.direction !== "outbound" && samePhone(call.number, deps.ownerPhone)) {
        const assistantId = deps.assistantId();
        if (!assistantId) return c.json({ error: "Jarvis isn't set up for calls yet." });
        registerCall(deps.db, { id: call.id, direction: "inbound", number: call.number }, now());
        deps.assistant?.warm?.(call.id);
        return c.json({ assistantId });
      }
      deps.notify(`📞 Someone phoned the Jarvis number and was turned away (${maskPhone(call?.number)}).`, { dedupeKey: `voice-stranger-${maskPhone(call?.number)}`, cooldownMs: 60 * 60_000 });
      return c.json({ error: STRANGER_MESSAGE });
    }

    if (message.type === "end-of-call-report" && call) {
      deps.live?.callEnded(call.id);
      deps.assistant?.end?.(call.id);
      const row = finishCall(deps.db, call.id, parseEndReport(message), now());
      if (row) {
        if (row.cost_usd !== null) recordUsage(deps.db, row.cost_usd, now());
        // No message about the call itself: its summary is on the Calls page.
        const warning = budgetAlert(deps.db, now(), cap());
        if (warning) deps.notify(warning);
        deps.onCallEnded?.(row);
      }
    }
    return c.json({});
  });

  return app;
}

/** The assistant id that `npm run voice:push` saved. */
export function savedAssistantId(): string | null {
  try {
    const ids = JSON.parse(fs.readFileSync(path.join(ROOT, "voice", ".vapi-ids.json"), "utf8")) as { assistantId?: string };
    return ids.assistantId ?? null;
  } catch {
    return null;
  }
}

export const security = new CallSecurity({
  now: () => new Date(),
  phrase: () => config.VOICE_OPEN_PHRASE,
  onLocked: () => notify("🔒 Three failed attempts to open the garage on a Jarvis phone call. Opening is locked for that call."),
});

let onCallEnded: ((call: CallRow) => void) | undefined;
/** Set by the alerts module (so routes and alerts do not import each other). */
export const setCallEndedHandler = (fn: (call: CallRow) => void) => {
  onCallEnded = fn;
};

const loadExpansions = createExpansionLoader(path.join(path.dirname(config.DB_PATH), "abbreviations.json"), (m) => console.warn(m));

function voiceAssistant(): VoiceDeps["assistant"] {
  const a = assistant;
  if (!a) return null;
  return {
    warm: (key) => a.warm(key, "voice"),
    end: (key) => a.end(key),
    heard: (key, channel, him, jarvis) => a.heard(key, channel, him, jarvis),
    reply: async (key, _channel, text, onProgress, extra, onText) => {
      // A call switched into journal mode ("let's journal"): the journal's engine answers, and the turns are written to the journal.
      if (phoneJournal.has(key) && journalEngine) {
        journal.record(key, "you", text);
        const said = await journalEngine.reply(key, text, onProgress);
        journal.record(key, "jarvis", said);
        // The journal ends with "Talk soon."; on this assistant the phrase that hangs up is different.
        return said.replace(/Talk soon\.?\s*$/i, HANG_UP_PHRASE);
      }
      return a.reply(key, "voice", text, onProgress, extra, onText);
    },
  };
}

export const voiceRoutes = createVoiceApp({
  db,
  registry: realRegistry,
  security,
  enabled: config.VOICE_ENABLED,
  secret: config.VAPI_WEBHOOK_SECRET,
  ownerPhone: config.OWNER_PHONE,
  capUsd: () => settings.num("voice.monthly_cap_usd"),
  assistantId: savedAssistantId,
  notify,
  assistant: voiceAssistant(),
  opening: (callId) => takeOpening(db, callId),
  expansions: () => (settings.bool("voice.say_abbreviations_in_full") ? loadExpansions() : null),
  live: liveCalls,
  onCallEnded: (call) => onCallEnded?.(call),
  log: (m) => console.log(`[voice] ${m}`),
});
