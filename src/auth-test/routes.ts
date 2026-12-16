import { createHash, randomBytes, randomInt, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import Database from "better-sqlite3";
import { Hono, type Context } from "hono";
import { basicAuth } from "hono/basic-auth";
import { bodyLimit } from "hono/body-limit";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { html } from "hono/html";
import { remoteAddress } from "../fridge/access";
import { isEmailAddress, type MailMessage } from "../mail/smtp";

export const AUTH_TEST_PATH = "/bypass/auth-test";
const FORM_COOKIE = "jarvis_auth_test_form";
const SESSION_COOKIE = "jarvis_auth_test_session";
const HOUR = 60 * 60 * 1000;
const SESSION_MS = 8 * HOUR;
const CAPTCHA_MS = 5 * 60 * 1000;
const token = () => randomBytes(24).toString("base64url");
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const derive = promisify(scrypt);
const fields = [
  { name: "first_name", label: "First name", type: "text", autocomplete: "given-name", required: true, max: 100 },
  { name: "last_name", label: "Last name", type: "text", autocomplete: "family-name", required: true, max: 100 },
  { name: "email", label: "Email", type: "email", autocomplete: "email", required: true, max: 254 },
  { name: "dob", label: "Date of birth", type: "date", autocomplete: "bday", required: true, max: 10 },
  { name: "display_name", label: "Display name (optional)", type: "text", autocomplete: "nickname", required: false, max: 100 },
  { name: "city", label: "City (optional)", type: "text", autocomplete: "address-level2", required: false, max: 100 },
] as const;
type Profile = Record<typeof fields[number]["name"], string>;
type Form = Record<string, string>;
type Html = ReturnType<typeof html>;

interface Options {
  databasePath: string;
  mail: ((m: MailMessage) => Promise<void>) | null;
  resetSecret?: string;
}

function openStore(filename: string): Database.Database {
  if (filename !== ":memory:") {
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    fs.closeSync(fs.openSync(filename, "a", 0o600));
    fs.chmodSync(filename, 0o600);
  }
  const db = new Database(filename);
  db.pragma("foreign_keys = ON");
  db.exec(`
    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      first_name TEXT NOT NULL,
      last_name TEXT NOT NULL,
      dob TEXT NOT NULL,
      display_name TEXT NOT NULL,
      city TEXT NOT NULL,
      salt BLOB NOT NULL,
      password_hash BLOB NOT NULL,
      pending_since INTEGER
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      expires INTEGER NOT NULL
    );
  `);
  return db;
}

function cookieOptions(c: Context) {
  const host = new URL(c.req.url).hostname;
  return {
    path: AUTH_TEST_PATH,
    httpOnly: true,
    sameSite: "Strict" as const,
    secure: host !== "localhost" && host !== "127.0.0.1" && host !== "[::1]",
  };
}

function formCookie(c: Context): string | undefined {
  const value = getCookie(c, FORM_COOKIE);
  return value && /^[A-Za-z0-9_-]{32}$/.test(value) ? value : undefined;
}

function formToken(c: Context): string {
  const existing = formCookie(c) ?? (c.get("authTestFormToken") as string | undefined);
  if (existing) return existing;
  const value = token();
  c.set("authTestFormToken", value); // one new token per request, however many forms the page has
  setCookie(c, FORM_COOKIE, value, cookieOptions(c));
  return value;
}

const csrf = (value: string) => html`<input type="hidden" name="csrf" value="${value}">`;

function page(c: Context, title: string, content: Html, status: 200 | 401 | 409 | 422 | 429 | 502 | 503 = 200) {
  return c.html(html`<!doctype html>
    <html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${title} · Jarvis Auth Test</title></head>
    <body><nav aria-label="Test flows">
      <a href="${AUTH_TEST_PATH}/signup">Sign up</a> ·
      <a href="${AUTH_TEST_PATH}/signup-by-email">Sign up by email</a> ·
      <a href="${AUTH_TEST_PATH}/signin">Sign in</a>
    </nav><main><h1>${title}</h1>${content}</main>
    <footer><form method="post" action="${AUTH_TEST_PATH}/reset-all">${csrf(formToken(c))}
      <button type="submit">Reset all test accounts</button></form></footer></body></html>`, status);
}

const errorMessage = (message: string) => message ? html`<p role="alert">${message}</p>` : "";
const today = () => new Date().toISOString().slice(0, 10);
const action = (generated: boolean) => generated ? "/signup-by-email" : "/signup";

function passwordInput(newPassword: boolean) {
  return html`<p><label for="password">Password</label><br>
    <input id="password" name="password" type="password" required maxlength="128"
      autocomplete="${newPassword ? "new-password" : "current-password"}" minlength="${newPassword ? 8 : 1}"></p>`;
}

function signInPage(c: Context, email = "", message = "", status: 200 | 401 = 200) {
  const notice = c.req.query("created");
  return page(c, "Sign in", html`
    ${c.req.query("reset") === "1" ? html`<p role="status">All test accounts were deleted.</p>` : ""}
    ${notice === "email" ? html`<p role="status">Account created. Check your email for your password.</p>` : ""}
    ${notice === "password" ? html`<p role="status">Account created. You can now sign in.</p>` : ""}
    ${errorMessage(message)}
    <form method="post" action="${AUTH_TEST_PATH}/signin">
      ${csrf(formToken(c))}
      <p><label for="email">Email</label><br><input id="email" name="email" type="email" autocomplete="username"
          value="${email}" maxlength="254" required></p>
      ${passwordInput(false)}
      <button type="submit">Sign in</button>
    </form>`, status);
}

function profileError(profile: Profile) {
  for (const { name, label, required, max } of fields) {
    if (required && !profile[name]) return `${label} is required.`;
    if (profile[name].length > max) return `${label} is too long.`;
  }
  if (!isEmailAddress(profile.email)) return "Enter a valid email address.";
  const dob = new Date(profile.dob);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(profile.dob) || !Number.isFinite(dob.getTime())
    || dob.toISOString().slice(0, 10) !== profile.dob || profile.dob < "0001-01-01"
    || profile.dob > today()) return "Enter a valid date of birth.";
  return "";
}

