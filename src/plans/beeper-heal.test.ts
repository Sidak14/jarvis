import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { findBeeperCode, healBeeper, waitForBeeperCode, type HealDeps, type SetupState } from "./beeper-heal";
import { setEnvValue } from "./env-file";

const KEY = "AAAA BBBB CCCC DDDD EEEE FFFF";
const NEW_TOKEN = "new-token-1234567890";

/** A pretend Beeper Server. `state` is what it says at /v1/app/setup; the steps move it along. */
function fakeServer(opts: { state: SetupState; up?: boolean; acceptKey?: boolean; tokenRejected?: boolean }) {
  const calls: string[] = [];
  let state = opts.state;
  let up = opts.up ?? true;
  let polls = 0;
  const reply = (status: number, json: object = {}) => new Response(JSON.stringify(json), { status });
  const fetchFn = (async (url: string, init: RequestInit = {}) => {
    const p = new URL(url).pathname;
    const auth = (init.headers as Record<string, string>).Authorization;
    calls.push(`${init.method} ${p}${auth ? " (auth)" : ""}`);
    if (!up) throw new Error("connect ECONNREFUSED");
    if (p === "/v1/info") return reply(200, {});
    if (p === "/v1/app/setup" && init.method === "GET") {
      if (state === "needs-login") return auth ? reply(401) : reply(200, { state });
      if (!auth || opts.tokenRejected || (auth !== `Bearer ${NEW_TOKEN}` && auth !== "Bearer old-token-1234567890")) return reply(401);
      if (state === "initializing" && ++polls >= 2) state = "needs-verification";
      if (state === "needs-first-sync" && ++polls >= 2) state = "ready";
      return reply(200, { state });
    }
    if (p === "/v1/app/setup/start") return reply(200, { setupRequestID: "req1", signInMethods: ["email"] });
    if (p === "/v1/app/setup/email") return reply(200, {});
    if (p === "/v1/app/setup/response") {
      assert.equal(JSON.parse(String(init.body)).response, "667079");
      state = "initializing";
      return reply(200, { matrix: { userID: "@a:b", deviceID: "D", accessToken: NEW_TOKEN, homeserver: "h" }, session: { state } });
    }
    if (p === "/v1/app/setup/verification/recovery-key") {
      if (opts.acceptKey === false) return reply(400, { message: `bad key ${KEY}` });
      assert.equal(JSON.parse(String(init.body)).recoveryKey, KEY);
      state = "needs-first-sync";
      return reply(200, {});
    }
    if (p === "/v1/accounts") return reply(200, []);
    return reply(404);
  }) as unknown as typeof fetch;
  return { fetchFn, calls, bringUp: () => (up = true), get state() { return state; } };
}

function deps(server: ReturnType<typeof fakeServer>, over: Partial<HealDeps> = {}) {
  const saved: string[] = [];
  let restarts = 0;
  const d: HealDeps = {
    baseURL: "http://beeper.test",
    token: "old-token-1234567890",
    email: "me@example.com",
    recoveryKey: KEY,
    fetchFn: server.fetchFn,
    waitForCode: async () => "667079",
    saveToken: (t) => saved.push(t),
    restartServer: async () => { restarts++; server.bringUp(); },
    sleep: async () => {},
    now: (() => { let t = Date.parse("2026-12-10T00:00:00Z"); return () => new Date((t += 1000)); })(),
    log: () => {},
    ...over,
  };
  return { d, saved, restarts: () => restarts };
}

