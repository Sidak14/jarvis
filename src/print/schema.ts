import type Database from "better-sqlite3";

export function createPrintTables(db: Database.Database): void {
  db.exec(`
    -- A file the owner sent to the Telegram bot to be printed. Replying "print it" to that message prints it.
    -- The file itself is kept in data/print/ for a couple of weeks, then deleted.
    CREATE TABLE IF NOT EXISTS print_files (
      message_id  INTEGER PRIMARY KEY,
      path        TEXT NOT NULL,
      name        TEXT NOT NULL,
      received_at TEXT NOT NULL,
      printed_at  TEXT
    );
  `);
}
