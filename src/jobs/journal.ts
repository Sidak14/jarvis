import { settings } from "../settings";
import { registerJob } from "../runner";
import { journal, journalLink } from "../journal";
import { nudgeDue, sydneyDate } from "../journal/journal";
import { notify } from "../telegram";
import { db } from "../db";
import { currentLocation } from "../location/store";

// The nightly nudge: from the chosen time, if he is home and has not journaled yet today, one Telegram message with the link. Once a day at most.
// Checked every 10 minutes (the time and on/off are dashboard settings), and quiet when there is nothing to do.

export const JOURNAL_JOB = "journal-nudge";
let nudgedOn = "";

export function registerJournal(): void {
  registerJob(
    JOURNAL_JOB,
    "*/10 * * * *",
    async ({ log }) => {
      const link = journalLink();
      void journal.finishStale().catch(() => {});
      if (!link || !settings.bool("journal.nudge_enabled")) return;
      const now = new Date();
      const today = sydneyDate(now);
      if (!nudgeDue(now, { hour: settings.num("journal.nudge_hour"), minute: settings.num("journal.nudge_minute"), journaled: journal.journaledToday(), atHome: currentLocation(db, "me")?.place === "Home", alreadyNudged: nudgedOn === today })) return;
      nudgedOn = today;
      notify(`📓 Journal time? Tap to talk it through:\n${link}`, { dedupeKey: `journal-${today}`, cooldownMs: 20 * 3_600_000 });
      log("sent the journal reminder");
    },
    { quiet: true, timezone: "Australia/Sydney" },
  );
}
