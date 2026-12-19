import path from "node:path";
import { z } from "zod";
import { assistantTools } from "../agent";
import { Conversation, createEngine } from "../agent/engine";
import { createGateway } from "../agent/gateway";
import type { AgentTool } from "../agent/types";
import { AiCapError, LlmError } from "../ai/llm";
import { config } from "../config";
import { db } from "../db";
import { notify } from "../telegram";
import { createEleven } from "./eleven";
import { trainingLine } from "../hevy/store";
import { createJournal, createSessions } from "./journal";
import { createJournalApps } from "./routes";

// The journal wired to the real Jarvis: the data folder, the model (the same gateway and spend caps as everything else), the two web
// routes, and the nightly nudge (see jobs/journal.ts). Without AI_GATEWAY_API_KEY and JOURNAL_TOKEN it is off.

export const JOURNAL_DIR = path.join(path.dirname(config.DB_PATH), "journal");

const gateway = config.AI_GATEWAY_API_KEY ? createGateway({ apiKey: config.AI_GATEWAY_API_KEY, db, feature: "journal", maxTokens: 16000 }) : null;
const summariser = config.AI_GATEWAY_API_KEY ? createGateway({ apiKey: config.AI_GATEWAY_API_KEY, db, feature: "journal-notes", maxTokens: 2500 }) : null;

export const journal = createJournal({
  dir: JOURNAL_DIR,
  training: () => trainingLine(db, new Date()),
  futureSelf: config.JOURNAL_FUTURE_SELF,
  ask: summariser
    ? async (system, user) => {
        const turn = await summariser([{ role: "system", content: system }, { role: "user", content: user }], []);
        return turn.content ?? "";
      }
    : undefined,
});

/** Long answers go to Telegram instead of being read out. */
const sendNotes: AgentTool = {
  name: "send_notes",
  description: "Send a longer written note (research results, a list of options, a summary, links) to his Telegram so he can read it later. Use it when he says yes to 'want me to send the full thing?'. Write the note in full, in plain text.",
  schema: z.object({ title: z.string().min(1).max(80), text: z.string().min(1).max(3500) }),
  gate: "free",
  working: "Sending that to your phone.",
  run: async (a) => {
    const { title, text } = a as { title: string; text: string };
    notify(`📓 ${title}\n\n${text}`);
    return "Sent to Telegram. Tell him it is there.";
  },
};

const tools: AgentTool[] = [...assistantTools.filter((t) => ["web_search", "friend_note", "friend_lookup", "friend_remind", "friend_forget"].includes(t.name)), sendNotes];

const engine = gateway
  ? createEngine({
      gateway,
      tools,
      systemPrompt: (_channel, now) => journal.systemPrompt(now),
      phrase: () => undefined,
      confirmWith: () => "yes",
      log: (m) => console.log(`[journal] ${m}`),
    })
  : null;

const conversations = new Map<string, Conversation>();
const FORGET_MS = 6 * 3_600_000;
export const journalEngine = engine
  ? {
      async reply(callId: string, text: string, onProgress?: (text: string) => void, onText?: (delta: string) => void): Promise<string> {
        const now = Date.now();
        for (const [k, c] of conversations) if (now - c.touched > FORGET_MS) conversations.delete(k);
        let c = conversations.get(callId);
        if (!c) conversations.set(callId, (c = new Conversation()));
        try {
          return await engine.respond(c, text, "voice", onProgress, undefined, onText);
        } catch (err) {
          console.error(`[journal] failed: ${(err as Error).message}`);
          if (err instanceof AiCapError) return "I've hit my AI usage limit for now, so I can't think any more until it resets.";
          if (err instanceof LlmError) return "I couldn't reach my brain just then. Say that again?";
          return "Something went wrong on my side.";
        }
      },
    }
  : null;

export const sessions = createSessions();

export const journalApps = createJournalApps({
  journal,
  sessions,
  pageToken: config.JOURNAL_TOKEN,
  voiceSecret: config.VAPI_WEBHOOK_SECRET,
  eleven: config.ELEVENLABS_API_KEY ? createEleven({ apiKey: config.ELEVENLABS_API_KEY, voiceId: config.ELEVENLABS_VOICE_ID, model: config.ELEVENLABS_MODEL }) : null,
  engine: journalEngine,
  enabled: config.VOICE_ENABLED && Boolean(config.JOURNAL_TOKEN),
  log: (m) => console.log(`[journal] ${m}`),
});

/** The link in the nightly nudge. */
export const journalLink = (): string | null => (config.JOURNAL_TOKEN ? `https://${config.PUBLIC_HOST}/bypass/journal/${config.JOURNAL_TOKEN}` : null);
