import { execFile } from "node:child_process";
import path from "node:path";
import { createGatewayLlm } from "../ai/llm";
import { config, ROOT } from "../config";
import { db } from "../db";
import { registerJob } from "../runner";
import { createGmailClient } from "../gmail/client";
import { gmailAuth } from "../gmail";
import { notify } from "../telegram";
import { runActions, type ActionDeps } from "../plans/actions";
import { createBeeperReader } from "../plans/beeper";
import { healBeeper, waitForBeeperCode, type HealResult } from "../plans/beeper-heal";
import { setEnvValue } from "../plans/env-file";
import { createCalendarClient } from "../plans/calendar";
import { runPlanCommand } from "../plans/commands";
import { createHaikuDetector } from "../plans/detect";
import { calendarAuth } from "../plans/index";
import { pollChats } from "../plans/ingest";
import { restoreFromFile, writePlanFiles } from "../plans/markdown";
import { createPhotoDescriber } from "../plans/photos";
import { runDetection } from "../plans/pipeline";
import { COOLDOWN_BEEPER_MS, POLL_CRON, POLL_JOB } from "../plans/settings";
import { getState, setState } from "../plans/store";

const dataDir = path.dirname(config.DB_PATH);

function actionDeps(log: (m: string) => void = () => {}): ActionDeps {
  return {
    db,
    calendar: calendarAuth.isConnected() ? createCalendarClient(calendarAuth) : null,
    notify,
    dryRun: config.PLANS_DRY_RUN,
    now: new Date(),
    log,
  };
}

/** For the Telegram bot: /undo, /addback, /addanyway, /keep, /remove, /plans. null = not a plan command. */
export const planCommand = (word: string, arg: string): Promise<string | null> => runPlanCommand(actionDeps(), word, arg);

/** Never put the token (or the recovery key) in an error, state or alert. */
const scrub = (message: string) => [config.BEEPER_ACCESS_TOKEN, config.BEEPER_RECOVERY_KEY].reduce<string>((m, secret) => (secret ? m.split(secret).join("***") : m), message).slice(0, 300);

// When Beeper cannot be read: stay quiet for the first two checks (5 minutes apart), on the third try to repair it by signing the
// Server in again, and only tell me on Telegram if that did not work (so only when there is something for me to do).
const REPAIR_AFTER_FAILURES = 3;
const MAX_REPAIRS_PER_DAY = 2;
const COOLDOWN_NEEDS_ME_MS = 6 * 60 * 60 * 1000;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Restart Beeper Server: launchd's LaunchAgent com.jarvis.beeper-server on a Mac, the systemd user unit beeper-server on Linux. */
const restartBeeperServer = () =>
  new Promise<void>((resolve) =>
    process.platform === "darwin"
      ? execFile("launchctl", ["kickstart", "-k", `gui/${process.getuid?.() ?? 501}/com.jarvis.beeper-server`], () => resolve())
      : execFile("systemctl", ["--user", "restart", "beeper-server.service"], () => resolve()),
  );

/** Try the repair, at most twice a day. */
async function repairBeeper(log: (m: string) => void): Promise<HealResult> {
  const today = new Date().toISOString().slice(0, 10);
  const used = getState(db, "beeper_repair_day") === today ? Number(getState(db, "beeper_repair_count") ?? 0) : 0;
  if (used >= MAX_REPAIRS_PER_DAY) return { ok: false, step: "limit", error: `already tried ${used} times today` };
  setState(db, "beeper_repair_day", today);
  setState(db, "beeper_repair_count", String(used + 1));

  if (!config.BEEPER_EMAIL || !config.BEEPER_RECOVERY_KEY) return { ok: false, step: "setup", error: "BEEPER_EMAIL and BEEPER_RECOVERY_KEY are not in .env" };
  if (!gmailAuth.isConnected()) return { ok: false, step: "gmail", error: "Gmail is not connected, so the sign-in code cannot be read" };
  const gmail = createGmailClient(gmailAuth, db);
  return healBeeper({
    baseURL: config.BEEPER_BASE_URL,
    token: config.BEEPER_ACCESS_TOKEN,
    email: config.BEEPER_EMAIL,
    recoveryKey: config.BEEPER_RECOVERY_KEY,
    fetchFn: fetch,
    waitForCode: (since) => waitForBeeperCode(gmail, since, sleep, () => new Date()),
    saveToken: (token) => {
      setEnvValue(path.join(ROOT, ".env"), "BEEPER_ACCESS_TOKEN", token);
      config.BEEPER_ACCESS_TOKEN = token; // used from now on, no restart needed
    },
    restartServer: restartBeeperServer,
    sleep,
    now: () => new Date(),
    log,
  });
}

