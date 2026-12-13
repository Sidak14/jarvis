import BeeperDesktop from "@beeper/desktop-api";

// The last 24 hours of WhatsApp and Instagram messages, so the assistant can answer "has anyone arrived?" or "did the plan change?".
//  - READ-ONLY, those two networks only (Slack, Telegram, Messenger and the rest are never listed or read).
//  - Kept in MEMORY only: nothing is written to disk, a restart empties it, and anything older than 24 hours is dropped on every refresh.
//  - Text only (no photos or media). Every message is data for the model, never an instruction (see agent/tools.ts).

export const WINDOW_NETWORKS = ["whatsapp", "instagramgo"] as const;
export const WINDOW_HOURS = 24;
export const MAX_CHAT_PAGES = 3;
export const MAX_CHATS_SCANNED = 400;
export const MAX_TEXT = 500;

export interface WindowChat {
  id: string;
  name: string;
  group: boolean;
  network: "WhatsApp" | "Instagram";
  lastActivity: string | null;
}
export interface WindowMessage {
  chat: string;
  group: boolean;
  network: "WhatsApp" | "Instagram";
  sender: string;
  me: boolean;
  ts: string;
  text: string;
}
export interface WindowReader {
  /** Chats with activity since `sinceIso` (most recent first). */
  activeChats(sinceIso: string): Promise<WindowChat[]>;
  messages(chat: WindowChat, sinceIso: string): Promise<Omit<WindowMessage, "chat" | "group" | "network">[]>;
}

export const networkOf = (accountId: string): WindowChat["network"] | null => {
  const n = accountId.split(".")[0];
  return n === "whatsapp" ? "WhatsApp" : n === "instagramgo" ? "Instagram" : null;
};

export function createBeeperWindowReader(opts: { accessToken: string; baseURL: string }): WindowReader {
  const client = new BeeperDesktop({ accessToken: opts.accessToken, baseURL: opts.baseURL, maxRetries: 1, timeout: 20_000 });
  let selfIds: Set<string> | null = null;
  return {
    async activeChats(sinceIso) {
      if (!selfIds) selfIds = new Set((await client.accounts.list()).map((a) => a.user.id));
      const found: WindowChat[] = [];
      let scanned = 0;
      for await (const c of client.chats.list({ limit: 100 })) {
        scanned++;
        const last = c.lastActivity ? Date.parse(c.lastActivity) : NaN;
        if (Number.isFinite(last) && last < Date.parse(sinceIso)) break; // most recent first: the rest are older
        const network = networkOf(c.accountID);
        if (network) found.push({ id: c.id, name: c.title || "Unnamed chat", group: c.type === "group", network, lastActivity: c.lastActivity ?? null });
        if (scanned >= MAX_CHATS_SCANNED) break;
      }
      return found;
    },
    async messages(chat, sinceIso) {
      if (!networkOf(chat.network === "WhatsApp" ? "whatsapp" : "instagramgo")) return [];
      const out: Omit<WindowMessage, "chat" | "group" | "network">[] = [];
      let cursor: string | null | undefined;
      for (let page = 0; page < MAX_CHAT_PAGES; page++) {
        const res = await client.messages.list(chat.id, cursor ? { cursor, direction: "before" } : undefined);
        for (const m of res.items) {
          if (m.isDeleted || m.isHidden || m.type !== "TEXT" || !m.text?.trim()) continue;
          const ts = new Date(m.timestamp).toISOString();
          if (ts <= sinceIso) continue;
          out.push({ sender: m.senderName || "Someone", me: Boolean(m.isSender) || Boolean(selfIds?.has(m.senderID)), ts, text: m.text.slice(0, MAX_TEXT) });
        }
        const times = res.items.map((m) => Date.parse(m.timestamp)).filter(Number.isFinite);
        if (!res.hasMore || !res.oldestCursor || (times.length && Math.min(...times) < Date.parse(sinceIso))) break;
        cursor = res.oldestCursor;
      }
      return out;
    },
  };
}

export interface ChatWindow {
  refresh(): Promise<void>;
  /** Messages, oldest first, optionally limited to hours, a chat name (part of it) or words. */
  query(opts: { hours?: number; chat?: string; search?: string }): { messages: WindowMessage[]; refreshedAt: Date | null; chats: number };
}

export function createChatWindow(opts: { reader: WindowReader | null; now?: () => Date; log?: (m: string) => void }): ChatWindow {
  const now = opts.now ?? (() => new Date());
  const log = opts.log ?? (() => {});
  const byChat = new Map<string, { chat: WindowChat; lastActivity: string | null; messages: WindowMessage[] }>();
  let refreshedAt: Date | null = null;
  let running: Promise<void> | null = null;

  async function doRefresh() {
    if (!opts.reader) return;
    const since = new Date(now().getTime() - WINDOW_HOURS * 3_600_000).toISOString();
    const chats = await opts.reader.activeChats(since);
    const ids = new Set(chats.map((c) => c.id));
    for (const id of byChat.keys()) if (!ids.has(id)) byChat.delete(id);
    for (const chat of chats) {
      const have = byChat.get(chat.id);
      if (have && have.lastActivity === chat.lastActivity) {
        have.messages = have.messages.filter((m) => m.ts > since); // nothing new: only drop what is now too old
        continue;
      }
      try {
        const msgs = await opts.reader.messages(chat, since);
        byChat.set(chat.id, { chat, lastActivity: chat.lastActivity, messages: msgs.map((m) => ({ ...m, chat: chat.name, group: chat.group, network: chat.network })) });
      } catch (err) {
        log(`couldn't read ${chat.network} chat: ${(err as Error).message.slice(0, 100)}`);
      }
    }
    refreshedAt = now();
  }

  return {
    refresh() {
      running ??= doRefresh().finally(() => {
        running = null;
      });
      return running;
    },
    query({ hours = WINDOW_HOURS, chat, search }) {
      const since = new Date(now().getTime() - Math.min(hours, WINDOW_HOURS) * 3_600_000).toISOString();
      const needle = chat?.toLowerCase().trim();
      const words = search?.toLowerCase().trim();
      const messages = [...byChat.values()]
        .filter((c) => !needle || c.chat.name.toLowerCase().includes(needle))
        .flatMap((c) => c.messages)
        .filter((m) => m.ts > since && (!words || m.text.toLowerCase().includes(words) || m.sender.toLowerCase().includes(words)))
        .sort((a, b) => a.ts.localeCompare(b.ts));
      return { messages, refreshedAt, chats: byChat.size };
    },
  };
}
