import { createPublicKey, verify, type JsonWebKey } from "node:crypto";

// Checks the login Cloudflare Access signs onto every request (Cf-Access-Jwt-Assertion). The screen has no password of its own, so here the
// signature is really verified: if the Access application were ever removed, or something on this computer asked directly, there is no screen.

export type CheckLogin = (token: string | undefined) => Promise<boolean>;
type Key = JsonWebKey & { kid?: string };

export function accessChecker(opts: { team: string; aud: string; fetchKeys?: () => Promise<Key[]>; now?: () => number }): CheckLogin {
  const issuer = `https://${opts.team}`;
  const now = opts.now ?? Date.now;
  const fetchKeys =
    opts.fetchKeys ??
    (async () => {
      const res = await fetch(`${issuer}/cdn-cgi/access/certs`, { signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error(`Cloudflare answered ${res.status}`);
      return ((await res.json()) as { keys: Key[] }).keys;
    });
  let keys: Key[] = [];
  let fetchedAt = -Infinity;

  async function keyFor(kid: string): Promise<Key | undefined> {
    const age = now() - fetchedAt;
    // Cloudflare changes its keys every few weeks. An unknown one asks again, at most once a minute.
    if (age > 6 * 3_600_000 || (!keys.some((k) => k.kid === kid) && age > 60_000)) {
      keys = await fetchKeys();
      fetchedAt = now();
    }
    return keys.find((k) => k.kid === kid);
  }

  return async (token) => {
    try {
      const [head, body, sig, extra] = (token ?? "").split(".");
      if (!head || !body || !sig || extra !== undefined) return false;
      const json = (s: string) => JSON.parse(Buffer.from(s, "base64url").toString("utf8")) as Record<string, unknown>;
      const { alg, kid } = json(head);
      if (alg !== "RS256" || typeof kid !== "string") return false;
      const key = await keyFor(kid);
      if (!key) return false;
      if (!verify("RSA-SHA256", Buffer.from(`${head}.${body}`), createPublicKey({ key, format: "jwk" }), Buffer.from(sig, "base64url"))) return false;
      const claims = json(body);
      const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
      const secs = now() / 1000;
      return claims.iss === issuer && aud.includes(opts.aud) && typeof claims.exp === "number" && claims.exp > secs && (typeof claims.nbf !== "number" || claims.nbf <= secs + 60);
    } catch {
      return false;
    }
  };
}