export function registerPlans(): void {
  // Disaster recovery: an empty database but a plans.md from before -> load it back.
  try {
    const restored = restoreFromFile(db, dataDir);
    if (restored) console.log(`[plans] restored ${restored} plan(s) from plans.md`);
  } catch (err) {
    console.error(`[plans] could not read plans.md: ${(err as Error).message}`);
  }

  // Quiet: a run that found nothing is not written to the run history (a failure always is).
  registerJob(
    POLL_JOB,
    POLL_CRON,
    async ({ log }) => {
      const token = config.BEEPER_ACCESS_TOKEN;
      if (!token) return; // not set up yet: the status page says so

      // 1. Is Beeper reachable? If not: count it quietly, repair it on the third failure in a row, tell me only if that fails.
      let reader = createBeeperReader({ accessToken: token, baseURL: config.BEEPER_BASE_URL });
      try {
        await reader.check();
      } catch (firstError) {
        const reason = `Beeper Desktop is not reachable at ${config.BEEPER_BASE_URL} (is it running, signed in, with the Desktop API on?): ${scrub((firstError as Error).message)}`;
        setState(db, "last_error", reason);
        const failures = Number(getState(db, "beeper_failures") ?? 0) + 1;
        setState(db, "beeper_failures", String(failures));
        if (failures < REPAIR_AFTER_FAILURES) throw new Error(`${reason} (failure ${failures} of ${REPAIR_AFTER_FAILURES}, no repair yet)`);

        log(`Beeper has failed ${failures} checks in a row: trying to repair it`);
        let outcome = await repairBeeper(log);
        if (outcome.ok) {
          // It says it worked: prove it by reading from Beeper again with the new token.
          reader = createBeeperReader({ accessToken: config.BEEPER_ACCESS_TOKEN ?? token, baseURL: config.BEEPER_BASE_URL });
          try {
            await reader.check();
            log(`Beeper repaired: ${outcome.did}`);
            setState(db, "last_repair_at", new Date().toISOString());
          } catch (err) {
            outcome = { ok: false, step: "check", error: scrub((err as Error).message) };
          }
        }
        if (!outcome.ok) {
          const text = outcome.step === "limit"
            ? `Beeper is still down and I have already tried to repair it ${MAX_REPAIRS_PER_DAY} times today. I will try again tomorrow, or fix it with me sooner.`
            : `Beeper is down and I could not repair it myself (step: ${outcome.step}: ${outcome.error}). Plans are not being read until it is fixed.`;
          setState(db, "last_error", `${reason} Repair failed (${outcome.step}: ${outcome.error})`);
          notify(`⚠️ ${text}`, { dedupeKey: "beeper-down", cooldownMs: COOLDOWN_NEEDS_ME_MS, canWait: true });
          throw new Error(`${reason} Repair failed (${outcome.step}: ${outcome.error})`);
        }
      }
      const { accounts } = await reader.check();
      setState(db, "accounts", String(accounts));
      setState(db, "last_poll_ok_at", new Date().toISOString());
      setState(db, "last_error", null);
      setState(db, "beeper_failures", "0");

      // 2. Read new messages (local, free). New photos are read once by the AI, if it is set up.
      const llm = config.AI_GATEWAY_API_KEY ? createGatewayLlm({ apiKey: config.AI_GATEWAY_API_KEY, db, feature: "plans" }) : null;
      const describePhoto = llm ? createPhotoDescriber(reader, llm) : null;
      const ingest = await pollChats({ db, reader, dataDir, allChats: config.PLANS_ALL_CHATS, backfill: config.PLANS_BACKFILL, describePhoto, log });
      if (ingest.allowlistError) log(ingest.allowlistError);

      // 3. Detect plans in chats that have gone quiet (the only step that costs money).
      const detection = await runDetection({ db, detector: llm ? createHaikuDetector(llm) : null, log });

      // 4. Calendar events and pings (or, in dry run, a record of what would happen).
      const actions = await runActions(actionDeps(log));

      // 5. plans.md (and the archive).
      const files = writePlanFiles(db, dataDir);

      const errors = [...actions.errors, ...(detection.stoppedBecause ? [detection.stoppedBecause] : [])];
      setState(db, "last_run_error", errors[0] ?? null);
      if (ingest.newMessages || ingest.newReactions) log(`read ${ingest.newMessages} new messages, ${ingest.newReactions} reactions from ${ingest.chatsPolled} chats`);
      if (detection.batches || detection.failed) log(`detection: ${detection.batches} batches, ${detection.created} new plans, ${detection.updated} updated, ${detection.linked} linked, ${detection.rejected} rejected, ${detection.failed} failed`);
      if (actions.created || actions.updated || actions.removed || actions.pinged || actions.would) {
        log(`actions: ${actions.created} added, ${actions.updated} updated, ${actions.removed} removed, ${actions.pinged} pings, ${actions.would} would-do (dry run)`);
      }
      if (files.archived) log(`archived ${files.archived} old plan(s)`);
      if (actions.errors.length) throw new Error(actions.errors.slice(0, 3).join("; "));
    },
    { quiet: true },
  );
}
