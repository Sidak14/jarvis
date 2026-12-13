import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import type Database from "better-sqlite3";
import type { Llm } from "../ai/llm";
import type { TelegramApi } from "../telegram/api";
import type { Outbox } from "../telegram/outbox";
import { parseInstruction, parseScan } from "./parse";
import { PrintRefused, sniff, type PrintOutcome, type PrintService } from "./service";
import { IppError } from "./ipp";
import { ScanError } from "./escl";
import { isEmailAddress, type MailMessage } from "../mail/smtp";

// Print and scan from Telegram. The bot hands over three things: a file the owner sent, a reply to that file, and a message about scanning.
// Only the owner ever gets here (bot.ts has already checked). What they type is read as data (parse.ts).

export interface PrintHooks {
  onFile(message: IncomingFile): Promise<void>;
  /** A reply to some message. Returns true if that message was a file waiting to be printed (and the reply was dealt with). */
  onReply(repliedTo: number, text: string): Promise<boolean>;
  onScan(text: string): Promise<void>;
}

export interface IncomingFile {
  message_id: number;
  caption?: string;
  document?: { file_id: string; file_name?: string; file_size?: number };
  photo?: { file_id: string; file_size?: number }[];
}

export interface PrintHookDeps {
  db: Database.Database;
  service: PrintService;
  llm: Llm | null;
  api: Pick<TelegramApi, "getFile" | "downloadFile" | "sendDocument">;
  notify: Outbox["notify"];
  ownerId: number;
  /** Where received files are kept. */
  dir: string;
  /** Sends an email as the owner; null when email isn't set up. */
  mail?: ((m: MailMessage) => Promise<void>) | null;
  now?: () => Date;
  log?: (m: string) => void;
}

const MAX_BYTES = 20 * 1024 * 1024; // Telegram's own limit for bots
const KEEP_DAYS = 14;

export function describeOutcome(o: PrintOutcome): string {
  const what = `${o.pages} page${o.pages === 1 ? "" : "s"}`;
  const copies = o.copies === 1 ? "1 copy" : `${o.copies} copies`;
  return `${what}, ${copies}, ${o.duplex ? "double" : "single"}-sided, ${o.color ? "colour" : "black and white"} (${o.colorWhy}), ${o.sheets} sheet${o.sheets === 1 ? "" : "s"} of paper.`;
}

export function problemText(err: unknown): string {
  if (err instanceof PrintRefused || err instanceof ScanError || err instanceof IppError) return err.message;
  return "something went wrong, and nothing was printed.";
}

