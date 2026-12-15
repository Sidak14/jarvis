import path from "node:path";
import { config } from "../config";
import { db } from "../db";
import { printService } from "../print";
import { mailer } from "../mail";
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
const tools = buildAgentTools({
  voice: toolDeps,
  ha: config.HA_TOKEN ? haClient(config.HA_URL, config.HA_TOKEN) : null,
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
void path;
