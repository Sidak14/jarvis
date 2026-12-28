import { agentJobs, assistant } from "../agent";
import { db } from "../db";
import { registerJob } from "../runner";
import { notify } from "../telegram";
import { tickWatches } from "../watch/run";
import { lookPrompt, type Watch } from "../watch/store";

const LOOK_MS = 6 * 60_000;

/** One look: his Marketplace chats through the look-only browser, anything else with the assistant's read-only tools. */
async function look(w: Watch): Promise<string | null> {
  if (w.source === "marketplace_chats") {
    let id: number;
    try {
      id = agentJobs.start({ task: w.what, prompt: lookPrompt(w), mode: "watch", browse: true, chats: true }).id;
    } catch {
      return null; // two computer jobs are running
    }
    const done = await agentJobs.waitFor(id, LOOK_MS);
    if (!done) agentJobs.stop(id);
    return done?.result ?? "";
  }
  if (!assistant) return "";
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<string>((resolve) => (timer = setTimeout(() => resolve(""), LOOK_MS)));
  return Promise.race([assistant.reply(`task-watch-${w.id}`, "telegram", lookPrompt(w)), late]).finally(() => clearTimeout(timer));
}

export function registerWatches(): void {
  registerJob("watches", "* * * * *", async ({ log }) => {
    const did = tickWatches({ db, look, notify });
    if (did.length) log(did.join("; "));
  }, { quiet: true });
}
