import path from "node:path";
import { config, ROOT } from "../config";
import { findMyFrom } from "../location/findmy";
import { db } from "../db";
import { printService } from "../print";
import { mailer } from "../mail";
import { vacuumClient } from "../fridge/vacuum";
import { haClient } from "../fridge/ha";
import { telegramApi, notify } from "../telegram";
import { toolDeps } from "../voice/wiring";
import { createBeeperWindowReader, createChatWindow } from "../chats/window";
import { AiCapError, LlmError } from "../ai/llm";
import { buildSystemPrompt, profileEmail, profileLine } from "./context";
import { Conversation, createEngine } from "./engine";
import { createGateway } from "./gateway";
import { createMaps } from "./maps";
import { sharedAcQueue } from "../fridge/ac-shared";
import { createWebSearch } from "./web";
import { buildAgentTools } from "./tools";
import type { Channel } from "./types";
import { AgentJobs, type JobRow } from "../agentic/jobs";
import { LiveCalls } from "../voice/live";
import { addCallback, setStatus } from "../callback/store";

// The assistant, wired to the real Jarvis: one engine for Telegram and for phone calls. Without AI_GATEWAY_API_KEY it is off.

/** The last 24 hours of WhatsApp and Instagram, in memory (null when Beeper isn't set up). */
export const chatWindow = createChatWindow({
  reader: config.BEEPER_ACCESS_TOKEN ? createBeeperWindowReader({ accessToken: config.BEEPER_ACCESS_TOKEN, baseURL: config.BEEPER_BASE_URL }) : null,
  log: (m) => console.log(`[chats] ${m}`),
});

const owner = config.TELEGRAM_OWNER_ID;
function sendFile(): ((data: Buffer, name: string, caption: string) => Promise<void>) | null {
  const api = telegramApi;
  if (!api || owner === undefined) return null;
  return async (data, name, caption) => void (await api.sendDocument(owner, data, name, caption));
}
// Claude Code jobs (the computer tool): they survive restarts, and on a call they can be followed live.
export const agentJobs = new AgentJobs({ db, dir: path.join(path.dirname(config.DB_PATH), "agent-jobs"), browser: config.BROWSER_DEVICE_ID, log: (m) => console.log(`[computer] ${m}`) });

const vapiControlUrl = async (callId: string): Promise<string | null> => {
  if (!config.VAPI_API_KEY) return null;
  const res = await fetch(`https://api.vapi.ai/call/${encodeURIComponent(callId)}`, { headers: { Authorization: `Bearer ${config.VAPI_API_KEY}` }, signal: AbortSignal.timeout(5_000) });
  if (!res.ok) return null;
  const call = (await res.json()) as { status?: string; monitor?: { controlUrl?: string } };
  return call.status === "ended" ? null : (call.monitor?.controlUrl ?? null);
};

export const liveCalls = new LiveCalls({
  jobs: agentJobs,
  post: async (url, body) => {
    const b = body as { content?: string };
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...b, content: (b.content ?? "").replace(/\bGurveer\b/g, "Gur-veer") }), signal: AbortSignal.timeout(5_000) });
    if (!res.ok) throw new Error(`Vapi answered ${res.status}`);
  },
  fetchControlUrl: vapiControlUrl,
  notify: (text) => notify(text),
  log: (m) => console.log(`[live] ${m}`),
});

/** A finished job goes to wherever he is waiting for it: the call he is on, a call-back, or Telegram. */
function deliverJob(job: JobRow): void {
  const text = job.result ?? "";
  if (job.mode === "live" && job.call_id && liveCalls.finished(job.call_id, job)) return;
  if ((job.mode === "live" || job.mode === "callback") && job.status === "done") {
    try {
      const id = addCallback(db, { task: job.task }, new Date());
      setStatus(db, id, "ready", new Date(), { result: `${text}\n\n(He can say "continue" to keep working on this with the computer.)` });
      return;
    } catch {
      /* too many call-backs waiting: send it instead */
    }
  }
  notify(`${job.status === "done" ? "✅" : "⚠️"} ${job.task.slice(0, 80)}\n\n${text}${job.status === "done" ? "\n\n(Say \"continue\" to keep working on it.)" : ""}`);
}
agentJobs.onFinish = deliverJob;

const tools = buildAgentTools({
  voice: toolDeps,
  ha: config.HA_TOKEN ? haClient(config.HA_URL, config.HA_TOKEN) : null,
  vacuums: config.HA_TOKEN ? vacuumClient(config.HA_URL, config.HA_TOKEN) : null,
  print: printService,
  sendFile: sendFile(),
  mail: mailer,
  chats: config.BEEPER_ACCESS_TOKEN ? chatWindow : null,
  acQueue: sharedAcQueue,
  maps: config.GOOGLE_MAPS_API_KEY ? createMaps({ apiKey: config.GOOGLE_MAPS_API_KEY }) : null,
  webSearch: config.AI_GATEWAY_API_KEY ? createWebSearch({ apiKey: config.AI_GATEWAY_API_KEY, db }) : null,
  ownEmail: profileEmail,
  profileLine,
  db,
  notify: (text) => notify(text),
  findMy: findMyFrom(config.ICLOUD_DIR, path.join(ROOT, "tools", "icloud", "position.py"), { log: (m) => console.log(m), notify: (text) => notify(text) }),
  jobs: agentJobs,
  live: liveCalls,
});

const engine = config.AI_GATEWAY_API_KEY
  ? createEngine({
      gateway: createGateway({ apiKey: config.AI_GATEWAY_API_KEY, db, feature: "assistant" }),
      tools,
      systemPrompt: buildSystemPrompt,
      phrase: () => config.VOICE_OPEN_PHRASE,
      // On a phone call (caller ID can be faked) every action needs the passphrase; on Telegram (only the owner's own account can write) a yes does.
      confirmWith: (channel) => (channel === "voice" ? "passphrase" : "yes"),
      onLocked: () => notify("🔒 Three wrong passphrases to the assistant. It is locked for that conversation."),
      log: (m) => console.log(`[assistant] ${m}`),
    })
  : null;

const conversations = new Map<string, Conversation>();
const FORGET_MS = 6 * 3_600_000;

/** What the assistant says back to `text`. `key` is the conversation: "telegram", or a phone call's id. null if the assistant is off. */
export const assistant: { reply(key: string, channel: Channel, text: string, onProgress?: (text: string) => void, extra?: string): Promise<string> } | null = engine
  ? {
      async reply(key, channel, text, onProgress, extra) {
        const now = Date.now();
        for (const [k, c] of conversations) if (now - c.touched > FORGET_MS) conversations.delete(k);
        let c = conversations.get(key);
        if (!c) {
          c = new Conversation();
          if (channel === "voice") c.callId = key;
          conversations.set(key, c);
        }
        try {
          return await engine.respond(c, text, channel, onProgress, extra);
        } catch (err) {
          console.error(`[assistant] failed: ${(err as Error).message}`);
          if (err instanceof AiCapError) return "I've reached my AI usage limit for now, so I can't think any more until it resets.";
          if (err instanceof LlmError) return "I couldn't reach my brain just now. Try again in a moment.";
          return "Something went wrong on my side. Nothing was done.";
        }
      },
    }
  : null;

export const assistantTools = tools;