export function createAuthTestRoutes(options: Options) {
  const routes = new Hono();
  let database: Database.Database | undefined;
  const store = () => database ??= openStore(options.databasePath);
  const challenges = new Map<string, { form: string; answer: string; expires: number }>();
  const attempts = new Map<string, { count: number; expires: number }>();

  function underLimit(key: string, limit: number, window: number) {
    const now = Date.now();
    for (const [k, entry] of attempts) if (entry.expires <= now) attempts.delete(k);
    const entry = attempts.get(key);
    if (entry) return ++entry.count <= limit;
    if (attempts.size >= 2_000) return false;
    attempts.set(key, { count: 1, expires: now + window });
    return true;
  }

  function signupPage(c: Context, generated: boolean, values: Partial<Profile> = {}, message = "",
    status: 200 | 409 | 422 | 429 | 502 | 503 = 200) {
    const form = formToken(c);
    const now = Date.now();
    for (const [id, ticket] of challenges) if (ticket.expires <= now) challenges.delete(id);
    if (challenges.size >= 2_000) challenges.delete(challenges.keys().next().value!);
    const left = randomInt(2, 10);
    const right = randomInt(2, 10);
    const challenge = token();
    challenges.set(challenge, { form, answer: String(left + right), expires: now + CAPTCHA_MS });

    return page(c, generated ? "Sign up by email" : "Sign up", html`
      <p>Use synthetic profile details for this test.</p>
      ${generated ? html`<p>We’ll send a generated password to the email address you enter.</p>` : ""}
      ${generated && !options.mail && !message ? html`<p role="status">SMTP is not configured.</p>` : ""}
      ${errorMessage(message)}
      <form method="post" action="${AUTH_TEST_PATH}${action(generated)}">
        ${csrf(form)}
        ${fields.map(({ name, label, type, autocomplete, required, max }) => html`
          <p><label for="${name}">${label}</label><br>
            <input id="${name}" name="${name}" type="${type}" value="${values[name] ?? ""}"
              autocomplete="${autocomplete}" maxlength="${max}" ${required ? html`required` : ""}
              ${type === "date" ? html`max="${today()}"` : ""}></p>`)}
        ${generated ? "" : passwordInput(true)}
        <input type="hidden" name="challenge" value="${challenge}">
        <p><label for="captcha">CAPTCHA · What is ${left} + ${right}?</label><br>
          <input id="captcha" name="captcha" inputmode="numeric" autocomplete="off" required></p>
        <button type="submit">Create account</button>
      </form>`, status);
  }

  async function readForm(c: Context): Promise<Form | Response> {
    const site = c.req.header("sec-fetch-site");
    if (site && site !== "same-origin" && site !== "none") return c.text("Cross-origin form submission.", 403);
    const ip = c.req.header("cf-connecting-ip") || remoteAddress(c) || "local";
    if (!underLimit(`client:${ip}`, 60, 60_000)) return c.text("Too many requests. Try again shortly.", 429);
    if (c.req.header("content-type")?.split(";")[0] !== "application/x-www-form-urlencoded") {
      return c.text("Expected a URL-encoded form.", 415);
    }
    const params = new URLSearchParams(await c.req.text());
    const form = Object.fromEntries(params);
    if (!form.csrf || form.csrf !== formCookie(c)) return c.text("Open the form again and retry.", 403);
    return form;
  }

  async function signup(c: Context, generated: boolean) {
    const form = await readForm(c);
    if (form instanceof Response) return form;
    const profile = Object.fromEntries(fields.map(({ name }) => [name, (form[name] ?? "").trim()])) as Profile;
    const ticket = challenges.get(form.challenge);
    if (!ticket || ticket.form !== form.csrf) {
      return signupPage(c, generated, profile, "Open a fresh CAPTCHA and try again.", 422);
    }
    challenges.delete(form.challenge);
    if (ticket.expires <= Date.now() || ticket.answer !== form.captcha?.trim()) {
      return signupPage(c, generated, profile, "The CAPTCHA was incorrect or expired. Try the new question.", 422);
    }
    const validation = profileError(profile);
    if (validation) return signupPage(c, generated, profile, validation, 422);
    const password = generated ? randomBytes(18).toString("base64url") : (form.password ?? "");
    if (password.length < 8 || password.length > 128) {
      return signupPage(c, generated, profile, "Use a password between 8 and 128 characters.", 422);
    }
    const mail = options.mail;
    if (generated && !mail) return signupPage(c, generated, profile, "SMTP is not configured.", 503);

    const db = store();
    const recipient = profile.email;
    const email = recipient.toLowerCase();
    // An interrupted SMTP request can leave a reservation. Expire it after the SMTP exchange's timeout.
    db.prepare("DELETE FROM accounts WHERE email = ? AND pending_since < ?").run(email, Date.now() - 10 * 60_000);
    if (db.prepare("SELECT 1 FROM accounts WHERE email = ?").get(email)) {
      return signupPage(c, generated, profile, "An account already exists or is being created for this email.", 409);
    }
    if (generated && !underLimit("smtp", 20, 5 * 60_000)) {
      return signupPage(c, generated, profile, "Email signup is temporarily rate limited. Try again in a few minutes.", 429);
    }

    const id = randomUUID();
    const salt = randomBytes(16);
    const hash = await derive(password, salt, 64) as Buffer;
    const reservation = db.prepare(`
      INSERT INTO accounts (id, email, first_name, last_name, dob, display_name, city, salt, password_hash, pending_since)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(email) DO NOTHING
    `).run(id, email, profile.first_name, profile.last_name, profile.dob, profile.display_name,
      profile.city, salt, hash, generated ? Date.now() : null);
    if (!reservation.changes) {
      return signupPage(c, generated, profile, "An account already exists or is being created for this email.", 409);
    }

    if (generated && mail) {
      try {
        await mail({
          to: recipient,
          subject: "Your Jarvis test account password",
          text: `Your test account is ready.\n\nEmail: ${recipient}\nPassword: ${password}\n\nUse these credentials on the Jarvis test sign-in page.`,
        });
      } catch {
        db.prepare("DELETE FROM accounts WHERE id = ?").run(id);
        return signupPage(c, generated, profile, "The email could not be sent. Try again.", 502);
      }
      if (!db.prepare("UPDATE accounts SET pending_since = NULL WHERE id = ?").run(id).changes) {
        return signupPage(c, generated, profile, "The test accounts were reset. Sign up again.", 409);
      }
    }
    return c.redirect(`${AUTH_TEST_PATH}/signin?created=${generated ? "email" : "password"}`, 303);
  }

  routes.use("*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "no-referrer");
    c.header("Content-Security-Policy", "default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
    await next();
  });
  routes.use("*", bodyLimit({ maxSize: 16_384 }));
  routes.get("/", (c) => c.redirect(`${AUTH_TEST_PATH}/signin`));
  for (const generated of [false, true]) {
    routes.get(action(generated), (c) => signupPage(c, generated));
    routes.post(action(generated), (c) => signup(c, generated));
  }
  routes.get("/signin", (c) => signInPage(c));
  routes.post("/signin", async (c) => {
    const form = await readForm(c);
    if (form instanceof Response) return form;
    const email = form.email?.trim().toLowerCase() ?? "";
    const password = form.password ?? "";
    const db = store();
    const account = db.prepare("SELECT id, salt, password_hash FROM accounts WHERE email = ? AND pending_since IS NULL")
      .get(email) as { id: string; salt: Buffer; password_hash: Buffer } | undefined;
    if (password.length < 8 || password.length > 128) {
      return signInPage(c, email, "Email or password is incorrect.", 401);
    }
    const digest = await derive(password, account?.salt ?? Buffer.alloc(16), 64) as Buffer;
    if (!account || !timingSafeEqual(account.password_hash, digest)) {
      return signInPage(c, email, "Email or password is incorrect.", 401);
    }
    const value = token();
    db.prepare("DELETE FROM sessions WHERE expires <= ? OR token_hash = ?")
      .run(Date.now(), sha256(getCookie(c, SESSION_COOKIE) ?? ""));
    const inserted = db.prepare(`
      INSERT INTO sessions (token_hash, account_id, expires)
      SELECT ?, id, ? FROM accounts WHERE id = ?
    `).run(sha256(value), Date.now() + SESSION_MS, account.id);
    if (!inserted.changes) return signInPage(c, email, "Email or password is incorrect.", 401);
    setCookie(c, SESSION_COOKIE, value, { ...cookieOptions(c), maxAge: SESSION_MS / 1000 });
    return c.redirect(`${AUTH_TEST_PATH}/account`, 303);
  });

  routes.get("/account", (c) => {
    const session = getCookie(c, SESSION_COOKIE);
    if (!session) return c.redirect(`${AUTH_TEST_PATH}/signin`);
    const profile = store().prepare(`
      SELECT first_name, last_name, email, dob, display_name, city
      FROM accounts JOIN sessions ON accounts.id = sessions.account_id
      WHERE token_hash = ? AND expires > ?
    `).get(sha256(session), Date.now()) as Profile | undefined;
    if (!profile) return c.redirect(`${AUTH_TEST_PATH}/signin`);
    return page(c, "Your test account", html`
      <p role="status">Signed in as ${profile.email}.</p>
      <dl>${fields.filter(({ name }) => profile[name]).map(({ name, label }) =>
        html`<dt>${label}</dt><dd>${profile[name]}</dd>`)}</dl>
      <form method="post" action="${AUTH_TEST_PATH}/signout">
        ${csrf(formToken(c))}<button type="submit">Sign out</button>
      </form>`);
  });
  // The reset button on every page: anyone can press it, signed in or not (this is a throwaway test flow).
  routes.post("/reset-all", async (c) => {
    const form = await readForm(c);
    if (form instanceof Response) return form;
    store().prepare("DELETE FROM sessions").run();
    store().prepare("DELETE FROM accounts").run();
    challenges.clear();
    deleteCookie(c, SESSION_COOKIE, cookieOptions(c));
    return c.redirect(`${AUTH_TEST_PATH}/signin?reset=1`, 303);
  });
  routes.post("/signout", async (c) => {
    const form = await readForm(c);
    if (form instanceof Response) return form;
    const session = getCookie(c, SESSION_COOKIE);
    if (session) store().prepare("DELETE FROM sessions WHERE token_hash = ?").run(sha256(session));
    deleteCookie(c, SESSION_COOKIE, cookieOptions(c));
    return c.redirect(`${AUTH_TEST_PATH}/signin`, 303);
  });

  if (options.resetSecret) {
    const admin = basicAuth({ username: "admin", password: options.resetSecret, realm: "Jarvis auth test reset" });
    routes.get("/reset", admin, (c) => page(c, "Reset all test accounts", html`
      ${c.req.query("done") === "1" ? html`<p role="status">All test accounts and sessions were deleted.</p>` : ""}
      <form method="post" action="${AUTH_TEST_PATH}/reset">
        ${csrf(formToken(c))}
        <p><label for="confirmation">Type RESET to confirm</label><br>
          <input id="confirmation" name="confirmation" autocomplete="off" required></p>
        <button type="submit">Reset all test accounts</button>
      </form>`));
    routes.post("/reset", admin, async (c) => {
      const form = await readForm(c);
      if (form instanceof Response) return form;
      if (form.confirmation !== "RESET") return c.text("Type RESET to confirm.", 422);
      store().prepare("DELETE FROM accounts").run();
      challenges.clear();
      return c.redirect(`${AUTH_TEST_PATH}/reset?done=1`, 303);
    });
  }
  return routes;
}