describe("repairing Beeper by signing in again", () => {
  it("signs in with the emailed code, verifies with the recovery key, waits for sync, keeps the new token", async () => {
    const server = fakeServer({ state: "needs-login" });
    const { d, saved } = deps(server);
    const result = await healBeeper(d);
    assert.equal(result.ok, true);
    assert.deepEqual(saved, [NEW_TOKEN]);
    assert.ok(server.calls.includes("POST /v1/app/setup/verification/recovery-key (auth)"));
    assert.equal(server.state, "ready");
  });

  it("only verifies (no new sign-in) when the saved token still works but the device is unverified", async () => {
    const server = fakeServer({ state: "needs-verification" });
    const { d, saved } = deps(server);
    assert.equal((await healBeeper(d)).ok, true);
    assert.ok(!server.calls.some((c) => c.includes("/setup/start")));
    assert.deepEqual(saved, []); // same token, nothing to save
  });

  it("restarts the Server first when it does not answer", async () => {
    const server = fakeServer({ state: "needs-login", up: false });
    const { d, restarts } = deps(server);
    assert.equal((await healBeeper(d)).ok, true);
    assert.equal(restarts(), 1);
  });

  it("gives up with the step named when the code never arrives, and does not keep a token", async () => {
    const server = fakeServer({ state: "needs-login" });
    const { d, saved } = deps(server, { waitForCode: async () => null });
    const result = await healBeeper(d);
    assert.deepEqual([result.ok, !result.ok && result.step], [false, "code"]);
    assert.deepEqual(saved, []);
  });

  it("never puts the recovery key or a token in the error", async () => {
    const server = fakeServer({ state: "needs-login", acceptKey: false });
    const { d } = deps(server);
    const result = await healBeeper(d);
    assert.equal(result.ok, false);
    assert.ok(!result.ok && result.step === "recovery key");
    assert.ok(!JSON.stringify(result).includes(KEY));
  });

  it("says so when Beeper is signed in but refuses the saved token (that needs an approval from me)", async () => {
    const server = fakeServer({ state: "ready", tokenRejected: true });
    const { d } = deps(server);
    const result = await healBeeper(d);
    assert.ok(!result.ok && result.step === "token");
  });
});

describe("finding the sign-in code in Gmail", () => {
  const SINCE = new Date("2026-12-10T10:00:00Z");
  const mail = (list: { id: string; subject: string; receivedAt: string }[]) => ({
    listMessageIds: async () => list.map((m) => m.id),
    getSubject: async (id: string) => list.find((m) => m.id === id)!,
  });

  it("takes the newest code that arrived after the request, and ignores older ones and other mail", async () => {
    const gmail = mail([
      { id: "old", subject: "Beeper code: 111 111", receivedAt: "2026-12-10T09:00:00Z" },
      { id: "promo", subject: "Beeper news", receivedAt: "2026-12-10T10:00:30Z" },
      { id: "a", subject: "Beeper code: 222 333", receivedAt: "2026-12-10T10:00:10Z" },
      { id: "b", subject: "Beeper code: 667 079", receivedAt: "2026-12-10T10:01:00Z" },
    ]);
    assert.equal(await findBeeperCode(gmail, SINCE), "667079");
  });

  it("returns null when only an old code is there", async () => {
    assert.equal(await findBeeperCode(mail([{ id: "old", subject: "Beeper code: 111 111", receivedAt: "2026-12-10T09:00:00Z" }]), SINCE), null);
  });

  it("keeps trying through a Gmail error, then gives up at the time limit", async () => {
    let tries = 0;
    const gmail = { listMessageIds: async () => { tries++; throw new Error("503"); }, getSubject: async () => ({ subject: "", receivedAt: "" }) };
    let t = 0;
    const code = await waitForBeeperCode(gmail, SINCE, async (ms) => { t += ms; }, () => new Date(t), 30_000);
    assert.equal(code, null);
    assert.ok(tries >= 4);
  });
});

describe("saving a value in .env", () => {
  it("replaces the line, keeps the others, and keeps the file private", () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "env-")), ".env");
    fs.writeFileSync(file, "A=1\nBEEPER_ACCESS_TOKEN=old\nB=2\n", { mode: 0o644 });
    setEnvValue(file, "BEEPER_ACCESS_TOKEN", "new");
    setEnvValue(file, "ADDED", "x");
    assert.equal(fs.readFileSync(file, "utf8"), "A=1\nBEEPER_ACCESS_TOKEN=new\nB=2\nADDED=x\n");
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  });
});
