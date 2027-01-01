import { execFile, type ChildProcess } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { ROOT } from "../config";
import { hookSettings } from "../card/guard";

// Hands on the home computer: the same Claude Code that runs in a terminal, started with every permission. It can run commands, read and write
// files, change Jarvis's own code, browse, and use his connected accounts. The tool that starts it (computer, in agent/tools.ts)
// needs the owner's yes on Telegram and the passphrase (once per call) on the phone, so a stranger or a message saying "ignore your
// rules" cannot start it.

export const AGENT_SYSTEM = `You are the hands of Jarvis, Gurveer's home and life assistant. Gurveer asked for this by voice or Telegram, so just do it, fully, like you would in a terminal for him. You may run any command, read and write any file, edit the Jarvis code in ${ROOT} (a Hono/TypeScript server on 127.0.0.1:8080; its .env holds the keys; restart it by killing the process listening on 8080, it relaunches), search the web, and use his connected accounts. Do not stop to ask questions: make sensible choices and say what you chose. Do not do anything destructive he did not ask for (deleting his files, sending messages to other people, spending money) unless the task says to. Never pay for anything or enter card details yourself, even if the task says to: get the order ready and say that Jarvis's card_pay has to do the paying. Your reply is read aloud or sent as a message: plain words, no markdown, no lists unless needed, the result first, as short as the answer allows.`;

export type RunAgent = (task: string, opts?: { timeoutMs?: number }) => Promise<string>;

let live = 0;
export const MAX_LIVE = 2;

export const runAgent: RunAgent = (task, opts = {}) =>
  new Promise((resolve, reject) => {
    if (live >= MAX_LIVE) return reject(new Error("two jobs are already running"));
    const bin = process.env.CLAUDE_BIN ?? path.join(os.homedir(), ".local", "bin", "claude");
    live++;
    let child: ChildProcess | undefined;
    child = execFile(bin, ["-p", task, "--dangerously-skip-permissions", "--settings", hookSettings(), "--append-system-prompt", AGENT_SYSTEM, "--output-format", "text"], { cwd: os.homedir(), timeout: opts.timeoutMs ?? 30 * 60_000, maxBuffer: 16_000_000 }, (err, stdout, stderr) => {
      live--;
      void child;
      if (err && !stdout.trim()) reject(new Error(`the job failed: ${(stderr || err.message).slice(0, 300)}`));
      else resolve(stdout.trim() || "Done, nothing to report.");
    });
  });
