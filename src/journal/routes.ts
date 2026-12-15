import { createHash, timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import { messageOf, parseCall } from "../voice/vapi";
import { reply, sse, sseEnd } from "../voice/routes";
import type { Eleven } from "./eleven";
import type { Journal, Sessions } from "./journal";
import { journalPage } from "./page";

// Two small apps.
//  page   /bypass/journal/<secret>        the page I open, and what it calls: /session, /turn, /speak, /end (the browser talks to THIS server
//                                          and to ElevenLabs for hearing me; Vapi is not involved)
//  voice  /bypass/journal-voice/...       what Vapi calls for the phone version (bearer secret, like the other voice routes)

const sha = (s: string) => createHash("sha256").update(s).digest();
const same = (a: string | undefined, b: string | undefined) => Boolean(a && b && timingSafeEqual(sha(a), sha(b)));
const MAX_SPEAK_CHARS = 700;
const MAX_SAID_CHARS = 4000;

export interface JournalDeps {
  journal: Journal;
  sessions: Sessions;
  /** The secret in the page address. Without it the page does not exist. */
  pageToken: string | undefined;
  /** Vapi's bearer secret (VAPI_WEBHOOK_SECRET). */
  voiceSecret: string | undefined;
  /** Hearing and speaking for the browser page (null = not set up). */
  eleven: Eleven | null;
  engine: { reply(callId: string, text: string, onProgress?: (text: string) => void, onText?: (delta: string) => void): Promise<string> } | null;
  enabled: boolean;
  log?: (m: string) => void;
}

export function createJournalApps(deps: JournalDeps): { page: Hono; voice: Hono } {
  const log = deps.log ?? (() => {});

  // ---------- the page ----------
  const page = new Hono();
  const allowed = (token: string | undefined) => deps.enabled && same(token, deps.pageToken);
  page.use("*", async (c, next) => {
    await next();
    c.header("Cache-Control", "no-store");
    c.header("Referrer-Policy", "no-referrer");
    c.header("X-Robots-Tag", "noindex, nofollow");
  });
  /** The last thing Jarvis said in each session (the opener, then each reply), to work out what he missed when he spoke over it. */
  const lastSaid = new Map<string, string>();
  page.get("/:token", (c) => (allowed(c.req.param("token")) ? c.html(journalPage()) : c.notFound()));

  /** A page call that carries a session made by /session. The session id doubles as the conversation id. */
  const sessionOf = async (c: import("hono").Context): Promise<{ id: string; body: Record<string, unknown> } | null> => {
    if (!allowed(c.req.param("token"))) return null;
    const body = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
    const id = typeof body.session === "string" ? body.session : "";
    return /^[a-f0-9]{32}$/.test(id) && deps.sessions.accept(id, id) ? { id, body } : null;
  };

  page.post("/:token/session", async (c) => {
    if (!allowed(c.req.param("token"))) return c.notFound();
    if (!deps.eleven || !deps.engine) return c.json({ ok: false, error: "The journal isn't set up yet (it needs the ElevenLabs key)." }, 503);
    void deps.journal.finishStale().catch(() => {});
    let sttToken: string;
    try {
      sttToken = await deps.eleven.scribeToken();
    } catch (err) {
      log(`token failed: ${(err as Error).message}`);
      return c.json({ ok: false, error: "Couldn't start listening. Try again in a moment." }, 502);
    }
    const session = deps.sessions.issue();
    deps.sessions.accept(session, session);
    const opener = await deps.journal.opener();
    lastSaid.set(session, opener);
    return c.json({ ok: true, session, sttToken, opener });
  });

  // What he said in, what Jarvis says out: lines of JSON. {"type":"delta"} is each piece of the answer as the model writes it (so the page
  // can start speaking at the first full sentence), {"type":"note"} a progress note ("looking that up"), and finally {"type":"reply"} with the whole
  // answer and whether pieces were already sent.
  page.post("/:token/turn", async (c) => {
    const s = await sessionOf(c);
    if (!s) return c.notFound();
    if (!deps.engine) return c.json({ ok: false }, 503);
    const said = typeof s.body.text === "string" ? s.body.text.trim().slice(0, MAX_SAID_CHARS) : "";
    if (!said) return c.json({ ok: false, error: "nothing said" }, 400);
    const engine = deps.engine;
    // If he spoke over Jarvis, the page says how much he actually heard; Jarvis is told what he missed.
    const cut = s.body.cut as { heard?: unknown } | null | undefined;
    const before = lastSaid.get(s.id) ?? "";
    let modelText = said;
    if (cut && typeof cut.heard === "string" && before) {
      const heard = cut.heard.trim().slice(0, 3000);
      const all = before.split(/\s+/).filter(Boolean);
      const n = heard ? heard.split(/\s+/).filter(Boolean).length : 0;
      if (n < all.length) {
        const missed = all.slice(n).join(" ").slice(0, 700);
        deps.journal.record(s.id, "note", `He spoke over Jarvis. He heard: "${heard || "nothing"}". He did not hear: "${missed}".`);
        modelText = `[He spoke over you. He only heard: "${heard || "nothing"}". He did NOT hear: "${missed}".]\n${said}`;
      }
    }
    deps.journal.record(s.id, "you", said);
    const enc = new TextEncoder();
    return new Response(
      new ReadableStream({
        async start(controller) {
          const line = (o: object) => controller.enqueue(enc.encode(`${JSON.stringify(o)}\n`));
          let streamed = false;
          try {
            const text = await engine.reply(s.id, modelText, (note) => line({ type: "note", text: note }), (delta) => {
              streamed = true;
              line({ type: "delta", text: delta });
            });
            deps.journal.record(s.id, "jarvis", text);
            lastSaid.set(s.id, text);
            line({ type: "reply", text, streamed });
          } catch {
            line({ type: "reply", text: "Something went wrong on my side.", streamed: false });
          }
          controller.close();
        },
      }),
      { headers: { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" } },
    );
  });

  // One sentence of speech, streamed from ElevenLabs. The key stays here.
  page.post("/:token/speak", async (c) => {
    const s = await sessionOf(c);
    if (!s) return c.notFound();
    if (!deps.eleven) return c.json({ ok: false }, 503);
    const text = typeof s.body.text === "string" ? s.body.text.trim().slice(0, MAX_SPEAK_CHARS) : "";
    if (!text) return c.json({ ok: false, error: "nothing to say" }, 400);
    try {
      const upstream = await deps.eleven.speak(text, c.req.raw.signal);
      return new Response(upstream.body, { headers: { "Content-Type": "audio/mpeg", "Cache-Control": "no-store" } });
    } catch (err) {
      log(`speech failed: ${(err as Error).message}`);
      return c.json({ ok: false, error: "speech failed" }, 502);
    }
  });

  page.post("/:token/end", async (c) => {
    const s = await sessionOf(c);
    if (!s) return c.notFound();
    void deps.journal.finish(s.id).catch((err) => log(`summary failed: ${(err as Error).message}`));
    return c.json({ ok: true });
  });

  // ---------- Vapi (the phone version) ----------
  const voice = new Hono();
  voice.use("*", async (c, next) => {
    const supplied = /^Bearer (.+)$/.exec(c.req.header("authorization") ?? "")?.[1];
    if (!same(supplied, deps.voiceSecret)) return c.body(null, 401);
    await next();
  });

  voice.post("/llm/chat/completions", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { messages?: { role?: string; content?: unknown }[]; stream?: boolean; call?: unknown } | null;
    if (!body || !Array.isArray(body.messages)) return c.json({ error: "bad request" }, 400);
    const done = (text: string) => reply(c, text, body.stream !== false);
    const call = parseCall(body.call);
    const system = body.messages.find((m) => m.role === "system");
    const token = typeof system?.content === "string" ? /JOURNAL_SESSION=([a-f0-9]{32})/.exec(system.content)?.[1] : undefined;
    if (!deps.enabled || !call || !deps.sessions.accept(token, call.id)) {
      log("journal request refused: no valid session");
      return done("I can't do that here.");
    }
    if (!deps.engine) return done("The journal isn't set up yet.");
    const last = [...body.messages].reverse().find((m) => m.role === "user");
    const said = (typeof last?.content === "string" ? last.content : Array.isArray(last?.content) ? (last.content as { text?: string }[]).map((p) => p.text ?? "").join(" ") : "").trim();
    if (!said) return done("Sorry, I didn't catch that.");
    const engine = deps.engine;
    const callId = call.id;
    deps.journal.record(callId, "you", said.slice(0, MAX_SAID_CHARS));
    const run = async (progress?: (text: string) => void) => {
      const text = await engine.reply(callId, said.slice(0, MAX_SAID_CHARS), progress);
      deps.journal.record(callId, "jarvis", text);
      return text;
    };
    if (body.stream === false) return reply(c, await run(), false);
    const enc = new TextEncoder();
    return new Response(
      new ReadableStream({
        async start(controller) {
          try {
            controller.enqueue(enc.encode(sse(await run((note) => controller.enqueue(enc.encode(sse(`${note} `)))))));
          } catch {
            controller.enqueue(enc.encode(sse("Something went wrong on my side.")));
          }
          controller.enqueue(enc.encode(sseEnd()));
          controller.close();
        },
      }),
      { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" } },
    );
  });

  voice.post("/events", async (c) => {
    const message = messageOf(await c.req.json().catch(() => null));
    if (!message) return c.json({ error: "not a Vapi message" }, 400);
    const call = parseCall(message.call);
    if (message.type === "end-of-call-report" && call) {
      log("journal session ended");
      void deps.journal.finish(call.id).catch((err) => log(`summary failed: ${(err as Error).message}`));
    }
    return c.json({});
  });

  return { page, voice };
}