export function createPrintHooks(deps: PrintHookDeps): PrintHooks {
  const { db, service, llm, api, notify, dir } = deps;
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? (() => {});

  function tidy(): void {
    const cutoff = new Date(now().getTime() - KEEP_DAYS * 86_400_000).toISOString();
    const old = db.prepare(`SELECT message_id, path FROM print_files WHERE received_at < ?`).all(cutoff) as { message_id: number; path: string }[];
    for (const f of old) {
      fs.rmSync(f.path, { force: true });
      db.prepare(`DELETE FROM print_files WHERE message_id = ?`).run(f.message_id);
    }
  }

  async function runPrint(row: { message_id: number; path: string; name: string }, text: string): Promise<void> {
    const ins = await parseInstruction(llm, text);
    if (ins.intent === "no") return void notify("OK, I won't print it.", { replyTo: row.message_id });
    if (ins.intent === "unclear") return void notify(`Reply to the file with “print it”. You can add choices: for example “2 copies, black and white, single-sided”. (Default: 1 copy, double-sided, colour only if it has pictures or colour.)`, { replyTo: row.message_id });
    notify(`Printing ${row.name}…`, { replyTo: row.message_id });
    try {
      const out = await service.print(row.path, row.name, { copies: ins.copies, color: ins.color, duplex: ins.duplex });
      db.prepare(`UPDATE print_files SET printed_at = ? WHERE message_id = ?`).run(now().toISOString(), row.message_id);
      notify(`Sent to the printer: ${describeOutcome(out)}`, { replyTo: row.message_id });
    } catch (err) {
      log(`print failed: ${(err as Error).message}`);
      notify(`Couldn't print it: ${problemText(err)}`, { replyTo: row.message_id });
    }
  }

  return {
    async onFile(message) {
      const doc = message.document;
      // A photo comes in several sizes: take the biggest.
      const pic = message.photo && message.photo.length ? message.photo.reduce((a, b) => ((b.file_size ?? 0) >= (a.file_size ?? 0) ? b : a)) : undefined;
      const fileId = doc?.file_id ?? pic?.file_id;
      if (!fileId) return;
      const name = (doc?.file_name ?? `photo-${message.message_id}.jpg`).replace(/[^\w .()+-]/g, "_").slice(0, 80);
      if ((doc?.file_size ?? pic?.file_size ?? 0) > MAX_BYTES) return void notify("That file is over 20 MB, which is the most Telegram lets me download.", { replyTo: message.message_id });
      let data: Buffer;
      try {
        const info = await api.getFile(fileId);
        data = await api.downloadFile(info.filePath);
      } catch (err) {
        log(`download failed: ${(err as Error).message}`);
        return void notify("I couldn't download that file from Telegram. Try sending it again.", { replyTo: message.message_id });
      }
      if (!sniff(data.subarray(0, 16))) return void notify("I can only print PDFs and pictures (JPEG, PNG, HEIC). That looks like something else. For a Word or other document, save it as a PDF first.", { replyTo: message.message_id });

      fs.mkdirSync(dir, { recursive: true });
      tidy();
      const file = path.join(dir, `${crypto.randomUUID()}${path.extname(name).toLowerCase().replace(/[^.\w]/g, "")}`);
      fs.writeFileSync(file, data);
      db.prepare(`INSERT OR REPLACE INTO print_files (message_id, path, name, received_at) VALUES (?, ?, ?, ?)`).run(message.message_id, file, name, now().toISOString());
      const row = { message_id: message.message_id, path: file, name };
      // A caption that says print prints it straight away.
      if (message.caption && /\bprint/i.test(message.caption)) return runPrint(row, message.caption);
      notify(`Got ${name}. Reply to it with “print it”, and add choices if you like (copies, black and white, single-sided).`, { replyTo: message.message_id });
    },

    async onReply(repliedTo, text) {
      const row = db.prepare(`SELECT message_id, path, name FROM print_files WHERE message_id = ?`).get(repliedTo) as { message_id: number; path: string; name: string } | undefined;
      if (!row) return false;
      if (!fs.existsSync(row.path)) {
        notify("I no longer have that file (I only keep files for two weeks). Send it again.", { replyTo: row.message_id });
        return true;
      }
      await runPrint(row, text);
      return true;
    },

    async onScan(text) {
      // "scan and email it to someone@example.com": the address is taken from the words by a plain pattern, then checked.
      const to = /[^\s<>(),;:"]+@[^\s<>(),;:"]+/.exec(text)?.[0].replace(/[.!?]+$/, "");
      if (to && !isEmailAddress(to)) return void notify(`"${to.slice(0, 60)}" doesn't look like an email address, so I haven't scanned anything.`);
      if (to && !deps.mail) return void notify("Email isn't set up yet (MAIL_USER and MAIL_APP_PASSWORD in Jarvis's .env), so I haven't scanned anything.");
      const ins = await parseScan(llm, text.replace(to ?? "", ""));
      notify("Scanning…");
      try {
        const out = await service.scan({ color: ins.color, duplex: ins.duplex });
        const how = `from the ${out.source === "Feeder" ? "document feeder" : "glass"}, ${ins.color ? "colour" : "black and white"}`;
        if (to && deps.mail) {
          await deps.mail({ to, subject: `Scan ${out.name.replace(/^scan-|\.pdf$/g, "")}`, text: `Scanned ${how} on the Brother printer. The PDF is attached.`, attachment: { filename: out.name, data: out.pdf, contentType: "application/pdf" } });
          return void notify(`Scanned (${how}) and emailed ${out.name} to ${to}.`);
        }
        await api.sendDocument(deps.ownerId, out.pdf, out.name, `Scanned ${how}.`);
      } catch (err) {
        log(`scan failed: ${(err as Error).message}`);
        notify(`Couldn't scan: ${problemText(err)}`);
      }
    },
  };
}
