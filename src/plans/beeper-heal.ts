import type { GmailClient } from "../gmail/client";

// Gets Beeper Server working again by itself when it has been signed out (it happened on 27 Nov, and the sign-in seems to last about
// two weeks). The steps are the same ones done by hand:
//   1. sign in with the email address: Beeper emails a code, which is read from Gmail (it is in the subject line)
//   2. verify the Server as a trusted device with the recovery key
//   3. wait for the first sync, then keep the new token
// It only talks to Beeper Server on this Ubuntu machine (127.0.0.1) and to Gmail (read-only). The code, recovery key and tokens are never
// logged and never end up in an error message.

export type SetupState = "needs-login" | "initializing" | "needs-cross-signing-setup" | "needs-verification" | "needs-secrets" | "needs-first-sync" | "ready";

export interface HealDeps {
  baseURL: string;
  /** The token in use now (may be wrong or missing). */
  token: string | undefined;
  email: string;
  recoveryKey: string;
  fetchFn: typeof fetch;
  /** Waits for the sign-in code Beeper emailed after `since`; null if none arrived in time. */
  waitForCode(since: Date): Promise<string | null>;
  /** Keep the new token (the real one writes .env and switches Jarvis over to it). */
  saveToken(token: string): void;
  /** Restart the Server if it does not answer (the real one asks systemd to). */
  restartServer(): Promise<void>;
  sleep(ms: number): Promise<void>;
  now(): Date;
  log(message: string): void;
}

export type HealResult = { ok: true; did: string } | { ok: false; step: string; error: string };

class Stop extends Error {
  constructor(readonly step: string, message: string) {
    super(message);
  }
}

const STATE_WAIT_MS = 4 * 60_000; // verification + first sync took about a minute last time
const POLL_MS = 5_000;

