// Keeps Claude Code away from the card. Two uses:
//  - the assistant's own tools (agent/sdk.ts asks refuse() before each one)
//  - computer jobs: run by Claude Code before every tool, as a hook (hookSettings() below). Hooks run even with every permission given.
// It stops the plain ways in, not a determined program: a job with a full shell runs as the same user who owns the file.
import path from "node:path";

const SECRET = /jarvis-pay|fill\.sock|com\.jarvis\.card/i;
const CHROME = "mcp__claude-in-chrome__";
/** Browser tools that could read what is in a card box. Screenshots are fine: the boxes show dots. */
const READERS = ["javascript_tool", "read_page", "find", "form_input", "browser_batch", "read_network_requests", "read_console_messages", "gif_creator"];

let shownUntil = 0;
/** The card is in a page now (or no longer is). */
export const cardOnPage = (on: boolean, now = Date.now()): void => void (shownUntil = on ? now + 30 * 60_000 : 0);

/** Why this tool may not run, or null. */
export function refuse(name: string, input: unknown, now = Date.now()): string | null {
  if (SECRET.test(JSON.stringify(input ?? {}))) return "The saved card's files are off limits. To pay, use card_pay.";
  if (now < shownUntil && name.startsWith(CHROME)) {
    if (READERS.includes(name.slice(CHROME.length))) return "The card is filled in on the page, so only screenshots, clicks and get_page_text work until card_result is called.";
    const url = (input as { url?: unknown } | null)?.url;
    if (typeof url === "string" && /^\s*(javascript|data|file|view-source|chrome)/i.test(url)) return "That address can't be opened now.";
  }
  return null;
}

export const hookSettings = (): string => JSON.stringify({ hooks: { PreToolUse: [{ matcher: ".*", hooks: [{ type: "command", timeout: 10, command: `"${process.execPath}" "${path.join(__dirname, "guard.js")}"` }] }] } });

if (require.main === module) {
  let raw = "";
  process.stdin.on("data", (d) => (raw += d));
  process.stdin.on("end", () => {
    let why: string | null;
    try {
      const i = JSON.parse(raw) as { tool_name: string; tool_input?: unknown };
      why = refuse(i.tool_name, i.tool_input);
    } catch {
      why = "the card guard couldn't read that tool call";
    }
    if (why) process.stderr.write(why);
    process.exit(why ? 2 : 0); // 2 = refuse the tool
  });
}
