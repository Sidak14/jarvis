import fs from "node:fs";
import path from "node:path";
import type Database from "better-sqlite3";
import type { MailMessage } from "../mail/smtp";
import { buildBackup, sydneyDate } from "./build";
import { hasBackup, oldBackups, type Mailbox } from "./imap";

// The monthly backup, start to finish. The order is the safety: build and check the archive, save it to the backup folder, email it,
// see the new email in the mailbox, and only then move LAST month's backup emails to the Trash. If any step fails nothing is
// deleted (so there is always at least one good copy), and the job fails so the dashboard and Telegram say so.

const MAX_EMAIL_BYTES = 17 * 1024 * 1024; // Gmail's limit is 25 MB for the whole encoded message
const KEEP_IN_DRIVE = 12;
const NAME = /^jarvis-backup-\d{4}-\d{2}-\d{2}\.tar\.gz$/;

export interface BackupDeps {
  root: string;
  db: Database.Database;
  now: () => Date;
  log: (m: string) => void;
  /** null when email isn't set up. */
  mail: ((m: MailMessage) => Promise<void>) | null;
  owner: string | undefined;
  mailbox: Mailbox | null;
  /** The synced backup folder (iCloud Drive on a Mac). Its parent must already exist (so a signed-out or unmounted drive doesn't quietly become a plain local folder). */
  saveDir: string | null;
  notify?: (text: string) => void;
  sleep?: (ms: number) => Promise<void>;
}

export interface BackupOptions {
  email?: boolean;
  cleanup?: boolean;
}

export async function runBackup(deps: BackupDeps, opts: BackupOptions = {}): Promise<string> {
  const { log } = deps;
  const now = deps.now();
  const date = sydneyDate(now);
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const built = await buildBackup({ root: deps.root, db: deps.db, now });
  const mb = (built.bytes / 1048576).toFixed(1);
  const problems: string[] = [];
  try {
    for (const n of built.notes) log(n);
    log(`archive built and checked: ${mb} MB`);

    // 1. the backup folder
    let saved = false;
    if (deps.saveDir) {
      if (!fs.existsSync(path.dirname(deps.saveDir))) problems.push(`couldn't save to the backup folder: ${path.dirname(deps.saveDir)} isn't there (is the synced drive signed in or mounted?)`);
      else {
        try {
          fs.mkdirSync(deps.saveDir, { recursive: true });
          const dest = path.join(deps.saveDir, path.basename(built.file));
          fs.copyFileSync(built.file, dest);
          if (fs.statSync(dest).size !== built.bytes) throw new Error("the copy is the wrong size");
          saved = true;
          log(`saved to the backup folder: ${path.basename(dest)}`);
          const all = fs.readdirSync(deps.saveDir).filter((f) => NAME.test(f)).sort();
          for (const old of all.slice(0, Math.max(0, all.length - KEEP_IN_DRIVE))) {
            fs.rmSync(path.join(deps.saveDir, old));
            log(`removed ${old} from the backup folder (keeping the latest ${KEEP_IN_DRIVE})`);
          }
        } catch (err) {
          problems.push(`couldn't save to the backup folder: ${(err as Error).message}`);
        }
      }
    } else problems.push("no backup folder is set (BACKUP_DIR in .env)");

    // 2. the email
    let emailed = false;
    if (opts.email !== false) {
      if (!deps.mail || !deps.owner) problems.push("email isn't set up");
      else if (built.bytes > MAX_EMAIL_BYTES) problems.push(`the backup is ${mb} MB, too big to email (the limit is 17 MB)`);
      else {
        try {
          await deps.mail({
            to: deps.owner,
            subject: `Jarvis backup ${date}: everything`,
            text: `The monthly Jarvis backup: your secrets and settings, the database (without the plan tables), the photo timeline page and thumbnails, and the Home Assistant pairings. NOT encrypted: anyone who can open this email can use every key in it.\n\nOpen it with: tar xzf ${path.basename(built.file)}\nRESTORE.txt inside says where each file goes. A copy is also in the backup folder (${deps.saveDir ?? "not set"}). Next month's backup moves this email to the Trash.`,
            attachment: { filename: path.basename(built.file), data: fs.readFileSync(built.file), contentType: "application/gzip" },
          });
          emailed = true;
          log(`emailed to ${deps.owner}`);
        } catch (err) {
          problems.push(`couldn't send the email: ${(err as Error).message}`);
        }
      }
    }

    // 3. last month's emails to the Trash, only when everything above worked
    let trashed = 0;
    if (opts.cleanup !== false && opts.email !== false) {
      if (problems.length) log("nothing was deleted, because something went wrong");
      else if (!deps.mailbox || !deps.owner) log("old emails were not removed: the mailbox isn't set up");
      else {
        try {
          let seen = false;
          for (let i = 0; i < 6 && !seen; i++) {
            if (i) await sleep(10_000);
            seen = hasBackup(await deps.mailbox.find(), deps.owner, now);
          }
          if (!seen) problems.push("the new backup email never showed up in the mailbox, so the old ones were kept");
          else {
            const old = oldBackups(await deps.mailbox.find(), deps.owner, now);
            await deps.mailbox.trash(old.map((m) => m.uid));
            trashed = old.length;
            log(old.length ? `moved ${old.length} old backup email(s) to the Trash` : "no old backup emails to remove");
          }
        } catch (err) {
          problems.push(`couldn't clean up old emails: ${(err as Error).message}`);
        }
      }
    }

    const summary = `${emailed ? "emailed" : "not emailed"}, ${saved ? "saved to the backup folder" : "NOT saved to the backup folder"}${trashed ? `, ${trashed} old email(s) trashed` : ""} (${mb} MB)`;
    if (problems.length) {
      const why = `${problems.join("; ")}. (${summary})`;
      deps.notify?.(`⚠️ Backup ${date} had a problem: ${why}`);
      throw new Error(why);
    }
    deps.notify?.(`💾 Backup ${date}: ${summary}.`);
    return summary;
  } finally {
    fs.rmSync(built.dir, { recursive: true, force: true }); // it holds your secrets
  }
}
