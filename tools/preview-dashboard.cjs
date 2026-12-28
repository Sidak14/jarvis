// npm run build && node tools/preview-dashboard.cjs
// Local preview only. Render the real templates and view models with disposable fixtures.
// Never import the server, scheduler, liveContext or the user's .env / database.
const fs = require("node:fs");
const path = require("node:path");
const { Hono } = require("hono");
const { serve } = require("@hono/node-server");
const Database = require("better-sqlite3");

// Some templates transitively import config (which normally opens .env) and household
// entities. Supply isolated defaults before importing them, even on a configured machine.
const config = { DB_PATH: "/dev/null/preview.db", VOICE_MONTHLY_CAP_USD: 10, VOICE_HA_WRITES: "dry" };
require.cache[require.resolve("../dist/config")] = { loaded: true, exports: { config } };
require("../dist/voice/entities").loadEntities = () => ({
  garage: { cover: "cover.garage", status: "sensor.garage", sensor: "binary_sensor.door", opener: "switch.opener" },
  lights: ["Kitchen", "Office", "Patio"].map(name => ({ name, entity: "light." + name.toLowerCase(), aliases: [] })),
});

const { createAllTables } = require("../dist/schema");
const { dayKey } = require("../dist/telegram/time");
const plans = require("../dist/plans/store");
const { buildOverview } = require("../dist/ui/vm/overview");
const { buildExpenses } = require("../dist/ui/vm/expenses");
const { buildSpotify } = require("../dist/ui/vm/spotify");
const { buildPlans } = require("../dist/ui/vm/plans");
const { buildGmail } = require("../dist/ui/vm/gmail");
const { buildJobs, buildRuns } = require("../dist/ui/vm/jobs");
const { buildVoice } = require("../dist/ui/vm/voice");
const { overviewPage } = require("../dist/ui/pages/overview");
const { expensesPage } = require("../dist/ui/pages/expenses");
const { spotifyPage } = require("../dist/ui/pages/spotify");
const { plansPage } = require("../dist/ui/pages/plans");
const { invoicesPage } = require("../dist/ui/pages/invoices");
const { jobsPage } = require("../dist/ui/pages/jobs");
const { voicePage } = require("../dist/ui/pages/voice");
const { homeSettingsPage } = require("../dist/ui/pages/home-settings");
const { appendToPage, SettingsPanel, JobSchedulesPanel } = require("../dist/ui/settings");

const db = new Database(":memory:");
createAllTables(db);
const now = new Date();
const minutesAgo = n => new Date(+now - n * 60000).toISOString();
const today = now.toISOString().slice(0, 10);
const run = (sql, ...values) => db.prepare(sql).run(...values);
const registered = [
  ["expenses-sync", "*/15 * * * *", 15, "Added 4 purchases to the sheet."],
  ["gmail-expenses", "0 * * * *", 60, "Checked 18 messages and added 3 receipts."],
  ["spotify-likes", "0 */2 * * *", 120, "Checked 46 plays and liked 2 songs."],
  ["plans-poll", "*/5 * * * *", 5, "Found 2 invitations."],
  ["voice-alerts", "*/5 * * * *", 5, "No alerts pending."],
  ["telegram-outbox", "* * * * *", 1, "Delivered 2 messages."],
  ["hevy-sync", "0 */3 * * *", 180, "Imported 1 workout."],
  ["heartbeat", "*/5 * * * *", 5, "Healthy."],
].map(([name, cron, interval, log], i) => {
  const age = interval * 0.35;
  run("INSERT INTO jobs(name,schedule,last_run_at,next_run_at) VALUES(?,?,?,?)", name, cron, minutesAgo(age), minutesAgo(age - interval));
  for (let n = 3; n >= 0; n--) {
    const at = age + interval * n;
    run("INSERT INTO runs(job,started_at,finished_at,status,duration_ms,log) VALUES(?,?,?,'success',?,?)",
      name, minutesAgo(at), minutesAgo(at - .01), 120 + 20 * n + 51 * i, log);
  }
  return { name, cron, intervalMs: interval * 60000, timezone: "Australia/Sydney" };
});

