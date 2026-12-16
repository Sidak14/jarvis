import assert from "node:assert/strict";
import { test } from "node:test";
import { Hono } from "hono";
import type { MailMessage } from "../mail/smtp";
import { AUTH_TEST_PATH, createAuthTestRoutes } from "./routes";

const adminSecret = "auth-test-admin-secret-for-this-test";
const admin = `Basic ${Buffer.from(`admin:${adminSecret}`).toString("base64")}`;
const origin = "https://jarvis.example.test";

function client(app: Hono) {
  const cookies = new Map<string, string>();
  return async (path: string, fields?: Record<string, string>, authorization?: string) => {
    const headers = new Headers({ Cookie: [...cookies.values()].join("; ") });
    if (authorization) headers.set("Authorization", authorization);
    const response = await app.request(origin + AUTH_TEST_PATH + path, {
      headers,
      ...(fields && { method: "POST", body: new URLSearchParams(fields) }),
    });
    for (const cookie of response.headers.getSetCookie()) {
      const pair = cookie.split(";")[0];
      cookies.set(pair.split("=")[0], pair);
    }
    return response;
  };
}

function hidden(body: string, name: string): string {
  const value = body.match(new RegExp(`name="${name}" value="([^"]+)"`))?.[1];
  assert.ok(value, `missing ${name} field`);
  return value;
}

async function signupFields(browser: ReturnType<typeof client>, route: string, email: string) {
  const response = await browser(route);
  assert.equal(response.status, 200);
  const body = await response.text();
  assert.doesNotMatch(body, /type="tel"/);
  assert.equal(body.includes('id="password"'), route === "/signup");
  const question = body.match(/What is (\d+) \+ (\d+)\?/);
  assert.ok(question);
  return {
    first_name: "Test", last_name: "Account", email, dob: "1993-05-04", display_name: "Test",
    city: "Sydney", csrf: hidden(body, "csrf"), challenge: hidden(body, "challenge"),
    captcha: String(Number(question[1]) + Number(question[2])),
  };
}

async function signIn(browser: ReturnType<typeof client>, email: string, password: string) {
  const page = await browser("/signin");
  const csrf = hidden(await page.text(), "csrf");
  return browser("/signin", { email, password, csrf });
}

test("test auth handles both signup flows and limits reset to an admin", async () => {
  const sent: MailMessage[] = [];
  let reject = true;
  const app = new Hono().route(AUTH_TEST_PATH, createAuthTestRoutes({
    databasePath: ":memory:", resetSecret: adminSecret,
    mail: async (message) => {
      if (reject) throw new Error("SMTP rejected the recipient");
      sent.push(message);
    },
  }));
  const ordinary = client(app);
  const generated = client(app);
  const resetter = client(app);
  assert.equal((await ordinary("")).headers.get("Location"), AUTH_TEST_PATH + "/signin");

  const email = "person@example.test";
  const password = "A chosen password";
  const fields = await signupFields(ordinary, "/signup", email);
  assert.equal((await ordinary("/signup", { ...fields, password, csrf: "wrong" })).status, 403);
  assert.equal((await ordinary("/signup", { ...fields, password, captcha: "99" })).status, 422);
  assert.equal((await ordinary("/signup", { ...fields, password })).status, 422);
  const fresh = await signupFields(ordinary, "/signup", email);
  assert.equal((await ordinary("/signup", { ...fresh, password })).status, 303);
  const duplicate = await signupFields(ordinary, "/signup", email.toUpperCase());
  assert.equal((await ordinary("/signup", { ...duplicate, password })).status, 409);
  assert.equal((await signIn(ordinary, email, "wrong pass")).status, 401);
  assert.equal((await signIn(ordinary, email, password)).status, 303);
  assert.match(await (await ordinary("/account")).text(), /Sydney/);

  const recipient = "Agent+Test@example.test";
  const emailFields = await signupFields(generated, "/signup-by-email", recipient);
  assert.equal((await generated("/signup-by-email", emailFields)).status, 502);
  assert.equal(sent.length, 0);
  reject = false;
  const retry = await signupFields(generated, "/signup-by-email", recipient);
  const success = await generated("/signup-by-email", retry);
  assert.equal(success.headers.get("Location"), AUTH_TEST_PATH + "/signin?created=email");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, recipient);
  const emailedPassword = sent[0].text.match(/Password: ([A-Za-z0-9_-]{24})/)?.[1];
  assert.ok(emailedPassword);
  assert.doesNotMatch(await success.text(), new RegExp(emailedPassword));
  assert.equal((await signIn(generated, recipient, emailedPassword)).status, 303);
  const account = await (await generated("/account")).text();
  assert.equal((await generated("/signout", { csrf: hidden(account, "csrf") })).status, 303);
  assert.equal((await generated("/account")).headers.get("Location"), AUTH_TEST_PATH + "/signin");
  assert.equal((await signIn(generated, recipient, emailedPassword)).status, 303);

  assert.equal((await ordinary("/reset")).status, 401);
  assert.equal((await ordinary("/reset", { csrf: fresh.csrf, confirmation: "RESET" })).status, 401);
  const reset = await resetter("/reset", undefined, admin);
  assert.equal(reset.status, 200);
  const csrf = hidden(await reset.text(), "csrf");
  assert.equal((await resetter("/reset", { csrf, confirmation: "no" }, admin)).status, 422);
  assert.equal((await resetter("/reset", { csrf, confirmation: "RESET" }, admin)).status, 303);
  for (const browser of [ordinary, generated]) {
    assert.equal((await browser("/account")).headers.get("Location"), AUTH_TEST_PATH + "/signin");
  }
  assert.equal((await signIn(ordinary, email, password)).status, 401);
  assert.equal((await signIn(generated, recipient, emailedPassword)).status, 401);
});

test("unconfigured SMTP and reset leave ordinary signup available", async () => {
  const app = new Hono().route(AUTH_TEST_PATH, createAuthTestRoutes({ databasePath: ":memory:", mail: null }));
  const browser = client(app);
  const email = "sample@example.test";
  const emailFields = await signupFields(browser, "/signup-by-email", email);
  assert.equal((await browser("/signup-by-email", emailFields)).status, 503);
  assert.equal((await browser("/reset", undefined, admin)).status, 404);
  const fields = await signupFields(browser, "/signup", email);
  assert.equal((await browser("/signup", { ...fields, password: "A chosen password" })).status, 303);
});

test("anyone can press the reset button, signed in or not, and it deletes every account", async () => {
  const app = new Hono().route(AUTH_TEST_PATH, createAuthTestRoutes({ databasePath: ":memory:", mail: async () => {} }));
  const owner = client(app);
  const stranger = client(app);
  const email = "someone@example.test";
  const fields = await signupFields(owner, "/signup", email);
  assert.equal((await owner("/signup", { ...fields, password: "A chosen password" })).status, 303);
  assert.equal((await signIn(owner, email, "A chosen password")).status, 303);

  const page = await stranger("/signin");
  const body = await page.text();
  assert.match(body, /Reset all test accounts/);
  assert.equal((await stranger("/reset-all", { csrf: "wrong" })).status, 403, "still needs the page's own token");
  const reset = await stranger("/reset-all", { csrf: hidden(body, "csrf") });
  assert.equal(reset.status, 303);
  assert.equal(reset.headers.get("Location"), AUTH_TEST_PATH + "/signin?reset=1");
  assert.equal((await signIn(stranger, email, "A chosen password")).status, 401, "the account is gone");
  assert.equal((await owner("/account")).headers.get("Location"), AUTH_TEST_PATH + "/signin", "and so is the old session");
});
