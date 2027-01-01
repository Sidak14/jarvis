import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ask } from "./bridge";
import { cardPath, cardProblem, cardSaved, deleteCard, saveCard } from "./store";

// node dist/card/cli.js save | delete | status | install       (run it in a terminal on the Jarvis computer, yourself)

const EXTENSION_ID = "phgcmhphegpmmejabpcognjbbclpahhj";

/** One line from the terminal. `hide` shows a dot for each character. */
function question(label: string, hide: boolean): Promise<string> {
  const { stdin, stdout } = process;
  stdout.write(label);
  return new Promise((resolve) => {
    let text = "";
    stdin.setRawMode(true);
    stdin.resume();
    const on = (d: Buffer) => {
      for (const ch of d.toString("utf8")) {
        if (ch === "\u0003") {
          stdin.setRawMode(false);
          stdout.write("\nNothing was saved.\n");
          process.exit(1);
        }
        if (ch === "\r" || ch === "\n") {
          stdin.off("data", on);
          stdin.setRawMode(false);
          stdin.pause();
          stdout.write("\n");
          return resolve(text.trim());
        }
        if (ch === "\u007f" || ch === "\b") {
          if (text) stdout.write("\b \b");
          text = text.slice(0, -1);
        } else if (ch >= " ") {
          text += ch;
          stdout.write(hide ? "•" : ch);
        }
      }
    };
    stdin.on("data", on);
  });
}

async function save(): Promise<void> {
  if (!process.stdin.isTTY) throw new Error("run this yourself in a terminal: card details are only taken from the keyboard");
  const number = (await question("Card number: ", true)).replace(/[\s-]/g, "");
  const [month = "", year = ""] = (await question("Expiry (MM/YY): ", true)).split("/").map((s) => s.trim());
  const cvc = await question("Security code: ", true);
  const name = await question("Name on the card: ", false);
  const card = { number, month: month.padStart(2, "0"), year: year.length === 2 ? `20${year}` : year, cvc, name };
  const problem = cardProblem(card, new Date());
  if (problem) throw new Error(`${problem}. Nothing was saved.`);
  const had = cardSaved();
  saveCard(card);
  console.log(`${had ? "Replaced" : "Saved"}: the card ending ${number.slice(-4)}, in ${cardPath()}.`);
}

/** Puts the extension where Chrome can load it, and tells Chrome how to start the filling program. */
function install(from: string, chromeDir = path.join(os.homedir(), ".config", "google-chrome")): void {
  const to = path.join(os.homedir(), ".local", "share", "jarvis-card-filler");
  const ext = path.join(to, "extension");
  fs.mkdirSync(ext, { recursive: true });
  for (const f of ["manifest.json", "background.js"]) fs.copyFileSync(path.join(from, f), path.join(ext, f));
  const start = path.join(to, "start.sh");
  const db = process.env.DB_PATH ?? path.resolve(__dirname, "..", "..", "data", "jarvis.db");
  fs.writeFileSync(start, `#!/bin/sh\nJARVIS_DB="${db}" exec "${process.execPath}" "${path.join(__dirname, "host.js")}"\n`, { mode: 0o700 });
  const hosts = path.join(chromeDir, "NativeMessagingHosts");
  fs.mkdirSync(hosts, { recursive: true });
  fs.writeFileSync(path.join(hosts, "com.jarvis.card.json"), JSON.stringify({ name: "com.jarvis.card", description: "Jarvis card filler", path: start, type: "stdio", allowed_origins: [`chrome-extension://${EXTENSION_ID}/`] }, null, 2));
  console.log(`In Jarvis's Chrome, once: chrome://extensions, turn on Developer mode, Load unpacked, and choose\n  ${ext}`);
}

async function main(): Promise<void> {
  const [cmd, arg, arg2] = process.argv.slice(2);
  if (cmd === "save") return save();
  if (cmd === "delete") return deleteCard(), console.log("The card is deleted from this computer.");
  if (cmd === "install") return install(arg ?? path.resolve(__dirname, "..", "..", "extension", "card-filler"), arg2);
  if (cmd === "status") {
    console.log(`Card: ${cardSaved() ? "saved" : "not saved"}`);
    const r = await ask({ op: "ping" }, 5_000);
    return console.log(`Card filler in Chrome: ${r.ok ? "running" : r.error}`);
  }
  console.log("node dist/card/cli.js save | delete | status | install");
}

main().catch((e: Error) => (console.error(e.message), process.exit(1)));
