import { registerWatches } from "./jobs/watch";
import { serve } from "@hono/node-server";
import { HOST, config, redactedConfig } from "./config";
import { app } from "./app";
import { closeDb } from "./db";
import { registerExpenses } from "./jobs/expenses";
import { registerLocation } from "./jobs/location";
import { registerGmailExpenses } from "./jobs/gmail-expenses";
import { registerPlans } from "./jobs/plans";
import { registerTelegram, startTelegramBot } from "./jobs/telegram";
import { registerVoice } from "./jobs/voice";
import { registerJournal } from "./jobs/journal";
import { registerHevy } from "./jobs/hevy";
import { registerCallbacks } from "./jobs/callback";
import { registerChats } from "./jobs/chats";
import { registerBackup } from "./jobs/backup";
import { registerHeartbeat } from "./jobs/heartbeat";
import { registerSpotifyLikes } from "./jobs/spotify-likes";
import { stopAllJobs } from "./runner";
import { agentJobs } from "./agent";

console.log("[jarvis] config:", JSON.stringify(redactedConfig()));

registerHeartbeat();
registerSpotifyLikes();
registerExpenses();
registerLocation();
registerGmailExpenses();
registerTelegram();
registerPlans();
registerVoice();
registerJournal();
registerHevy();
registerCallbacks();
registerWatches();
registerChats();
registerBackup();

const stopBot = startTelegramBot();
agentJobs.recover(); // computer jobs cut off by a restart are watched again, delivered or carried on

const server = serve({ fetch: app.fetch, hostname: HOST, port: config.PORT }, (info) => {
  console.log(`[jarvis] listening on http://${info.address}:${info.port}`);
});

// A bug in one job or request must not take the server down.
process.on("unhandledRejection", (err) => console.error("[jarvis] unhandledRejection:", err));
process.on("uncaughtException", (err) => console.error("[jarvis] uncaughtException:", err));

let stopping = false;
function shutdown(signal: string): void {
  if (stopping) return;
  stopping = true;
  console.log(`[jarvis] ${signal} received, shutting down`);
  stopAllJobs();
  stopBot();
  const force = setTimeout(() => process.exit(0), 3000);
  force.unref();
  server.close(() => {
    closeDb();
    process.exit(0);
  });
  (server as unknown as import("node:http").Server).closeAllConnections();
}
for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => shutdown(sig));
}