const flags = {
  sheetConfigured: true, gmailConfigured: true, gmailConnected: true, gmailDryRun: false,
  spotifyConfigured: true, spotifyConnected: true, spotifyDryRun: false,
  telegramConfigured: true, telegramOwnerSet: true, telegramQuestions: true,
  beeperConfigured: true, beeperBaseUrl: "https://example.invalid", plansDryRun: false, plansAllChats: true,
  calendarConnected: true, aiConfigured: true,
  voice: { enabled: true, configured: true, writesLive: false, phraseSet: true, capUsd: 10 },
};
const ctx = { now, db, registered, flags };
const merchants = [
  ["Woolworths", "Groceries", 6460], ["Single O", "Food and drinks", 590], ["Opal", "Transport", 480],
  ["Uber Eats", "Food and drinks", 2580, "email"], ["Uniqlo", "Shopping", 4990], ["Sydney Metro", "Transport", 460],
  ["Harris Farm Markets", "Groceries", 4890], ["Spotify Premium", "Subscriptions", 1499, "bank"],
  ["Gelato Messina", "Food and drinks", 950], ["Bunnings", "Home", 4215],
  ["Betty’s Burgers", "Food and drinks", 2120], ["Ampol", "Transport", 7780, "bank"],
  ["Amazon AU", "Shopping", 6285, "email"], ["Farmers market", "Groceries", 2520, "manual"],
  ["Anytime Fitness", "Health", 2250, "bank"], ["Coles", "Groceries", 3815],
  ["Event Cinemas", "Entertainment", 2470, "email"], ["Guzman y Gomez", "Food and drinks", 1790],
];
for (let i = 0; i < 186; i++) {
  const [name, category, amount, source = "tap"] = merchants[(i + Math.floor(i / merchants.length) * 7) % merchants.length];
  const cents = amount + (i < merchants.length || source === "bank" ? 0 : 17 * (i % 13));
  const age = 26 + (Math.floor(i / 21) * 7 + [0, 1, 1, 3, 3, 5, 6][Math.floor(i / 3) % 7]) * 1440 + [0, 145, 384, 510, 622, 719][i % 6] + i * 7 % 43;
  const receipt = source === "email" ? "receipt-" + i : null;
  run(`INSERT INTO expenses (merchant,amount_cents,card,occurred_at,received_at,sheet_status,sheet_row,raw_payload,
    parse_status,source,category,category_source,email_message_id) VALUES(?,?,?,?,?,'synced',?,'{}','ok',?,?,?,?)`,
    name, cents, source === "manual" ? "Cash" : "Visa • 4242", minutesAgo(age), minutesAgo(age - 1), 580 - i,
    source, i % 29 === 9 ? null : category, i % 2 ? "history" : "ai", receipt);
  if (receipt) run("INSERT INTO processed_emails(message_id,processed_at,result,detail) VALUES(?,?,'invoice',?)",
    receipt, minutesAgo(age - 1), name + " · $" + (cents / 100).toFixed(2) + " added");
}
for (let i = 0; i < 34; i++) {
  run("INSERT INTO processed_emails(message_id,processed_at,result,detail) VALUES(?,?,?,?)",
    "message-" + i, minutesAgo(70 + i * 490), i === 9 ? "error" : "not_invoice",
    i === 9 ? "Could not read the receipt" : i % 2 ? "Newsletter" : "Shipping confirmation");
}
run("INSERT INTO gmail_state VALUES(1,?,'success',0,18,3,0,3,0,NULL,NULL)", minutesAgo(21));