export async function healBeeper(deps: HealDeps): Promise<HealResult> {
  const { baseURL, fetchFn, log } = deps;
  // Anything secret is removed from messages that leave this file.
  const scrub = (text: string) => [deps.recoveryKey, deps.token].reduce<string>((t, secret) => (secret ? t.split(secret).join("***") : t), text).slice(0, 200);

  async function api(method: "GET" | "POST", path: string, opts: { token?: string; body?: unknown } = {}): Promise<{ status: number; json: any }> {
    const res = await fetchFn(`${baseURL}${path}`, {
      method,
      headers: { "Content-Type": "application/json", ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}) },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      signal: AbortSignal.timeout(30_000),
    });
    return { status: res.status, json: await res.json().catch(() => ({})) };
  }

  const reachable = async (): Promise<boolean> => {
    try {
      return (await api("GET", "/v1/info")).status === 200;
    } catch {
      return false;
    }
  };

  /** The setup state with this token (or none). null = refused (401). */
  const stateWith = async (token?: string): Promise<SetupState | null> => {
    const res = await api("GET", "/v1/app/setup", { token });
    return res.status === 200 ? (res.json.state as SetupState) : null;
  };

  try {
    // 0. Is the Server up at all?
    if (!(await reachable())) {
      log("Beeper Server does not answer: restarting it");
      await deps.restartServer().catch(() => {});
      let up = false;
      for (let i = 0; i < 18 && !up; i++) {
        await deps.sleep(5_000);
        up = await reachable();
      }
      if (!up) throw new Stop("server", "Beeper Server does not answer, even after a restart");
    }

    // 1. Where do things stand?
    let token = deps.token;
    let state = token ? await stateWith(token) : null;
    if (state === null) {
      const anonymous = await stateWith(undefined); // answers only while signed out
      if (anonymous === null) throw new Stop("token", "Beeper is signed in but rejects the saved token, and that needs an approval in the Beeper app");
      state = anonymous;
    }

    // 2. Signed out: sign in with the emailed code.
    if (state === "needs-login") {
      log("Beeper Server is signed out: signing in with the emailed code");
      const requestedAt = deps.now();
      const start = await api("POST", "/v1/app/setup/start");
      if (start.status !== 200) throw new Stop("sign-in", `could not start sign-in (HTTP ${start.status})`);
      const id = start.json.setupRequestID as string;
      const email = await api("POST", "/v1/app/setup/email", { body: { setupRequestID: id, email: deps.email } });
      if (email.status !== 200) throw new Stop("sign-in", `Beeper would not send a code (HTTP ${email.status})`);
      const code = await deps.waitForCode(requestedAt);
      if (!code) throw new Stop("code", "the sign-in code did not arrive in Gmail in time");
      const response = await api("POST", "/v1/app/setup/response", { body: { setupRequestID: id, response: code } });
      const newToken = response.json?.matrix?.accessToken as string | undefined;
      if (response.status !== 200 || !newToken) throw new Stop("sign-in", `Beeper did not accept the code (HTTP ${response.status})`);
      token = newToken;
      state = (response.json.session?.state as SetupState | undefined) ?? "initializing";
    }

    // 3. Verify and sync until ready.
    let sentKey = false;
    const deadline = deps.now().getTime() + STATE_WAIT_MS;
    for (;;) {
      if (state === "ready") break;
      if (state === "needs-cross-signing-setup") throw new Stop("verify", "Beeper wants to set up encryption from scratch, which needs you");
      if ((state === "needs-verification" || state === "needs-secrets") && !sentKey) {
        log("verifying the Server with the recovery key");
        const res = await api("POST", "/v1/app/setup/verification/recovery-key", { token, body: { recoveryKey: deps.recoveryKey } });
        if (res.status !== 200) throw new Stop("recovery key", `Beeper did not accept the recovery key (HTTP ${res.status})`);
        sentKey = true;
      } else if (deps.now().getTime() > deadline) {
        throw new Stop("sync", `the Server stayed at "${state}" for ${STATE_WAIT_MS / 60_000} minutes`);
      } else {
        await deps.sleep(POLL_MS);
      }
      state = await stateWith(token);
      if (state === null) throw new Stop("token", "the Server stopped accepting the new token");
    }

    // 4. Prove the token can read, then keep it.
    const accounts = await api("GET", "/v1/accounts", { token });
    if (accounts.status !== 200) throw new Stop("check", `the Server is ready but cannot list accounts (HTTP ${accounts.status})`);
    if (token !== deps.token) deps.saveToken(token as string);
    return { ok: true, did: token !== deps.token ? "signed in again and saved a new token" : "the Server was already signed in and ready" };
  } catch (err) {
    if (err instanceof Stop) return { ok: false, step: err.step, error: scrub(err.message) };
    return { ok: false, step: "unexpected", error: scrub((err as Error).message) };
  }
}

// ---- the sign-in code, from Gmail

const CODE_SUBJECT = /code:?\s*(\d{3})\s?(\d{3})/i; // "Beeper code: 667 079"
const BEEPER_QUERY = "from:noreply@beeper.com newer_than:1h";

/** The newest sign-in code that arrived at or after `since` (a little slack for clock differences), or null. Reads subjects only. */
export async function findBeeperCode(gmail: Pick<GmailClient, "listMessageIds" | "getSubject">, since: Date): Promise<string | null> {
  const ids = await gmail.listMessageIds(BEEPER_QUERY, 5);
  let best: { code: string; at: number } | null = null;
  for (const id of ids) {
    const { subject, receivedAt } = await gmail.getSubject(id);
    const match = CODE_SUBJECT.exec(subject);
    const at = Date.parse(receivedAt);
    if (match && at >= since.getTime() - 30_000 && (!best || at > best.at)) best = { code: match[1] + match[2], at };
  }
  return best?.code ?? null;
}

/** Look for the code every few seconds for up to two minutes. */
export async function waitForBeeperCode(
  gmail: Pick<GmailClient, "listMessageIds" | "getSubject">,
  since: Date,
  sleep: (ms: number) => Promise<void>,
  now: () => Date,
  timeoutMs = 120_000,
): Promise<string | null> {
  const end = now().getTime() + timeoutMs;
  while (now().getTime() < end) {
    try {
      const code = await findBeeperCode(gmail, since);
      if (code) return code;
    } catch {
      // Gmail hiccup: try again until the time is up
    }
    await sleep(6_000);
  }
  return null;
}
