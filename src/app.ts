import { createHash, timingSafeEqual } from "node:crypto";
import { Hono, type Context } from "hono";
import path from "node:path";
import { AUTH_TEST_PATH, createAuthTestRoutes } from "./auth-test/routes";
import { config, ROOT } from "./config";
import { db } from "./db";
import { isHomeNetworkRequest } from "./fridge/access";
import { gymRoutes } from "./gym/routes";
import { homeRoutes } from "./fridge/routes";
import { gmailRoutes } from "./gmail/routes";
import { mailer } from "./mail";
import { haWebhookRoutes } from "./jobs/voice";
import { voiceRoutes } from "./voice/routes";
import { journalApps } from "./journal";
import { calendarRoutes, plansRoutes } from "./plans/routes";
import { triggerJob } from "./runner";
import { spotifyRoutes } from "./spotify/routes";
import { timelineRoutes } from "./timeline/routes";
import { RIJUL_HOUSE_DIR, createHouseRoutes, createPublicHouseRoutes } from "./ui/house";
import { uiRoutes } from "./ui/routes";
import { getWebhook } from "./webhooks";

const sha256 = (s: string) => createHash("sha256").update(s).digest();
const secretHash = sha256(config.WEBHOOK_SECRET);

/** Constant-time check of "Authorization: Bearer <secret>". */
function isAuthorized(header: string | undefined): boolean {
  const match = /^Bearer (.+)$/.exec(header ?? "");
  const supplied = sha256(match ? match[1] : "");
  // Hashing first makes both buffers the same length, so timingSafeEqual is safe
  // and the secret's length isn't leaked through timing.
  const ok = timingSafeEqual(supplied, secretHash);
  return ok && match !== null;
}

export const app = new Hono();

// Minimal request log: method, path, status. Never headers, bodies or config.
app.use("*", async (c, next) => {
  await next();
  // The journal page keeps its secret in the address: never write it to the log.
  console.log(`[http] ${c.req.method} ${new URL(c.req.url).pathname.replace(/^(\/bypass\/journal\/)[^/]+/, "$1…")} ${c.res.status}`);
});

// Jarvis also listens on the home network (for the fridge). A device there can reach /dashboard and nothing else.
app.use("*", async (c, next) => {
  if (isHomeNetworkRequest(c) && !/^\/dashboard(\/|$)/.test(new URL(c.req.url).pathname)) return c.text("Forbidden", 403);
  await next();
});

// Public routes live under /bypass/<name>: one Cloudflare Access Bypass policy on /bypass/* covers all of them, so each one
// must do its own authentication (or be harmless). /webhook/* has its own bypass.

// Voice (Vapi calls these with its own bearer secret; see voice/routes.ts).
app.route("/webhook/ha", haWebhookRoutes);
app.route("/webhook/voice", voiceRoutes);
app.route("/bypass/voice", voiceRoutes);
app.route("/voice", voiceRoutes); // old address: remove once Vapi calls /bypass/voice

// The voice journal: the page (secret address) and the routes Vapi calls (see journal/routes.ts).
app.route("/bypass/journal", journalApps.page);
app.route("/bypass/journal-voice", journalApps.voice);

app.get("/bypass/health", (c) => c.json({ ok: true }));
app.get("/health", (c) => c.json({ ok: true })); // old address

if (config.AUTH_TEST_ENABLED) {
  app.route(AUTH_TEST_PATH, createAuthTestRoutes({
    databasePath: path.join(ROOT, "data", "auth-test.db"),
    mail: mailer,
    resetSecret: config.AUTH_TEST_RESET_SECRET,
  }));
}

// Spotify dashboard, login and manual run. Local-only (see spotify/routes.ts).
app.route("/spotify", spotifyRoutes);
app.route("/gmail", gmailRoutes);
app.route("/plans", plansRoutes);
app.route("/calendar", calendarRoutes);
// The December gym challenge, for friends: public without a login (see gym/routes.ts).
app.route("/bypass/gym-challenge", gymRoutes);
// Old address, so links friends already have still work.
app.get("/gym-challenge", (c) => c.redirect("/bypass/gym-challenge"));
app.get("/gym-challenge/", (c) => c.redirect("/bypass/gym-challenge"));
// The birthday photo timeline, for friends: behind its own shared password (media lives in data/timeline/).
app.route("/bypass/timeline", timelineRoutes);
app.get("/timeline", (c) => c.redirect("/bypass/timeline"));
// The home screen for the kitchen fridge (lights, garage, busy times). It checks who is asking itself (see fridge/access.ts).
app.route("/dashboard", homeRoutes);
app.get("/dashboard/", (c) => c.redirect("/dashboard"));
app.get("/fridge", (c) => c.redirect("/dashboard")); // its old address
// The 3D walk-through of the house (src/ui/house.ts).
app.route("/house", createHouseRoutes());
// The walk-through alone, with no login, for sharing.
app.route("/bypass/house", createPublicHouseRoutes());
app.route("/bypass/rijul-house", createPublicHouseRoutes(RIJUL_HOUSE_DIR, "/bypass/rijul-house"));
// Overview (/), /expenses, /jobs and the two dashboard asset files (src/ui/routes.ts).
app.route("/", uiRoutes);

const MAX_BODY_BYTES = 64 * 1024;

// /webhook/<name>, or /webhook/<name>/<who> (named "<name>/<who>", e.g. location/mom).
const webhookHandler = async (c: Context) => {
  if (!isAuthorized(c.req.header("Authorization"))) {
    return c.json({ error: "unauthorized" }, 401);
  }
  const who = c.req.param("who");
  const name = who ? `${c.req.param("name")}/${who}` : (c.req.param("name") as string);

  // A webhook that wants the request body (e.g. expenses) takes precedence over a job of the same name.
  const hook = getWebhook(name);
  if (hook) {
    const text = await c.req.text();
    if (Buffer.byteLength(text) > MAX_BODY_BYTES) return c.json({ error: "body too large" }, 413);
    // Not valid JSON is the handler's call: it may still want to keep the request.
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      body = undefined;
    }
    try {
      const result = await hook({ body, rawText: text, log: (m) => console.log(`[webhook:${name}] ${m}`) });
      return c.json(result.body, result.status);
    } catch (err) {
      console.error(`[webhook:${name}] failed:`, (err as Error).message);
      return c.json({ error: "internal error" }, 500);
    }
  }

  if (!triggerJob(name)) return c.json({ error: "unknown job" }, 404);
  return c.json({ ok: true, triggered: name }, 202);
};
app.post("/webhook/:name", webhookHandler);
app.post("/webhook/:name/:who", webhookHandler);
