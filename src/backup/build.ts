import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import Database from "better-sqlite3";

// The monthly backup of what is not on GitHub: one .tar.gz holding the secrets, the database (without the plan tables: the
// calendar already has confirmed plans, and the chat text belongs to other people), the small parts of the photo timeline and
// the Home Assistant pairings. The live files are only read, never changed.

const run = promisify(execFile);

/** The Sydney calendar date, "2026-12-14". */
export const sydneyDate = (d: Date): string => d.toLocaleDateString("en-CA", { timeZone: "Australia/Sydney" });

/** Files to include: [path under the project, path inside the archive]. A missing one is skipped (except .env). */
const FILES: [string, string][] = [
  [".env", "secrets/dot-env"],
  ["secrets/google-sa.json", "secrets/google-sa.json"],
  ["voice/.vapi-ids.json", "secrets/vapi-ids.json"],
  ["homeassistant/config/secrets.yaml", "secrets/ha-secrets.yaml"],
  ["data/profile.md", "secrets/profile.md"],
  // Gmail refuses an attachment holding script files, so these three travel with .txt on the end.
  ["data/timeline/index.html", "data/timeline/index.html.txt"],
  ["data/timeline/data.js", "data/timeline/data.js.txt"],
  ["data/timeline/other.js", "data/timeline/other.js.txt"],
  ["data/timeline/timeline.json", "data/timeline/timeline.json"], // each photo's time: what npm run timeline:build needs
];
const DIRS: [string, string][] = [
  ["data/timeline/thumbs", "data/timeline/thumbs"],
  ["homeassistant/config/.storage", "homeassistant/storage"],
];

/** The plan tables: plans, plans_state, plan_messages ... (and any added later). */
export const isPlanTable = (name: string): boolean => /^plans?(_|$)/.test(name);

const RESTORE = `Jarvis backup. To restore: git clone Sidak14/jarvis, npm install, stop Jarvis and Home Assistant, then put these back
(paths are inside the jarvis folder):

  secrets/dot-env                 -> .env
  secrets/google-sa.json          -> secrets/google-sa.json
  secrets/vapi-ids.json           -> voice/.vapi-ids.json   (npm run voice:push makes it again if lost)
  secrets/ha-secrets.yaml         -> homeassistant/config/secrets.yaml
  secrets/profile.md              -> data/profile.md
  data/jarvis.db                  -> data/jarvis.db         (Spotify login and history, saved places, expenses, gym, locations, call logs.
                                                             The plan tables are NOT in it: Jarvis makes empty ones when it starts)
  data/timeline/                  -> data/timeline/         (take the .txt off index.html.txt, data.js.txt and other.js.txt. This is the page, its
                                                             data and the thumbnails only. To make the full-size photos in view/ again, keep
                                                             timeline.json there and run: npm run timeline:build -- "<the folder of
                                                             originals, ~/Downloads/GSK+Tavleen Bday - merged>"  (see README))
  homeassistant/storage/          -> homeassistant/config/.storage/
  homeassistant/zigbee.db         -> homeassistant/config/zigbee.db
`;

export interface BuildResult {
  /** The archive. Delete `dir` when done: it holds your secrets. */
  file: string;
  dir: string;
  bytes: number;
  /** What was left out or noted, for the log. */
  notes: string[];
}

export async function buildBackup(opts: { root: string; db: Database.Database; now: Date }): Promise<BuildResult> {
  const { root, db, now } = opts;
  const notes: string[] = [];
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-backup-stage-"));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-backup-out-"));
  fs.chmodSync(stage, 0o700);
  fs.chmodSync(dir, 0o700);
  try {
    const put = (rel: string, to: string) => {
      const src = path.join(root, rel);
      const dest = path.join(stage, to);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      if (!fs.existsSync(src)) {
        if (rel === ".env") throw new Error(".env is missing, so there is nothing worth backing up");
        notes.push(`${rel} not found, skipped`);
        return;
      }
      if (fs.statSync(src).isDirectory()) fs.cpSync(src, dest, { recursive: true });
      else fs.copyFileSync(src, dest);
    };
    for (const [from, to] of FILES) put(from, to);
    for (const [from, to] of DIRS) put(from, to);

    // The database: a consistent copy made by SQLite itself, then the plan tables dropped from the copy.
    const dbCopy = path.join(stage, "data", "jarvis.db");
    fs.mkdirSync(path.dirname(dbCopy), { recursive: true });
    await db.backup(dbCopy);
    const copy = new Database(dbCopy);
    try {
      copy.pragma("foreign_keys = OFF");
      const dropped: string[] = [];
      for (const { name } of copy.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as { name: string }[]) {
        if (isPlanTable(name)) {
          copy.exec(`DROP TABLE "${name.replace(/"/g, '""')}"`);
          dropped.push(name);
        }
      }
      copy.exec("VACUUM");
      copy.pragma("journal_mode = DELETE");
      const check = copy.pragma("integrity_check", { simple: true });
      if (check !== "ok") throw new Error(`the database copy failed its integrity check (${String(check)})`);
      notes.push(`database copied; left out ${dropped.length} plan tables`);
    } finally {
      copy.close();
    }
    for (const extra of ["-wal", "-shm"]) fs.rmSync(dbCopy + extra, { force: true });

    // The Zigbee network (Home Assistant keeps it open, so copy it the safe way).
    const zigbee = path.join(root, "homeassistant", "config", "zigbee.db");
    if (fs.existsSync(zigbee)) {
      const z = new Database(zigbee, { readonly: true });
      try {
        await z.backup(path.join(stage, "homeassistant", "zigbee.db"));
      } finally {
        z.close();
      }
    } else notes.push("zigbee.db not found, skipped");

    fs.writeFileSync(path.join(stage, "RESTORE.txt"), `${RESTORE}\nMade ${sydneyDate(now)}.\n`);

    const file = path.join(dir, `jarvis-backup-${sydneyDate(now)}.tar.gz`);
    // COPYFILE_DISABLE stops macOS adding "._" shadow files for extended attributes.
    await run("tar", ["czf", file, "-C", stage, "."], { env: { ...process.env, COPYFILE_DISABLE: "1" } });
    const listing = (await run("tar", ["tzf", file], { maxBuffer: 16 * 1024 * 1024 })).stdout;
    for (const must of ["secrets/dot-env", "data/jarvis.db", "RESTORE.txt"]) {
      if (!listing.split("\n").some((l) => l.endsWith(must))) throw new Error(`the archive is missing ${must}`);
    }
    return { file, dir, bytes: fs.statSync(file).size, notes };
  } catch (err) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw err;
  } finally {
    fs.rmSync(stage, { recursive: true, force: true }); // the staged copy holds secrets
  }
}
