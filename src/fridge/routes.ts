import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono, type Context } from "hono";
import { config, ROOT } from "../config";
import { db } from "../db";
import { currentDriving, currentLocation, PEOPLE } from "../location/store";
import { sharedAcQueue } from "./ac-shared";
import type { AcQueue } from "./ac-queue";
import { calendarAuth } from "../plans/index";
import { createCalendarClient } from "../plans/calendar";
import { checkAccess, dashboardLogin, type AccessDeps } from "./access";
import { parseAcCommand } from "./ac";
import type { GarageAction } from "./garage";
import { CAMERAS, cameraById } from "./cameras";
import { printService } from "../print";
import { mailer } from "../mail";
import { isEmailAddress } from "../mail/smtp";
import { telegramApi } from "../telegram";
import { MAX_COPIES } from "../print/parse";
import { haClient, type HaClient } from "./ha";
import { ALL_LIGHTS, LIGHTS, lightById } from "./lights";
import type { PrintService } from "../print/service";
import { describeOutcome, problemText } from "../print/telegram";
import { acPage, camerasPage, homePage, lightsPage, printPage, tvPage, vacuumPage } from "./page";
import { isDriveCommand, isVacuumAction, isVacuumSetting, vacuumById, vacuumClient, VacuumError, type VacuumClient } from "./vacuum";
import { isTvKey } from "./tv";
import { weatherFeed, type Forecast } from "./weather";
import { weekBusy, type DayBusy } from "./week";

// The home screen, /dashboard: where people are, the lights, and the garage door.
// Made for the kitchen fridge (a Samsung Family Hub) but it works on any screen. Who may open it: see access.ts.
// Everything here is private and live: never cached, never framed, never leaks a referrer.

export interface Person {
  name: string;
  /** "Home" | "Work" | "Gym" | "Out", or null when not known yet */
  where: string | null;
}

export interface HomeDeps {
  access: AccessDeps;
  /** Without one the lights and the garage can't be read or switched (the page says so). */
  ha: HaClient | null;
  /** Air conditioner changes are queued (merged, and sent one at a time with a gap). Without one they are sent at once. */
  acQueue?: AcQueue | null;
  people: () => Person[];
  weather?: () => Promise<Forecast>;
  /** The next 7 days of busy times, or an error message for the page. */
  week: () => Promise<DayBusy[]>;
  /** The printer and scanner, and how a finished scan reaches the owner (Telegram). Without it the Print page says it isn't set up. */
  print?: { service: PrintService; sendScan: (pdf: Buffer, name: string, caption: string) => Promise<void>; sendEmail?: (to: string, pdf: Buffer, name: string, how: string) => Promise<void> } | null;
  publicDir?: string;
  /** The Roborock vacuums. Without it the Vacuum page says they aren't set up. */
  vacuums?: VacuumClient | null;
}

const JS = "text/javascript; charset=utf-8";
const ASSETS: Record<string, string> = {
  "fridge.css": "text/css; charset=utf-8",
  "home-common.js": JS,
  "sky.js": JS,
  "moon.js": JS,
  "weather-art.js": JS,
  "weather.js": JS,
  "home.js": JS,
  "lights.js": JS,
  "tv.js": JS,
  "cameras.js": JS,
  "ac.js": JS,
  "print.js": JS,
  "vacuum.js": JS,
};

/** A camera picture is kept this long, so a few screens watching do not each ask the camera. */
const SNAPSHOT_MS = 1500;
/** The cameras send 3072x2048, which is 24 MB each once unpacked by the browser: far more than the page shows. */
const SNAPSHOT_SIZES = { small: { width: 960, height: 640 }, big: { width: 1920, height: 1280 } };