const artists = [
  ["The Weeknd", "Blinding Lights", "Starboy", "Save Your Tears", "Out of Time", "After Hours", "Die for You"],
  ["Diljit Dosanjh", "Lover", "Born to Shine", "GOAT", "Paris Ka Trip", "Naina", "Do You Know"],
  ["SZA", "Saturn", "Good Days", "Snooze", "Kill Bill", "Broken Clocks", "The Weekend"],
  ["Karan Aujla", "Softly", "Winning Speech", "Admirin’ You", "Tauba Tauba", "On Top", "White Brown Black"],
  ["Daft Punk", "Digital Love", "One More Time", "Get Lucky", "Around the World", "Instant Crush", "Something About Us"],
  ["AP Dhillon", "Excuses", "With You", "Brown Munde", "Summer High", "True Stories", "Insane"],
  ["Frank Ocean", "Pink + White", "Nights", "Ivy", "Lost", "Thinkin Bout You", "Chanel"],
  ["Fred again..", "Delilah (pull me out of this)", "adore u", "Marea (we’ve lost dancing)", "places to be", "ten", "Jungle"],
  ["Drake", "Passionfruit", "One Dance", "God’s Plan", "Hold On, We’re Going Home", "Nice for What", "Controlla"],
  ["Tame Impala", "Borderline", "The Less I Know the Better", "Let It Happen", "Eventually", "New Person, Same Old Mistakes", "Feels Like We Only Go Backwards"],
];
for (let i = 0; i < 60; i++) {
  const row = artists[i % artists.length], title = row[1 + Math.floor(i / artists.length)];
  const id = "Preview" + String(i).padStart(15, "0");
  const liked = i % 4 < 2;
  const count = liked ? 6 + i % 8 : 1 + (i * 7) % 6;
  const age = 7 + i * 21 + i * i * 2;
  for (let j = 0; j < count; j++) run("INSERT INTO play_history(track_id,track_name,artists,played_at) VALUES(?,?,?,?)",
    id, title, row[0], minutesAgo(age + j * (390 + i * 7)));
  if (i % 12 !== 7) run("INSERT INTO track_status VALUES(?,?,?)", id, Number(liked), minutesAgo(2));
  if (liked) run("INSERT INTO likes VALUES(?,?,?,?)", id, title, minutesAgo(age - 1), i % 4 ? "existing" : "jarvis");
}
run("INSERT INTO api_usage(provider,date,units_used) VALUES('spotify',?,34)", today);

const invitations = [
  ["Dinner in Newtown", "The usual crew", 1, "19:30", "Bella Brutta"],
  ["Family brunch", "Family", 3, "10:30", "The Grounds of Alexandria"],
  ["Padel after work", "Racquet club", 2, "18:00", "Sydney Olympic Park"],
  ["Coastal walk", "Weekend plans", 5, "08:00", "Bondi Beach"],
  ["Movie night", "The usual crew", 6, "20:15", "Event Cinemas"],
  ["Picnic by the harbour", "Family", 9, "12:00", "Barangaroo Reserve"],
  ["Coffee catch-up", "Friends", -2, "09:00", "Surry Hills"],
];
invitations.forEach(([title, chat, days, start_time, location], i) => {
  const id = plans.insertPlan(db, {
    title, start_time, location, date: dayKey(new Date(+now + days * 86400000)), date_certainty: "exact",
    plan_status: i < 2 ? "proposed" : "confirmed", source_chat_id: "chat-" + i, source_chat_name: chat,
    raised_at: minutesAgo(15 + i * 970), confidence: .95,
  }, new Date(minutesAgo(14 + i * 970)));
  if (i >= 2) plans.addStance(db, id, { stance: "committed", message_id: "reply-" + i, chat_id: "chat-" + i, ts: minutesAgo(90) }, now);
});
plans.setState(db, "last_poll_ok_at", minutesAgo(2));
plans.setState(db, "accounts", "3");
plans.setState(db, "last_batch_summary", "Checked 14 messages and found 2 plans");
const telegram = require("../dist/telegram/state");
telegram.setState(db, "last_poll_ok_at", minutesAgo(.2));
telegram.setState(db, "last_received_at", minutesAgo(6));
telegram.setState(db, "last_sent_at", minutesAgo(5));
require("../dist/hevy/store").saveWorkouts(db, ["Upper body", "Legs", "Pull"].map((title, i) => ({
  id: String(i), title, startedAt: minutesAgo(i * 2880 + 180), endedAt: minutesAgo(i * 2880 + 130), exercises: [],
})), now);

run("INSERT INTO api_usage(provider,date,units_used,cost_usd) VALUES('ai_gateway',?,37,3.42)", today);
for (const [feature, calls, cost] of [["plans", 17, 1.65], ["invoices", 10, 1.04], ["categorising", 8, .54], ["log", 2, .19]]) {
  run("INSERT INTO ai_usage_by_feature(feature,date,calls,cost_usd) VALUES(?,?,?,?)", feature, today, calls, cost);
}
["Checked tomorrow’s plans", "Read the garage status", "Summarised recent expenses", "Checked the kitchen lights"].forEach((summary, i) => {
  const id = "demo-call-" + i, age = 41 + i * 405;
  run(`INSERT INTO voice_calls(call_id,direction,started_at,ended_at,duration_s,cost_usd,ended_reason,summary)
       VALUES(?,?,?,?,?,?,'customer-ended-call',?)`, id, i === 2 ? "outbound" : "inbound", minutesAgo(age), minutesAgo(age - 1), 60, .21 + i * .04, summary);
  run("INSERT INTO voice_tool_calls(call_id,tool,status,duration_ms,ts) VALUES(?,?,'ok',?,?)",
    id, ["list_plans", "garage_status", "expenses", "get_lights"][i], 123 + 80 * i, minutesAgo(age));
});

