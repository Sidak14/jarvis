import os from "node:os";
import path from "node:path";
import { runBackup } from "../backup/job";
import { createMailbox } from "../backup/imap";
import { config, ROOT } from "../config";
import { db } from "../db";
import { mailer } from "../mail";
import { registerJob } from "../runner";
import { notify } from "../telegram";

/** Where the backup copy goes when BACKUP_DIR is not set: iCloud Drive on a Mac. Elsewhere there is no default (set BACKUP_DIR). */
const defaultSaveDir = () =>
  process.platform === "darwin" ? path.join(os.homedir(), "Library", "Mobile Documents", "com~apple~CloudDocs", "Jarvis Backups") : null;

/** The 1st of every month at 3 am Sydney time: build the backup, save it to the backup folder, email it, and trash last month's email. */
export function registerBackup(): void {
  registerJob(
    "backup",
    "0 3 1 * *",
    async ({ log }) => {
      await runBackup({
        root: ROOT,
        db,
        now: () => new Date(),
        log,
        mail: mailer,
        owner: config.MAIL_USER,
        mailbox: config.MAIL_USER && config.MAIL_APP_PASSWORD ? createMailbox({ host: "imap.gmail.com", user: config.MAIL_USER, password: config.MAIL_APP_PASSWORD }) : null,
        saveDir: config.BACKUP_DIR ?? defaultSaveDir(),
        notify,
      });
    },
    { timezone: "Australia/Sydney" },
  );
}
