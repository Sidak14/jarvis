import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import Database from "better-sqlite3";
import { buildBackup, isPlanTable } from "./build";
import { hasBackup, oldBackups, parseFetch, type MailRef, type Mailbox } from "./imap";
import { runBackup, type BackupDeps } from "./job";

const OWNER = "me@example.com";
const mail = (uid: number, subject: string, from = OWNER, to = OWNER): MailRef => ({ uid, subject, from, to });
const NOW = new Date("2027-01-01T16:00:00Z"); // 3 am on 2 January 2027 in Sydney

/** A pretend project folder with a live database. */
function project() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-test-root-"));
  const put = (rel: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  };
  put(".env", "TOKEN=abc\n");
  put("data/profile.md", "- Name: Test\n");
  put("data/timeline/index.html", "<html></html>");
  put("data/timeline/data.js", "const ITEMS=[]");
  put("homeassistant/config/.storage/auth", "{}");
  const db = new Database(path.join(root, "live.db"));
  db.pragma("journal_mode = WAL");
  db.exec(`CREATE TABLE places (id INTEGER PRIMARY KEY, name TEXT); INSERT INTO places (name) VALUES ('Home');
           CREATE TABLE plans (id INTEGER PRIMARY KEY, title TEXT); INSERT INTO plans (title) VALUES ('Secret party');
           CREATE TABLE plan_messages (id INTEGER PRIMARY KEY, body TEXT); INSERT INTO plan_messages (body) VALUES ('hi');
           CREATE TABLE plans_state (k TEXT);
           CREATE TABLE play_history (id INTEGER PRIMARY KEY, track TEXT); INSERT INTO play_history (track) VALUES ('a');`);
  return { root, db };
}

describe("the monthly backup", () => {
  it("knows which tables are plan tables", () => {
    for (const t of ["plans", "plans_state", "plan_messages", "plan_members"]) assert.equal(isPlanTable(t), true, t);
    for (const t of ["places", "play_history", "planner_x", "expenses"]) assert.equal(isPlanTable(t), false, t);
  });

  it("builds one archive with the secrets, the database without plan tables, and nothing left behind", async () => {
    const { root, db } = project();
    const before = fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith("jarvis-backup-stage-"));
    const built = await buildBackup({ root, db, now: NOW });
    try {
      const x = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-test-x-"));
      execFileSync("tar", ["xzf", built.file, "-C", x]);
      assert.equal(fs.readFileSync(path.join(x, "secrets/dot-env"), "utf8"), "TOKEN=abc\n");
      assert.ok(fs.existsSync(path.join(x, "data/timeline/index.html.txt")), "script and page files are renamed so Gmail takes them");
      assert.ok(fs.existsSync(path.join(x, "data/timeline/data.js.txt")));
      assert.ok(fs.existsSync(path.join(x, "homeassistant/storage/auth")));
      assert.ok(fs.existsSync(path.join(x, "RESTORE.txt")));
      assert.ok(!fs.existsSync(path.join(x, "data/jarvis.db-wal")), "no stray journal files");
      const copy = new Database(path.join(x, "data/jarvis.db"), { readonly: true });
      const tables = (copy.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map((t) => t.name).sort();
      assert.deepEqual(tables, ["places", "play_history"]);
      assert.equal((copy.prepare("SELECT name FROM places").get() as { name: string }).name, "Home");
      copy.close();
      // the live database is untouched
      assert.equal((db.prepare("SELECT count(*) AS n FROM plans").get() as { n: number }).n, 1);
      fs.rmSync(x, { recursive: true, force: true });
    } finally {
      fs.rmSync(built.dir, { recursive: true, force: true });
    }
    const after = fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith("jarvis-backup-stage-"));
    assert.deepEqual(after, before, "the staged copy of the secrets was deleted");
  });

  it("refuses to back up without a .env", async () => {
    const { root, db } = project();
    fs.rmSync(path.join(root, ".env"));
    await assert.rejects(buildBackup({ root, db, now: NOW }), /\.env is missing/);
  });
});