const app = new Hono();
app.use("*", async (c, next) => {
  c.header("Cache-Control", "no-store");
  if (c.req.method !== "GET") return c.text("Read-only preview", 405);
  await next();
});
for (const [file, type] of [["dashboard.css", "text/css"], ["dashboard.js", "text/javascript"]]) {
  app.get("/assets/" + file, c => c.body(fs.readFileSync(path.join(__dirname, "../public", file)), 200, { "Content-Type": type }));
}

function render(c, page, group) {
  if (group) page = appendToPage(page, SettingsPanel({ group, back: c.req.path }));
  // Keep GET forms interactive. Stop writes and outbound links to real services.
  return c.html(page
    .replace(/(<a class="brand"[^>]*>.*?<\/a>)/, '$1<small class="muted" style="font-size:11px;white-space:nowrap">Demo</small>')
    .replace(/<form\b[^>]*method="post"[^>]*>[\s\S]*?<\/form>/gi, form =>
      form.replace(/<button\b/g, '<button disabled title="Read-only preview"'))
    .replace(/href="(?:https?:\/\/|\/dashboard|\/timeline|\/gym-challenge|\/[^"]+\/login)[^"]*"/g, 'aria-disabled="true" title="Unavailable in preview"'));
}

app.get("/phone", c => c.html(`<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Jarvis · Phone preview</title>
<style>
  * { box-sizing:border-box }
  body { margin:0; display:grid; place-content:center; height:100dvh; background:#191920; color:#bebec9; font:13px system-ui }
  header { display:flex; justify-content:space-between; margin-bottom:16px }
  a { color:#ccc2ff }
  iframe { display:block; border:0; width:390px; height:min(844px,100dvh - 96px); border-radius:26px; box-shadow:0 0 0 6px #34343e,0 20px 60px #0006 }
  @media(max-width:440px) { header { display:none } iframe { width:100vw; height:100dvh; border-radius:0; box-shadow:none } }
</style>
<header>Phone preview · 390 px <a href="/">Full width ↗</a></header>
<iframe src="/" title="Jarvis phone preview"></iframe></html>`));
app.get("/", c => render(c, overviewPage(buildOverview(ctx), now), "ai"));
app.get("/expenses", c => {
  const q = c.req.query();
  const filter = { month: q.month, q: q.q, sheet: q.sheet, category: q.category, source: q.source, showTests: q.tests === "1" };
  return render(c, expensesPage(buildExpenses(db, filter, now, true), filter, now));
});
app.get("/spotify", c => {
  const query = c.req.query();
  const vm = buildSpotify(ctx, Number(query.run), query);
  return render(c, spotifyPage(vm, now, { showRun: Boolean(query.run) }), "spotify");
});
app.get("/gmail", c => render(c, invoicesPage(buildGmail(ctx, { filter: c.req.query("result"), runId: Number(c.req.query("run")) }), now), "gmail"));
app.get("/plans", c => render(c, plansPage(buildPlans(ctx), now), "plans"));
app.get("/calls", c => render(c, voicePage(buildVoice(db, now, flags.voice), now), "voice"));
app.get("/home-assistant", c => render(c, homeSettingsPage(now, {})));
app.get("/jobs", c => {
  const jobs = buildJobs(db, registered, now);
  const job = jobs.find(j => j.name === c.req.query("job"))?.name;
  const all = c.req.query("all") === "1";
  const page = jobsPage({ jobs, job, all, ...buildRuns(db, { job, all }) }, now);
  const schedules = jobs.map(j => ({ name: j.name, expression: j.cron, defaultExpression: j.cron }));
  return render(c, appendToPage(page, JobSchedulesPanel({ jobs: schedules, back: "/jobs" })));
});

if (require.main === module) {
  serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 4179 }, () => console.log("Preview: http://localhost:4179/"));
}
module.exports = app;
