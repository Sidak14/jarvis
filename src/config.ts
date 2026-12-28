import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";

export const ROOT = path.resolve(__dirname, "..");
// Listens on this Ubuntu machine AND the home network, so the fridge can open http://<this Ubuntu machine>:8080/dashboard without Cloudflare.
// A device on the home network can reach ONLY /dashboard (app.ts refuses everything else); the router must not forward port 8080.
export const HOST = "0.0.0.0";

const envPath = path.join(ROOT, ".env");
if (fs.existsSync(envPath)) {
  process.loadEnvFile(envPath);
}

const schema = z.object({
  WEBHOOK_SECRET: z.string().min(16, "must be at least 16 characters"),
  PORT: z.coerce.number().int().min(1).max(65535).default(8080),
  DB_PATH: z.string().min(1).default(path.join(ROOT, "data", "jarvis.db")),
  // Public hostname of the Cloudflare tunnel (used to accept dashboard requests from it).
  PUBLIC_HOST: z.string().min(1).default("jarvis.gurveerkhalsa.com"),

  // Temporary agent test flow. Reset is unavailable without a separate admin credential.
  AUTH_TEST_ENABLED: z.enum(["true", "false"]).default("true").transform((v) => v === "true"),
  AUTH_TEST_RESET_SECRET: z.string().min(32).optional(),

  // Shared password for the photo timeline (/bypass/timeline). Without it the page is off (404).
  TIMELINE_PASSWORD: z.string().min(8, "must be at least 8 characters").optional(),

  // Spotify. Optional so the server still starts before you add them;
  // the spotify-likes job reports a clear error until they are set.
  SPOTIFY_CLIENT_ID: z.string().min(1).optional(),
  SPOTIFY_CLIENT_SECRET: z.string().min(1).optional(),
  // Where Spotify sends the browser after login. Must match one registered in the Spotify
  // dashboard exactly, and end in /spotify/callback.
  // Default: https://<PUBLIC_HOST>/spotify/callback, so login works from any device.
  SPOTIFY_REDIRECT_URI: z
    .url()
    .refine((u) => new URL(u).pathname === "/spotify/callback", "must end with /spotify/callback")
    .optional(),
  // Gmail (read-only) for expenses from invoice emails. Optional until set up.
  GMAIL_CLIENT_ID: z.string().min(1).optional(),
  GMAIL_CLIENT_SECRET: z.string().min(1).optional(),
  // Where Google sends the browser after login; must be registered in Google Cloud exactly.
  // Default: https://<PUBLIC_HOST>/gmail/callback
  GMAIL_REDIRECT_URI: z
    .url()
    .refine((u) => new URL(u).pathname === "/gmail/callback", "must end with /gmail/callback")
    .optional(),
  // Safe by default: log what would be added, write no expenses.
  GMAIL_DRY_RUN: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
  // Vercel AI Gateway key, used to read invoice emails with an LLM.
  AI_GATEWAY_API_KEY: z.string().min(1).optional(),

  // Telegram bot (chat interface). Optional: without both, messages wait in the outbox.
  TELEGRAM_BOT_TOKEN: z.string().min(20).optional(),
  // Only this Telegram user is ever answered. Unset: /start replies with your id once.
  TELEGRAM_OWNER_ID: z.coerce.number().int().positive().optional(),
  // Off until you have received the test message and say so.
  TELEGRAM_QUESTIONS_ENABLED: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  // Set to 7 while the Google OAuth app is in "Testing" (Google expires the login then), so an
  // alert warns before it does. Leave unset once the app is in production.
  GMAIL_CONSENT_DAYS: z.coerce.number().int().positive().optional(),

  // Plans: Beeper Desktop's local API (read-only) + Google Calendar. Optional until set up.
  BEEPER_ACCESS_TOKEN: z.string().min(10).optional(),
  // Lets Jarvis sign the Beeper Server back in by itself if it gets signed out (see plans/beeper-heal.ts). The code is read from
  // Gmail; the recovery key verifies the Server as a trusted device. Both optional: without them Jarvis only tells me.
  BEEPER_EMAIL: z.email().optional(),
  BEEPER_RECOVERY_KEY: z.string().min(20).optional(),
  BEEPER_BASE_URL: z.url().default("http://127.0.0.1:23373"),
  // Safe by default: read, detect and write plans.md, but never touch the calendar or send pings.
  PLANS_DRY_RUN: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
  // Read every chat instead of only the allowlist (DMs still go through the cheap prefilter).
  PLANS_ALL_CHATS: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  // For testing: on the very first start, also read the last 7 days of allowlisted chats.
  PLANS_BACKFILL: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  // Where Google sends the browser after the Calendar login (registered in Google Cloud).
  // Default: https://<PUBLIC_HOST>/calendar/callback. Uses the same client id/secret as Gmail.
  CALENDAR_REDIRECT_URI: z
    .url()
    .refine((u) => new URL(u).pathname === "/calendar/callback", "must end with /calendar/callback")
    .optional(),

  // Email sent as you (scans from the printer). A Google "app password" (Google Account > Security > 2-Step Verification > App passwords),
  // not your normal password. Without both, "email this scan" says it isn't set up.
  MAIL_USER: z.string().min(3).optional(),
  MAIL_APP_PASSWORD: z.string().min(8).optional(),
  MAIL_HOST: z.string().min(1).default("smtp.gmail.com"),
  MAIL_PORT: z.coerce.number().int().positive().default(465),
  // The Brother printer/scanner on the home network (192.168.4.24). Without it, print and scan are off (Telegram and /dashboard/print).
  PRINTER_HOST: z.string().min(1).optional(),
  // Where the monthly backup is also saved: a synced folder, so a copy leaves this computer. On a Mac the default is iCloud Drive/Jarvis
  // Backups. On Linux there is no default: point it at a folder synced to the cloud (for example an rclone-mounted Google Drive folder).
  BACKUP_DIR: z.string().min(1).optional(),
  // Home Assistant (local, on this Ubuntu machine). Optional: without a token the fridge page cannot show or switch lights.
  HA_URL: z.url().default("http://127.0.0.1:8123"),
  HA_TOKEN: z.string().min(1).optional(),
  // The home screen (/dashboard, the kitchen fridge). Who may open it through the Cloudflare tunnel: the emails Cloudflare Access
  // logged in (comma separated). Anyone on the home network can open it directly, with no login (see src/fridge/access.ts). Unset = tunnel logins are refused.
  DASHBOARD_EMAILS: z
    .string()
    .default("")
    .transform((v) => v.split(",").map((e) => e.trim().toLowerCase()).filter(Boolean)),

  // This computer's screen in the browser (VNC through its own Cloudflare Access hostname; linux/README.md). Set = a "Server screen" link in the nav.
  SCREEN_URL: z.url({ protocol: /^https$/ }).optional(),
  // The page behind it (src/screen/): its port on this computer, and the Access team and application (AUD tag) whose login it accepts.
  SCREEN_PORT: z.coerce.number().int().min(1).max(65535).default(6080),
  SCREEN_ACCESS_TEAM: z.string().regex(/^[a-z0-9-]+\.cloudflareaccess\.com$/).optional(),
  SCREEN_ACCESS_AUD: z.string().regex(/^[0-9a-f]{64}$/).optional(),

  // The iCloud login and its Python (pyicloud), for Find My (tools/icloud/, src/location/findmy.ts). Missing folder = Find My is off.
  ICLOUD_DIR: z.string().min(1).default(path.join(os.homedir(), ".local", "opt", "pyicloud")),
  // This computer's Chrome (Claude extension, signed in to Facebook) for Marketplace searches: its deviceId in Claude in Chrome. Empty = off.
  BROWSER_DEVICE_ID: z.string().uuid().optional(),

  // The assistant's engine: "sdk" = Claude Code (Agent SDK) on this computer's Claude login; "gateway" = the old loop through the AI Gateway.
  ASSISTANT_ENGINE: z.enum(["sdk", "gateway"]).default("sdk"),
  /** A Claude Code model name or alias (sonnet, opus, haiku). */
  ASSISTANT_MODEL: z.string().min(1).default("sonnet"),
  /** The model on phone calls, where speed counts. Default: the same as ASSISTANT_MODEL. */
  ASSISTANT_VOICE_MODEL: z.string().min(1).optional(),
  /** Shell, files and web for the assistant: at once on Telegram, after the passphrase on a call. */
  ASSISTANT_SHELL: z.enum(["true", "false"]).default("true").transform((v) => v === "true"),

  // Voice: phone calls with Jarvis through Vapi + Twilio (see README "Voice"). Everything here is optional until you set it up.
  VOICE_ENABLED: z.enum(["true", "false"]).default("true").transform((v) => v === "true"),
  /** Google Maps (Geocoding API) key: finds the real address of a place I name. Without it addresses are saved as typed, unverified. */
  GOOGLE_MAPS_API_KEY: z.string().min(10).optional(),
  VAPI_API_KEY: z.string().min(10).optional(),
  VAPI_PHONE_NUMBER_ID: z.string().min(10).optional(),
  /** Vapi sends this as "Authorization: Bearer <secret>" to the voice routes. At least 32 characters. */
  VAPI_WEBHOOK_SECRET: z.string().min(32, "must be at least 32 characters").optional(),
  /** Optional: id of a Bearer-token credential made in the Vapi dashboard. Without it the secret is sent as a header Vapi stores. */
  VAPI_CREDENTIAL_ID: z.string().min(5).optional(),
  /** The voice journal: the secret in its page address (at least 32 characters). */
  JOURNAL_TOKEN: z.string().min(32, "must be at least 32 characters").optional(),
  /** ElevenLabs: the journal page's speech-to-text and voice. Server only; the browser never sees it. */
  ELEVENLABS_API_KEY: z.string().min(10).optional(),
  ELEVENLABS_VOICE_ID: z.string().min(5).default("JBFqnCBsd6RMkjVDRZzb"),
  ELEVENLABS_MODEL: z.string().min(3).default("eleven_flash_v2_5"),
  /** Journal talks as Gurveer five years on. Set JOURNAL_FUTURE_SELF=false to get plain Jarvis back. */
  JOURNAL_FUTURE_SELF: z.enum(["true", "false"]).default("true").transform((v) => v === "true"),
  /** My phone number, E.164 (+614...). The only number Jarvis will talk to (and call). */
  OWNER_PHONE: z.string().regex(/^\+\d{8,15}$/, "must look like +61405123456").optional(),
  /** The words that unlock opening the garage by voice ("open sesame"). Plain text; without it voice can never open the door. */
  VOICE_OPEN_PHRASE: z.string().min(3).optional(),
  VOICE_MONTHLY_CAP_USD: z.coerce.number().positive().default(10),
  /** dry = the voice tools say what they would do to Home Assistant but change nothing. */
  VOICE_HA_WRITES: z.enum(["dry", "live"]).default("dry"),
  /** The path Vapi calls: /bypass/voice (the /bypass/* policy) or /webhook/voice (the webhook bypass). */
  VOICE_PATH_PREFIX: z.string().regex(/^\/[a-z/]+$/).default("/webhook/voice"),

  // Google Sheets for expenses. Optional: without them expenses are stored and the sync waits.
  GOOGLE_SHEET_ID: z.string().min(1).optional(),
  // Path to the service account's JSON key (outside git, chmod 600).
  GOOGLE_SERVICE_ACCOUNT_FILE: z.string().min(1).optional().transform((v) => (v ? path.resolve(ROOT, v) : v)),
  GOOGLE_SHEET_TAB: z.string().min(1).default("Sheet1"),
  // Safe by default: log what would be liked, but don't like anything.
  SPOTIFY_DRY_RUN: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  // Print only which keys are wrong and why. Never echo the values.
  for (const issue of parsed.error.issues) {
    console.error(`config error: ${issue.path.join(".") || "(root)"}: ${issue.message}`);
  }
  process.exit(1);
}

export const config = {
  ...parsed.data,
  SPOTIFY_REDIRECT_URI:
    parsed.data.SPOTIFY_REDIRECT_URI ?? `https://${parsed.data.PUBLIC_HOST}/spotify/callback`,
  GMAIL_REDIRECT_URI:
    parsed.data.GMAIL_REDIRECT_URI ?? `https://${parsed.data.PUBLIC_HOST}/gmail/callback`,
  CALENDAR_REDIRECT_URI:
    parsed.data.CALENDAR_REDIRECT_URI ?? `https://${parsed.data.PUBLIC_HOST}/calendar/callback`,
};

/** Safe-to-log view of the config: secrets are masked. */
export function redactedConfig(): Record<string, string | number | boolean | undefined> {
  return {
    ...config,
    WEBHOOK_SECRET: "***",
    AUTH_TEST_RESET_SECRET: config.AUTH_TEST_RESET_SECRET ? "***" : undefined,
    SPOTIFY_CLIENT_ID: config.SPOTIFY_CLIENT_ID ? "***" : undefined,
    SPOTIFY_CLIENT_SECRET: config.SPOTIFY_CLIENT_SECRET ? "***" : undefined,
    GOOGLE_SHEET_ID: config.GOOGLE_SHEET_ID ? "***" : undefined,
    GMAIL_CLIENT_ID: config.GMAIL_CLIENT_ID ? "***" : undefined,
    GMAIL_CLIENT_SECRET: config.GMAIL_CLIENT_SECRET ? "***" : undefined,
    AI_GATEWAY_API_KEY: config.AI_GATEWAY_API_KEY ? "***" : undefined,
    BEEPER_ACCESS_TOKEN: config.BEEPER_ACCESS_TOKEN ? "***" : undefined,
    BEEPER_EMAIL: config.BEEPER_EMAIL ? "***" : undefined,
    BEEPER_RECOVERY_KEY: config.BEEPER_RECOVERY_KEY ? "***" : undefined,
    TELEGRAM_BOT_TOKEN: config.TELEGRAM_BOT_TOKEN ? "***" : undefined,
    TELEGRAM_OWNER_ID: config.TELEGRAM_OWNER_ID ? "***" : undefined,
    HA_TOKEN: config.HA_TOKEN ? "***" : undefined,
    JOURNAL_TOKEN: config.JOURNAL_TOKEN ? "***" : undefined,
    ELEVENLABS_API_KEY: config.ELEVENLABS_API_KEY ? "***" : undefined,
    MAIL_APP_PASSWORD: config.MAIL_APP_PASSWORD ? "***" : undefined,
    VAPI_API_KEY: config.VAPI_API_KEY ? "***" : undefined,
    VAPI_WEBHOOK_SECRET: config.VAPI_WEBHOOK_SECRET ? "***" : undefined,
    VAPI_CREDENTIAL_ID: config.VAPI_CREDENTIAL_ID ? "***" : undefined,
    OWNER_PHONE: config.OWNER_PHONE ? "***" : undefined,
    GOOGLE_MAPS_API_KEY: config.GOOGLE_MAPS_API_KEY ? "***" : undefined,
    VOICE_OPEN_PHRASE: config.VOICE_OPEN_PHRASE ? "***" : undefined,
    TIMELINE_PASSWORD: config.TIMELINE_PASSWORD ? "***" : undefined,
    DASHBOARD_EMAILS: config.DASHBOARD_EMAILS.length ? `${config.DASHBOARD_EMAILS.length} email(s)` : "none",
  };
}