describe("finding last month's backup emails", () => {
  const mails = [
    mail(1, "Jarvis backup 2026-12-14: Secrets and settings"),
    mail(2, "Jarvis backup 2026-12-31: everything"),
    mail(3, "Jarvis backup 2027-01-02: everything"), // this month
    mail(4, "Jarvis backup 2026-11-30: everything", "stranger@evil.example"), // not from me
    mail(5, "Jarvis backup 2026-11-30: everything", OWNER, "someone@else.example"), // not to me
    mail(6, "Re: Jarvis backup 2026-11-01: everything"), // a reply, not a backup
    mail(7, "Invoice for the backup 2026-11-01"),
  ];
  it("picks only Jarvis's own emails from earlier months", () => {
    assert.deepEqual(oldBackups(mails, OWNER, NOW).map((m) => m.uid), [1, 2]);
  });
  it("sees whether this month's email arrived", () => {
    assert.equal(hasBackup(mails, OWNER, NOW), true);
    assert.equal(hasBackup(mails.slice(0, 2), OWNER, NOW), false);
    assert.equal(hasBackup([mail(3, "Jarvis backup 2027-01-02: everything", "stranger@evil.example")], OWNER, NOW), false);
  });
  it("reads a mailbox answer", () => {
    const h1 = "Subject: Jarvis backup 2026-12-14: Data\r\nFrom: Me <me@example.com>\r\nTo: me@example.com\r\n\r\n";
    const h2 = "Subject: Jarvis backup\r\n 2026-12-31: everything\r\nFrom: me@example.com\r\nTo: me@example.com\r\n\r\n";
    const text = `* 1 FETCH (UID 41 BODY[HEADER.FIELDS (SUBJECT FROM TO)] {${h1.length}}\r\n${h1})\r\n* 2 FETCH (UID 42 BODY[HEADER.FIELDS (SUBJECT FROM TO)] {${h2.length}}\r\n${h2})\r\nJ3 OK done\r\n`;
    const got = parseFetch(text);
    assert.deepEqual(got.map((m) => [m.uid, m.subject]), [[41, "Jarvis backup 2026-12-14: Data"], [42, "Jarvis backup 2026-12-31: everything"]]);
  });
});

describe("running the backup", () => {
  function deps(over: Partial<BackupDeps> = {}) {
    const { root, db } = project();
    const icloud = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-test-icloud-"));
    const sent: string[] = [];
    const trashed: number[][] = [];
    const told: string[] = [];
    const box: MailRef[] = [mail(1, "Jarvis backup 2026-12-14: everything"), mail(2, "Jarvis backup 2026-12-31: everything"), mail(9, "Hello")];
    const mailbox: Mailbox = {
      async find() {
        return box;
      },
      async trash(uids) {
        trashed.push(uids);
      },
    };
    const base: BackupDeps = {
      root,
      db,
      now: () => NOW,
      log: () => {},
      mail: async (m) => {
        sent.push(m.subject);
        box.push(mail(3, m.subject)); // it arrives
      },
      owner: OWNER,
      mailbox,
      saveDir: path.join(icloud, "Jarvis Backups"),
      notify: (t) => told.push(t),
      sleep: async () => {},
      ...over,
    };
    return { base, sent, trashed, told, icloud, box };
  }

  it("builds, saves to the backup folder, emails once, and trashes only last month's emails", async () => {
    const t = deps();
    const summary = await runBackup(t.base);
    assert.match(summary, /^emailed, saved to the backup folder, 2 old email\(s\) trashed/);
    assert.deepEqual(t.sent, ["Jarvis backup 2027-01-02: everything"], "one email, not three");
    assert.deepEqual(t.trashed, [[1, 2]]);
    assert.deepEqual(fs.readdirSync(path.join(t.icloud, "Jarvis Backups")), ["jarvis-backup-2027-01-02.tar.gz"]);
    assert.match(t.told[0], /Backup 2027-01-02/);
  });

  it("keeps only the latest 12 in the backup folder", async () => {
    const t = deps();
    const dir = path.join(t.icloud, "Jarvis Backups");
    fs.mkdirSync(dir);
    for (let m = 1; m <= 12; m++) fs.writeFileSync(path.join(dir, `jarvis-backup-2026-${String(m).padStart(2, "0")}-01.tar.gz`), "x");
    fs.writeFileSync(path.join(dir, "notes.txt"), "mine");
    await runBackup(t.base);
    const files = fs.readdirSync(dir).sort();
    assert.equal(files.filter((f) => f.endsWith(".tar.gz")).length, 12);
    assert.ok(!files.includes("jarvis-backup-2026-01-01.tar.gz"), "the oldest went");
    assert.ok(files.includes("jarvis-backup-2027-01-02.tar.gz") && files.includes("notes.txt"), "other files are left alone");
  });

  it("deletes nothing when the email fails", async () => {
    const t = deps({ mail: async () => { throw new Error("the mail server stopped answering"); } });
    await assert.rejects(runBackup(t.base), /couldn't send the email: the mail server stopped answering/);
    assert.deepEqual(t.trashed, []);
    assert.match(t.told[0], /had a problem/);
    assert.ok(fs.existsSync(path.join(t.icloud, "Jarvis Backups")), "it was still saved to the backup folder");
  });

  it("deletes nothing when the backup folder's drive isn't there", async () => {
    const t = deps({ saveDir: "/nonexistent-parent/Jarvis Backups" });
    await assert.rejects(runBackup(t.base), /backup folder/);
    assert.deepEqual(t.trashed, []);
  });

  it("deletes nothing when the new email never shows up in the mailbox", async () => {
    const t = deps({ mail: async () => {} }); // sent, but never arrives
    await assert.rejects(runBackup(t.base), /never showed up/);
    assert.deepEqual(t.trashed, []);
  });

  it("leaves temp files with secrets nowhere", async () => {
    const before = fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith("jarvis-backup-out-"));
    const t = deps({ mail: async () => { throw new Error("no"); } });
    await assert.rejects(runBackup(t.base));
    assert.deepEqual(fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith("jarvis-backup-out-")), before);
  });
});