export function createHomeApp(deps: HomeDeps): Hono {
  const app = new Hono();
  const publicDir = deps.publicDir ?? path.join(ROOT, "public");

  app.use("*", dashboardLogin(deps.access));
  app.use("*", async (c, next) => {
    await next();
    c.header("Cache-Control", "no-store");
    c.header("X-Frame-Options", "DENY");
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "no-referrer");
    c.header("Content-Security-Policy", "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  });

  // The page's own requests carry this header; a form on another site can't add it, which closes cross-site posts.
  const fromOurPage = (c: Context): boolean => c.req.header("x-fridge") === "1";

  app.get("/", (c) => c.html(homePage()));
  app.get("/lights", (c) => c.html(lightsPage()));
  app.get("/tv", (c) => c.html(tvPage()));
  app.get("/cameras", (c) => c.html(camerasPage()));
  app.get("/ac", (c) => c.html(acPage()));
  app.get("/print", (c) => c.html(printPage()));
  app.get("/vacuum", (c) => c.html(vacuumPage()));

  app.get("/assets/:file", (c) => {
    const name = c.req.param("file");
    const type = ASSETS[name];
    const file = path.join(publicDir, name);
    if (!type || !fs.existsSync(file)) return c.text("Not found", 404);
    c.header("Content-Type", type);
    c.header("Cache-Control", "private, max-age=300"); // the page links ?v=<version>, so a change is picked up
    return c.body(fs.readFileSync(file, "utf8"));
  });

  app.get("/api/weather", async (c) => {
    const forecast = await deps.weather?.().catch(() => null);
    return forecast ? c.json(forecast) : c.json({ error: "Forecast unavailable" }, 503);
  });

  // Lights, garage and people: polled every few seconds.
  app.get("/api/state", async (c) => {
    const people = deps.people();
    if (!deps.ha) return c.json({ people, error: "Home Assistant isn't set up" });
    const ha = deps.ha;
    const [lights, garage] = await Promise.all([
      ha.states(LIGHTS.map((l) => l.entity)).then((s) => LIGHTS.map((l) => ({ id: l.id, name: l.name, icon: l.icon, state: s[l.entity] ?? "unavailable" }))).catch(() => null),
      ha.garage().catch(() => null),
    ]);
    return c.json({ people, lights, garage, error: lights === null && garage === null ? "Home Assistant isn't answering" : undefined });
  });

  // Every light, for the Lights page. A locked light is listed but can't be switched.
  app.get("/api/lights", async (c) => {
    if (!deps.ha) return c.json({ error: "Home Assistant isn't set up" });
    try {
      const states = await deps.ha.states(ALL_LIGHTS.map((l) => l.entity));
      return c.json({ lights: ALL_LIGHTS.map((l) => ({ id: l.id, name: l.name, icon: l.icon, locked: l.locked === true, state: l.locked ? "locked" : (states[l.entity] ?? "unavailable") })) });
    } catch {
      return c.json({ error: "Home Assistant isn't answering" });
    }
  });

  // Busy times: from Google Calendar, so slower and changes rarely.
  app.get("/api/week", async (c) => {
    try {
      return c.json({ days: await deps.week() });
    } catch (err) {
      return c.json({ error: (err as Error).message }, 502);
    }
  });

  // The body says on or off (not "toggle"), so a double tap can't flip it twice.
  app.post("/api/lights/:id", async (c) => {
    if (!fromOurPage(c)) return c.json({ error: "bad request" }, 403);
    const light = lightById(c.req.param("id"));
    if (!light) return c.json({ error: "unknown light" }, 404);
    if (light.locked) return c.json({ error: `${light.name} is locked: switching it on trips the main circuit` }, 403);
    const body = (await c.req.json().catch(() => null)) as { on?: unknown } | null;
    if (typeof body?.on !== "boolean") return c.json({ error: "bad request" }, 400);
    if (!deps.ha) return c.json({ error: "Home Assistant isn't set up" }, 503);
    try {
      await deps.ha.setSwitch(light.entity, body.on);
    } catch (err) {
      console.error(`[home] could not switch ${light.id}:`, (err as Error).message);
      return c.json({ error: "Home Assistant isn't answering" }, 502);
    }
    console.log(`[home] ${light.name} -> ${body.on ? "on" : "off"} (${checkAccess(c, deps.access).verdict})`);
    return c.json({ ok: true });
  });

  app.post("/api/garage", async (c) => {
    if (!fromOurPage(c)) return c.json({ error: "bad request" }, 403);
    const body = (await c.req.json().catch(() => null)) as { action?: unknown } | null;
    if (body?.action !== "open" && body?.action !== "close") return c.json({ error: "bad request" }, 400);
    if (!deps.ha) return c.json({ error: "Home Assistant isn't set up" }, 503);
    try {
      // If the sensor or the opener can't be read, don't press: Home Assistant would ignore it and nothing would happen.
      const garage = await deps.ha.garage();
      if (garage.state === "unavailable" || !garage.opener) return c.json({ error: "The garage door is unreadable right now" }, 409);
      await deps.ha.pressGarage(body.action as GarageAction);
    } catch (err) {
      console.error("[home] could not press the garage:", (err as Error).message);
      return c.json({ error: "Home Assistant isn't answering" }, 502);
    }
    const who = checkAccess(c, deps.access);
    console.log(`[home] garage ${body.action} (${who.verdict}${who.email ? ` ${who.email}` : ""})`);
    return c.json({ ok: true });
  });

  // The TV: its state, one remote key, or an input. Keys are names from tv.ts, never codes from the page.
  app.get("/api/tv", async (c) => {
    if (!deps.ha) return c.json({ error: "Home Assistant isn't set up" });
    try {
      return c.json({ tv: await deps.ha.tv() });
    } catch {
      return c.json({ error: "Home Assistant isn't answering" });
    }
  });
  app.post("/api/tv", async (c) => {
    if (!fromOurPage(c)) return c.json({ error: "bad request" }, 403);
    const body = (await c.req.json().catch(() => null)) as { key?: unknown; source?: unknown } | null;
    if (!deps.ha) return c.json({ error: "Home Assistant isn't set up" }, 503);
    try {
      if (isTvKey(body?.key)) await deps.ha.tvKey(body!.key);
      else if (typeof body?.source === "string") {
        if (!(await deps.ha.tvSource(body.source))) return c.json({ error: "the TV has no such input" }, 400);
      } else return c.json({ error: "bad request" }, 400);
    } catch (err) {
      console.error("[home] TV command failed:", (err as Error).message);
      return c.json({ error: "The TV didn't answer" }, 502);
    }
    return c.json({ ok: true });
  });

  // The air conditioner: its state, or one checked command (power, mode, fan, target, a zone). Nothing else gets through.
  app.get("/api/ac", async (c) => {
    if (!deps.ha) return c.json({ error: "Home Assistant isn't set up" });
    try {
      const ac = await deps.ha.ac();
      const q = deps.acQueue;
      const s = q?.status();
      return c.json({ ac: q ? q.overlay(ac) : ac, ...(s && s.pending.length ? { applying: { count: s.pending.length, seconds: s.etaSeconds } } : {}) });
    } catch {
      return c.json({ error: "Home Assistant isn't answering" });
    }
  });
  app.post("/api/ac", async (c) => {
    if (!fromOurPage(c)) return c.json({ error: "bad request" }, 403);
    const cmd = parseAcCommand(await c.req.json().catch(() => null));
    if (!cmd) return c.json({ error: "bad request" }, 400);
    if (!deps.ha) return c.json({ error: "Home Assistant isn't set up" }, 503);
    const who = checkAccess(c, deps.access);
    if (deps.acQueue) {
      const s = deps.acQueue.enqueue(cmd);
      console.log(`[home] AC ${JSON.stringify(cmd)} queued, ${s.pending.length} waiting (${who.verdict}${who.email ? ` ${who.email}` : ""})`);
      return c.json({ ok: true, queued: s.pending.length, seconds: s.etaSeconds });
    }
    try {
      await deps.ha.acSet(cmd);
    } catch (err) {
      console.error("[home] AC command failed:", (err as Error).message);
      return c.json({ error: "The air conditioner didn't answer" }, 502);
    }
    console.log(`[home] AC ${JSON.stringify(cmd)} (${who.verdict}${who.email ? ` ${who.email}` : ""})`);
    return c.json({ ok: true });
  });

  // Print and scan. A file is uploaded from the page, saved for the length of the job, and deleted.
  const MAX_UPLOAD = 25 * 1024 * 1024;
  app.get("/api/print", (c) => c.json({ on: Boolean(deps.print), jobs: deps.print ? deps.print.service.jobs() : [] }));
  app.post("/api/print", async (c) => {
    if (!fromOurPage(c)) return c.json({ error: "bad request" }, 403);
    if (!deps.print) return c.json({ error: "Printing isn't set up (PRINTER_HOST)" }, 503);
    if (Number(c.req.header("content-length") ?? 0) > MAX_UPLOAD) return c.json({ error: "That file is over 25 MB." }, 413);
    const form = await c.req.parseBody().catch(() => null);
    const file = form?.file;
    if (!form || typeof file === "string" || !file || typeof (file as File).arrayBuffer !== "function") return c.json({ error: "Choose a file first." }, 400);
    const copies = Math.round(Number(form.copies));
    const color = form.color === "color" || form.color === "mono" ? form.color : "auto";
    if (!Number.isInteger(copies) || copies < 1 || copies > MAX_COPIES) return c.json({ error: `Copies must be 1 to ${MAX_COPIES}.` }, 400);
    const name = String((file as File).name || "upload").replace(/[^\w .()+-]/g, "_").slice(0, 80);
    const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-upload-")), "file");
    try {
      const bytes = Buffer.from(await (file as File).arrayBuffer());
      if (bytes.length > MAX_UPLOAD) return c.json({ error: "That file is over 25 MB." }, 413);
      fs.writeFileSync(tmp, bytes);
      // Into the queue and back at once: the page shows how it is going (GET /api/print), and can queue more.
      const ahead = deps.print.service.jobs().filter((j) => j.state === "waiting" || j.state === "preparing" || j.state === "printing").length;
      const job = deps.print.service.submit(tmp, name, { copies, color, duplex: form.sides !== "single" });
      const who = checkAccess(c, deps.access);
      console.log(`[home] print queued: ${name}, ${copies} cop${copies === 1 ? "y" : "ies"} (${who.verdict}${who.email ? ` ${who.email}` : ""}), ${ahead} ahead`);
      return c.json({ ok: true, id: job.id, ahead, message: ahead ? `Added to the queue: ${name} (${ahead} ahead of it).` : `Printing ${name}.` });
    } catch (err) {
      console.error("[home] print failed:", (err as Error).message);
      return c.json({ error: problemText(err) }, 502);
    } finally {
      fs.rmSync(path.dirname(tmp), { recursive: true, force: true });
    }
  });
  app.post("/api/scan", async (c) => {
    if (!fromOurPage(c)) return c.json({ error: "bad request" }, 403);
    if (!deps.print) return c.json({ error: "Scanning isn't set up (PRINTER_HOST)" }, 503);
    const body = (await c.req.json().catch(() => null)) as { color?: unknown; duplex?: unknown } | null;
    const color = body?.color !== false;
    const duplex = body?.duplex === true;
    // An email address means "email it there instead of Telegram". Checked first, so a wrong address doesn't waste a scan.
    const to = typeof (body as { email?: unknown } | null)?.email === "string" ? ((body as { email: string }).email).trim() : "";
    if (to && !isEmailAddress(to)) return c.json({ error: "That doesn't look like an email address." }, 400);
    if (to && !deps.print.sendEmail) return c.json({ error: "Email isn't set up (MAIL_USER and MAIL_APP_PASSWORD in .env)." }, 503);
    try {
      const out = await deps.print.service.scan({ color, duplex });
      const how = `from the ${out.source === "Feeder" ? "document feeder" : "glass"}, ${color ? "colour" : "black and white"}`;
      if (to) await deps.print.sendEmail!(to, out.pdf, out.name, how);
      else await deps.print.sendScan(out.pdf, out.name, `Scanned ${how}.`);
      const who = checkAccess(c, deps.access);
      console.log(`[home] scan (${who.verdict}${who.email ? ` ${who.email}` : ""}): ${out.name}`);
      return c.json({ ok: true, message: to ? `Scanned and emailed ${out.name} to ${to}.` : `Scanned. ${out.name} is on its way to your Telegram.` });
    } catch (err) {
      console.error("[home] scan failed:", (err as Error).message);
      return c.json({ error: problemText(err) }, 502);
    }
  });

  // Camera pictures, proxied so the Home Assistant token never reaches the screen.
  const pictures = new Map<string, { at: number; type: string; body: ArrayBuffer }>();
  app.get("/api/camera/:id", async (c) => {
    const camera = cameraById(c.req.param("id"));
    if (!camera) return c.json({ error: "unknown camera" }, 404);
    if (!deps.ha) return c.json({ error: "Home Assistant isn't set up" }, 503);
    const size = c.req.query("size") === "big" ? "big" : "small";
    const key = `${camera.id}:${size}`;
    let picture = pictures.get(key);
    if (!picture || Date.now() - picture.at > SNAPSHOT_MS) {
      try {
        picture = { at: Date.now(), ...(await deps.ha.snapshot(camera.entity, SNAPSHOT_SIZES[size])) };
        pictures.set(key, picture);
      } catch {
        if (!picture) return c.json({ error: "Camera isn't answering" }, 502);
      }
    }
    return new Response(picture.body, { headers: { "Content-Type": picture.type, "Cache-Control": "no-store" } });
  });
  app.get("/api/cameras", (c) => c.json({ cameras: CAMERAS.map((cam) => ({ id: cam.id, name: cam.name })) }));

  // The vacuums: their state and rooms, one checked command, and the map picture. Robots, actions and settings are names
  // from vacuum.ts; rooms are numbers that must be on that robot's map. The page never sees an entity id or the token.
  app.get("/api/vacuums", async (c) => {
    const v = deps.vacuums;
    if (!v) return c.json({ error: "The vacuums aren't set up" });
    try {
      const list = await v.list();
      const rooms = await Promise.all(list.map((i) => v.rooms(i.id).catch(() => [])));
      return c.json({ vacuums: list.map((i, k) => ({ ...i, rooms: rooms[k] })) });
    } catch {
      return c.json({ error: "Home Assistant isn't answering" });
    }
  });
  app.post("/api/vacuum/:id", async (c) => {
    if (!fromOurPage(c)) return c.json({ error: "bad request" }, 403);
    const robot = vacuumById(c.req.param("id"));
    if (!robot) return c.json({ error: "unknown vacuum" }, 404);
    const b = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    const v = deps.vacuums;
    if (!b || typeof b !== "object") return c.json({ error: "bad request" }, 400);
    if (!v) return c.json({ error: "The vacuums aren't set up" }, 503);
    let run: (() => Promise<void>) | null = null;
    if (isVacuumAction(b.action)) run = () => v.action(robot.id, b.action as never);
    else if (Array.isArray(b.rooms) && b.rooms.length > 0 && b.rooms.length <= 30 && b.rooms.every((r) => Number.isInteger(r))) {
      const repeat = Number.isInteger(b.repeat) ? (b.repeat as number) : 1;
      run = () => v.cleanRooms(robot.id, b.rooms as number[], repeat);
    } else if (typeof b.fan === "string" && b.fan.length < 40) run = () => v.setFanSpeed(robot.id, b.fan as string);
    else if (isVacuumSetting(b.setting) && typeof b.value === "string" && b.value.length < 40) run = () => v.setSetting(robot.id, b.setting as never, b.value as string);
    else if (typeof b.routine === "string" && /^[a-z0-9_]{1,60}$/.test(b.routine)) run = () => v.runRoutine(robot.id, b.routine as string);
    else if (typeof b.dnd === "boolean") run = () => v.setDoNotDisturb(robot.id, b.dnd as boolean);
    else if (isDriveCommand(b.drive)) {
      const ms = typeof b.ms === "number" && Number.isFinite(b.ms) ? b.ms : 600;
      run = () => v.drive(robot.id, b.drive as never, ms);
    }
    if (!run) return c.json({ error: "bad request" }, 400);
    try {
      await run();
    } catch (err) {
      if (err instanceof VacuumError) return c.json({ error: err.message }, 400);
      console.error(`[home] vacuum ${robot.id} command failed:`, (err as Error).message);
      return c.json({ error: `The ${robot.name} didn't answer` }, 502);
    }
    if (!isDriveCommand(b.drive) || b.drive === "start" || b.drive === "end") console.log(`[home] vacuum ${robot.id} ${JSON.stringify(b).slice(0, 120)}`);
    return c.json({ ok: true });
  });
  const maps = new Map<string, { at: number; type: string; body: ArrayBuffer }>();
  app.get("/api/vacuum/:id/map", async (c) => {
    const robot = vacuumById(c.req.param("id"));
    if (!robot) return c.json({ error: "unknown vacuum" }, 404);
    if (!deps.vacuums) return c.json({ error: "The vacuums aren't set up" }, 503);
    let pic = maps.get(robot.id);
    if (!pic || Date.now() - pic.at > 4000) {
      try {
        const got = await deps.vacuums.map(robot.id);
        if (!got) return c.json({ error: "no map yet" }, 404);
        pic = { at: Date.now(), ...got };
        maps.set(robot.id, pic);
      } catch {
        if (!pic) return c.json({ error: "Map isn't available" }, 502);
      }
    }
    return new Response(pic.body, { headers: { "Content-Type": pic.type, "Cache-Control": "no-store" } });
  });

  return app;
}

// ---- the real one
const WEEK_CACHE_MS = 5 * 60_000;
let weekCache: { at: number; days: DayBusy[] } | null = null;

// Scans go to the owner on Telegram, so printing and scanning from the page need the bot and the printer both.
const scanTarget = ((): { service: NonNullable<typeof printService>; send: (pdf: Buffer, name: string, caption: string) => Promise<void> } | null => {
  const api = telegramApi, owner = config.TELEGRAM_OWNER_ID, service = printService;
  if (!api || owner === undefined || !service) return null;
  return { service, send: async (pdf, name, caption) => void (await api.sendDocument(owner, pdf, name, caption)) };
})();

export const homeRoutes = createHomeApp({
  weather: weatherFeed(),
  access: {
    localHosts: [`127.0.0.1:${config.PORT}`, `localhost:${config.PORT}`],
    publicHost: config.PUBLIC_HOST,
    emails: config.DASHBOARD_EMAILS,
    log: (m) => console.log(`[home] ${m}`),
  },
  ha: config.HA_TOKEN ? haClient(config.HA_URL, config.HA_TOKEN) : null,
  vacuums: config.HA_TOKEN ? vacuumClient(config.HA_URL, config.HA_TOKEN) : null,
  acQueue: sharedAcQueue,
  print: scanTarget
    ? {
        service: scanTarget.service,
        sendScan: scanTarget.send,
        sendEmail: mailer
          ? async (to, pdf, name, how) =>
              mailer!({ to, subject: `Scan ${name.replace(/^scan-|\.pdf$/g, "")}`, text: `Scanned ${how} on the Brother printer. The PDF is attached.`, attachment: { filename: name, data: pdf, contentType: "application/pdf" } })
          : undefined,
      }
    : null,
  people: () =>
    PEOPLE.map(({ key, name }) => {
      const now = currentLocation(db, key);
      // Away from home, work and the gym: "Driving" only while the phone says it is connected to CarPlay, otherwise just "Out".
      return { name, where: now ? (now.place === "Other" ? (currentDriving(db, key)?.driving ? "Driving" : "Out") : now.place) : null };
    }),
  async week() {
    if (weekCache && Date.now() - weekCache.at < WEEK_CACHE_MS) return weekCache.days;
    if (!calendarAuth.isConnected()) throw new Error("Google Calendar isn't connected");
    const now = new Date();
    const end = new Date(now.getTime() + 8 * 86_400_000);
    const spans = await createCalendarClient(calendarAuth).overlapping(new Date(now.getTime() - 86_400_000).toISOString(), end.toISOString());
    weekCache = { at: Date.now(), days: weekBusy(spans, now) };
    return weekCache.days;
  },
});
