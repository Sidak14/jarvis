import { registerJob } from "../runner";
import { chatWindow } from "../agent";
import { config } from "../config";

// Keeps the last 24 hours of WhatsApp and Instagram messages fresh in memory (never on disk) for the assistant.
export function registerChats(): void {
  if (!config.BEEPER_ACCESS_TOKEN) return;
  registerJob("chat-window", "*/3 * * * *", async () => void (await chatWindow.refresh()), { quiet: true });
  void chatWindow.refresh().catch((err) => console.error(`[chats] first read failed: ${(err as Error).message}`)); // fill it at startup
}
