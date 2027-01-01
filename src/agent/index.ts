import fs from "node:fs";
import os from "node:os";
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
import { createSdkEngine } from "./sdk";
import { sdkMcpServer, sdkQuery } from "./sdk-tools";
import { createMaps } from "./maps";
import { sharedAcQueue } from "../fridge/ac-shared";
import { createWebSearch } from "./web";
import { buildAgentTools } from "./tools";
import { filler } from "../card/bridge";
import { refuse } from "../card/guard";
import { maskCards } from "../card/mask";
import { cardSaved } from "../card/store";
import { cardTools } from "../card/tools";
import { settings } from "../settings";
import type { Channel } from "./types";
import { AgentJobs, type JobRow } from "../agentic/jobs";
import { LiveCalls } from "../voice/live";
import { spokenName } from "../voice/spoken";
import { addCallback, setStatus } from "../callback/store";

// The assistant, wired to the real Jarvis: one engine for Telegram and for phone calls (ASSISTANT_ENGINE picks which).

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
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...b, content: spokenName(b.content ?? "") }), signal: AbortSignal.timeout(5_000) });
    if (!res.ok) throw new Error(`Vapi answered ${res.status}`);
  },
  fetchControlUrl: vapiControlUrl,
  notify: (text) => notify(text),
  log: (m) => console.log(`[live] ${m}`),
});

/** A finished job goes to wherever he is waiting for it: the call he is on, a call-back, or Telegram. */
function deliverJob(job: JobRow): void {
  const text = job.result ?? "";
  if (job.mode === "watch") return; // the watch reads it itself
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

// Paying needs the browser, which only the SDK engine has.
if (config.ASSISTANT_ENGINE === "sdk" && config.BROWSER_DEVICE_ID) {
  tools.push(...cardTools({ db, filler, saved: cardSaved, limits: () => ({ day: settings.num("card.daily_limit"), month: settings.num("card.monthly_limit") }), notify: (text) => notify(text) }));
}

const rules = {
  tools,
  systemPrompt: buildSystemPrompt,
  phrase: () => config.VOICE_OPEN_PHRASE,
  // On a phone call (caller ID can be faked) every action needs the passphrase; on Telegram (only the owner's own account can write) a yes does.
  confirmWith: (channel: Channel) => (channel === "voice" ? ("passphrase" as const) : ("yes" as const)),
  onLocked: () => notify("🔒 Three wrong passphrases to the assistant. It is locked for that conversation."),
  log: (m: string) => console.log(`[assistant] ${m}`),
};

/** The installed `claude` (the one that is logged in and linked to Chrome), else the copy that comes with the SDK. */
function claudeBinary(): string | undefined {
  const bin = process.env.CLAUDE_BIN ?? path.join(os.homedir(), ".local", "bin", "claude");
  return fs.existsSync(bin) ? bin : undefined;
}
// An API key in the environment would be billed instead of the Claude login (and Chrome does not work with one), so it is left out.
const claudeEnv = () => {
  const env: Record<string, string | undefined> = { ...process.env, ENABLE_TOOL_SEARCH: "false" };
  delete env.ANTHROPIC_API_KEY;
  delete env.ANTHROPIC_AUTH_TOKEN;
  return env;
};

const sdk =
  config.ASSISTANT_ENGINE === "sdk"
    ? createSdkEngine({
        ...rules,
        query: sdkQuery,
        refuse,
        mcpServer: sdkMcpServer,
        model: config.ASSISTANT_MODEL,
        voiceModel: config.ASSISTANT_VOICE_MODEL,
        shell: config.ASSISTANT_SHELL,
        browser: config.BROWSER_DEVICE_ID,
        base: { cwd: os.homedir(), pathToClaudeCodeExecutable: claudeBinary(), env: claudeEnv() },
      })
    : null;
const engine = sdk ?? (config.AI_GATEWAY_API_KEY ? createEngine({ ...rules, gateway: createGateway({ apiKey: config.AI_GATEWAY_API_KEY, db, feature: "assistant" }) }) : null);

const conversations = new Map<string, Conversation>();
const FORGET_MS = 6 * 3_600_000;

function forget(key: string): void {
  const c = conversations.get(key);
  if (c) sdk?.close(c);
  conversations.delete(key);
}

function conversation(key: string, channel: Channel): Conversation {
  const now = Date.now();
  for (const [k, c] of conversations) if (now - c.touched > FORGET_MS) forget(k);
  let c = conversations.get(key);
  if (!c) {
    c = new Conversation();
    if (channel === "voice") c.callId = key;
    c.owner = key === "telegram";
    c.touched = now;
    conversations.set(key, c);
  }
  return c;
}

export interface Assistant {
  /** What to say back to `text`. `key` is the conversation: "telegram", or a phone call's id. `onText` gets the answer as it is written. */
  reply(key: string, channel: Channel, text: string, onProgress?: (text: string) => void, extra?: string, onText?: (delta: string) => void): Promise<string>;
  /** Something was said in this conversation without the model (the opening of a call-back): it should know. */
  heard(key: string, channel: Channel, him: string, jarvis: string): void;
  /** A call has connected: get ready before he speaks. */
  warm(key: string, channel: Channel): void;
  /** A call has ended. */
  end(key: string): void;
}

/** null if the assistant is off. */
export const assistant: Assistant | null = engine
  ? {
      async reply(key, channel, text, onProgress, extra, onText) {
        const c = conversation(key, channel);
        try {
          return await engine.respond(c, maskCards(text, channel === "voice"), channel, onProgress, extra, onText);
        } catch (err) {
          console.error(`[assistant] failed: ${(err as Error).message}`);
          if (err instanceof AiCapError) return "I've reached my AI usage limit for now, so I can't think any more until it resets.";
          if (err instanceof LlmError) return "I couldn't reach my brain just now. Try again in a moment.";
          return "Something went wrong on my side. Nothing was done.";
        } finally {
          if (key.startsWith("task-")) forget(key); // a background job is one message: don't keep its process
        }
      },
      heard: (key, channel, him, jarvis) => void conversation(key, channel).history.push({ role: "user", content: maskCards(him, channel === "voice") }, { role: "assistant", content: jarvis }),
      warm: (key, channel) => {
        try {
          sdk?.warm(conversation(key, channel), channel);
        } catch (err) {
          console.error(`[assistant] couldn't get ready: ${(err as Error).message}`);
        }
      },
      end: forget,
    }
  : null;

export const assistantTools = tools;
