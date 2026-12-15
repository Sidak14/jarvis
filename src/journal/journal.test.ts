import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { createJournal, createSessions, FALLBACK_OPENER, nudgeDue } from "./journal";
import { createJournalApps } from "./routes";
import { createEleven } from "./eleven";
import { journalPage } from "./page";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "journal-"));
const NOON = new Date("2026-12-15T10:00:00Z"); // 21:00 in Sydney
const SECRET = "s".repeat(40);
const TOKEN = "t".repeat(40);

const fakeAsk = async (system: string, user: string) =>
  system.includes("SUMMARY:") ? `SUMMARY:\n- talked about work\n- felt tired\nOPEN LOOPS:\n- email the boss\nNEW FACTS:\n- started a new gym routine\n- none` : `Hey, how did the gym go?`;

describe("the journal memory", () => {
  it("puts his own files, the new facts and the last summaries into the prompt", async () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, "style.md"), "Keep it short.");
    fs.writeFileSync(path.join(dir, "profile.md"), "Gurveer lives in Sydney.");
    const j = createJournal({ dir, ask: fakeAsk, now: () => NOON });
    assert.match(j.systemPrompt(NOON), /Keep it short\./);
    assert.match(j.systemPrompt(NOON), /Gurveer lives in Sydney\./);
    assert.match(j.systemPrompt(NOON), /\(no earlier sessions\)/);
    j.record("call-1", "you", "work was long", NOON);
    j.record("call-1", "jarvis", "what made it long?", NOON);
    j.record("call-1", "you", "meetings mostly", NOON);
    await j.finish("call-1");
    const prompt = j.systemPrompt(NOON);
    assert.match(prompt, /talked about work/);
    assert.match(prompt, /started a new gym routine \(2026-12-15\)/);
    assert.doesNotMatch(prompt, /- none/);
  });

  it("saves what was said under today's date (Sydney), and counts a day as journaled after two things he said", () => {
    const dir = tmp();
    const j = createJournal({ dir, now: () => NOON });
    assert.equal(j.journaledToday(), false);
    j.record("abcdef123456", "you", "hello there", NOON);
    assert.equal(j.journaledToday(), false);
    j.record("abcdef123456", "jarvis", "hi", NOON);
    j.record("abcdef123456", "you", "more", NOON);
    assert.equal(j.journaledToday(), true);
    const text = fs.readFileSync(path.join(dir, "entries", "2026-12-15.md"), "utf8");
    assert.match(text, /# 2026-12-15/);
    assert.match(text, /## 21:00 · abcdef12/);
    assert.match(text, /\*\*You:\*\* hello there/);
    assert.equal(fs.statSync(path.join(dir, "entries", "2026-12-15.md")).mode & 0o077, 0, "only the owner can read it");
  });

  it("does not summarise a session twice, or one with almost nothing in it", async () => {
    const dir = tmp();
    let calls = 0;
    const j = createJournal({ dir, ask: async (s, u) => { calls++; return fakeAsk(s, u); }, now: () => NOON });
    j.record("short", "you", "hi", NOON);
    assert.equal(await j.finish("short"), null);
    j.record("long", "you", "one", NOON);
    j.record("long", "you", "two", NOON);
    assert.ok(await j.finish("long"));
    assert.equal(await j.finish("long"), null);
    assert.equal(calls, 1);
  });

  it("summarises only sessions that have been quiet for a while", async () => {
    const dir = tmp();
    let now = NOON;
    const j = createJournal({ dir, ask: fakeAsk, now: () => now });
    j.record("c", "you", "one", NOON);
    j.record("c", "you", "two", NOON);
    now = new Date(NOON.getTime() + 5 * 60_000);
    await j.finishStale();
    assert.doesNotMatch(fs.readFileSync(path.join(dir, "entries", "2026-12-15.md"), "utf8"), /### Summary/);
    now = new Date(NOON.getTime() + 45 * 60_000);
    await j.finishStale();
    assert.match(fs.readFileSync(path.join(dir, "entries", "2026-12-15.md"), "utf8"), /### Summary/);
  });

  it("opens with a plain greeting and does not recap the last session", async () => {
    const dir = tmp();
    const j = createJournal({ dir, ask: fakeAsk, now: () => NOON });
    j.record("c", "you", "one", NOON);
    j.record("c", "you", "two", NOON);
    await j.finish("c");
    assert.equal(await j.opener(), FALLBACK_OPENER);
  });
});

describe("journal sessions", () => {
  it("accepts a token only for the call that first used it, and only for a while", () => {
    let t = 1_000_000;
    const s = createSessions({ ttlMs: 1000, now: () => new Date(t) });
    const token = s.issue();
    assert.equal(s.accept(token, "call-a"), true);
    assert.equal(s.accept(token, "call-a"), true);
    assert.equal(s.accept(token, "call-b"), false);
    assert.equal(s.accept("0".repeat(32), "call-a"), false);
    assert.equal(s.accept(undefined, "call-a"), false);
    t += 2000;
    assert.equal(s.accept(token, "call-a"), false);
  });
});

describe("the reminder time", () => {
  it("is due from the set time, once, and not if he has already journaled", () => {
    const o = { hour: 21, minute: 30, journaled: false, alreadyNudged: false, atHome: true };
    assert.equal(nudgeDue(new Date("2026-12-15T10:20:00Z"), o), false); // 21:20
    assert.equal(nudgeDue(new Date("2026-12-15T10:30:00Z"), o), true); // 21:30
    assert.equal(nudgeDue(new Date("2026-12-15T10:30:00Z"), { ...o, journaled: true }), false);
    assert.equal(nudgeDue(new Date("2026-12-15T10:30:00Z"), { ...o, alreadyNudged: true }), false);
    assert.equal(nudgeDue(new Date("2026-12-15T10:30:00Z"), { ...o, atHome: false }), false, "waits until he is home");
    assert.equal(nudgeDue(new Date("2026-12-15T12:00:00Z"), o), true, "home later in the evening");
  });
});

function apps(over: Partial<Parameters<typeof createJournalApps>[0]> = {}) {
  const dir = tmp();
  const journal = createJournal({ dir, ask: fakeAsk, now: () => NOON });
  const sessions = createSessions();
  const said: string[] = [];
  const eleven = createEleven({
    apiKey: "k".repeat(20),
    voiceId: "voice1",
    model: "eleven_flash_v2_5",
    fetchFn: (async (url: string) => {
      if (String(url).includes("single-use-token")) return new Response(JSON.stringify({ token: "sutkn_abc" }), { status: 200 });
      if (String(url).includes("text-to-speech")) return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
      return new Response("{}", { status: 404 });
    }) as unknown as typeof fetch,
  });
  const a = createJournalApps({
    journal,
    sessions,
    pageToken: TOKEN,
    voiceSecret: SECRET,
    eleven,
    engine: { reply: async (_id, text, progress) => { said.push(text); progress?.("Looking that up."); return "Tell me more."; } },
    enabled: true,
    ...over,
  });
  return { ...a, journal, sessions, dir, said };
}
const post = (app: ReturnType<typeof apps>, path: string, body: object) => app.page.request(`/${TOKEN}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const begin = async (app: ReturnType<typeof apps>) => ((await (await post(app, "/session", {})).json()) as { session: string }).session;

describe("the journal page and its calls", () => {
  it("shows the page only at the secret address, and the page script is valid", async () => {
    const a = apps();
    assert.equal((await a.page.request(`/${"x".repeat(40)}`)).status, 404);
    const ok = await a.page.request(`/${TOKEN}`);
    assert.equal(ok.status, 200);
    const html = await ok.text();
    assert.match(html, /Talk to Jarvis/);
    assert.doesNotMatch(html, /vapi/i, "the browser version does not use Vapi");
    assert.doesNotMatch(html, /xi-api-key|k{20}/, "no key in the page");
    assert.equal((await apps({ pageToken: undefined }).page.request(`/${TOKEN}`)).status, 404);
    assert.equal((await apps({ enabled: false }).page.request(`/${TOKEN}`)).status, 404);
    const script = /<script>([\s\S]*)<\/script>/.exec(journalPage())![1];
    assert.doesNotThrow(() => new Function(script), "the page script parses");
  });

  it("starts a session with a one-time listening token and an opening line, and says plainly if it is not set up", async () => {
    const a = apps();
    const j = (await (await post(a, "/session", {})).json()) as { ok: boolean; session: string; sttToken: string; opener: string };
    assert.equal(j.ok, true);
    assert.match(j.session, /^[a-f0-9]{32}$/);
    assert.equal(j.sttToken, "sutkn_abc");
    assert.equal(j.opener, FALLBACK_OPENER);
    assert.equal((await post(apps({ eleven: null }), "/session", {})).status, 503);
    assert.equal((await a.page.request(`/${"y".repeat(40)}/session`, { method: "POST" })).status, 404);
  });

  it("answers a turn only for a live session, saves both sides, and streams the progress note before the reply", async () => {
    const a = apps();
    assert.equal((await post(a, "/turn", { session: "0".repeat(32), text: "hi" })).status, 404);
    const session = await begin(a);
    const res = await post(a, "/turn", { session, text: "I had a long day" });
    const lines = (await res.text()).trim().split("\n").map((l) => JSON.parse(l));
    assert.deepEqual(lines, [{ type: "note", text: "Looking that up." }, { type: "reply", text: "Tell me more.", streamed: false }]);
    assert.deepEqual(a.said, ["I had a long day"]);
    const day = fs.readdirSync(path.join(a.dir, "entries"))[0];
    const text = fs.readFileSync(path.join(a.dir, "entries", day), "utf8");
    assert.match(text, /\*\*You:\*\* I had a long day/);
    assert.match(text, /\*\*Jarvis:\*\* Tell me more\./);
    assert.equal((await post(a, "/turn", { session, text: "   " })).status, 400);
  });

  it("sends the answer in pieces as the model writes it, then the whole answer", async () => {
    const a = apps({ engine: { reply: async (_id, _t, _p, onText) => { onText?.("Tell me "); onText?.("more."); return "Tell me more."; } } });
    const session = await begin(a);
    const lines = (await (await post(a, "/turn", { session, text: "hello" })).text()).trim().split("\n").map((l) => JSON.parse(l));
    assert.deepEqual(lines, [{ type: "delta", text: "Tell me " }, { type: "delta", text: "more." }, { type: "reply", text: "Tell me more.", streamed: true }]);
  });

  it("tells Jarvis what he missed when he spoke over it, and notes the cut in the transcript", async () => {
    const a = apps();
    const session = await begin(a);
    // the opener is "Hey. How was your day?": he heard "Hey." and spoke over the rest
    await post(a, "/turn", { session, text: "fine thanks", cut: { heard: "Hey." } });
    assert.match(a.said[0], /^\[He spoke over you\. He only heard: "Hey\."\. He did NOT hear: "How was your day\?"\.\]\nfine thanks$/);
    const day = fs.readdirSync(path.join(a.dir, "entries"))[0];
    const text = fs.readFileSync(path.join(a.dir, "entries", day), "utf8");
    assert.match(text, /\*\*Note:\*\* He spoke over Jarvis\. He heard: "Hey\."/);
    assert.match(text, /\*\*You:\*\* fine thanks\n/, "what he said is saved as he said it, without the note");
    // heard it all: nothing to tell
    await post(a, "/turn", { session, text: "next", cut: { heard: "Tell me more." } });
    assert.equal(a.said[1], "next");
    // heard none of it (the reply arrived after he spoke)
    await post(a, "/turn", { session, text: "again", cut: { heard: "" } });
    assert.match(a.said[2], /He only heard: "nothing"/);
  });

  it("speaks a sentence through ElevenLabs for a live session only, with a length limit", async () => {
    const a = apps();
    assert.equal((await post(a, "/speak", { session: "1".repeat(32), text: "hello" })).status, 404);
    const session = await begin(a);
    const ok = await post(a, "/speak", { session, text: "Hello there." });
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get("content-type"), "audio/mpeg");
    assert.deepEqual([...new Uint8Array(await ok.arrayBuffer())], [1, 2, 3]);
    assert.equal((await post(a, "/speak", { session, text: "" })).status, 400);
    let sent = "";
    const long = apps({ eleven: { scribeToken: async () => "t", voices: async () => [], speak: async (t: string) => { sent = t; return new Response("x"); } } });
    await post(long, "/speak", { session: await begin(long), text: "a".repeat(5000) });
    assert.equal(sent.length, 700);
  });

  it("summarises when the session ends", async () => {
    const a = apps();
    const session = await begin(a);
    await post(a, "/turn", { session, text: "first thing" });
    await post(a, "/turn", { session, text: "second thing" });
    assert.equal((await post(a, "/end", { session })).status, 200);
    await new Promise((r) => setTimeout(r, 30));
    const day = fs.readdirSync(path.join(a.dir, "entries"))[0];
    assert.match(fs.readFileSync(path.join(a.dir, "entries", day), "utf8"), /### Summary/);
  });
});

describe("the ElevenLabs helper", () => {
  it("sends the key as a header, never in the address, and reports failures", async () => {
    const seen: { url: string; key: string | null }[] = [];
    const fetchFn = (async (url: string, init?: RequestInit) => {
      seen.push({ url: String(url), key: new Headers(init?.headers).get("xi-api-key") });
      return String(url).includes("voices") ? new Response(JSON.stringify({ voices: [{ voice_id: "v1", name: "Ann", labels: { accent: "au" } }] })) : new Response("{}", { status: 401 });
    }) as unknown as typeof fetch;
    const e = createEleven({ apiKey: "secretkey123", voiceId: "v", model: "m", fetchFn });
    assert.deepEqual(await e.voices(), [{ id: "v1", name: "Ann", labels: { accent: "au" } }]);
    await assert.rejects(e.scribeToken(), /token request failed \(401\)/);
    await assert.rejects(e.speak("hi"), /speech failed \(401\)/);
    assert.ok(seen.every((s) => s.key === "secretkey123" && !s.url.includes("secretkey123")));
  });
});

describe("the phone version (Vapi) routes", () => {
  const llm = (app: ReturnType<typeof apps>, session: string | null, callId = "call-1", text = "I had a long day", auth = `Bearer ${SECRET}`) =>
    app.voice.request("/llm/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: auth },
      body: JSON.stringify({ stream: false, call: { id: callId, type: "webCall" }, messages: [{ role: "system", content: `JOURNAL_SESSION=${session}` }, { role: "user", content: text }] }),
    });
  it("answers Vapi only with the bearer secret AND a valid session, and a session cannot move to another call", async () => {
    const a = apps();
    const session = a.sessions.issue();
    assert.equal((await llm(a, session, "call-1", "hi", "Bearer wrong")).status, 401);
    const refused = (await (await llm(a, "0".repeat(32))).json()) as { choices: { message: { content: string } }[] };
    assert.match(refused.choices[0].message.content, /can't do that here/);
    const good = (await (await llm(a, session)).json()) as { choices: { message: { content: string } }[] };
    assert.equal(good.choices[0].message.content, "Tell me more.");
    const other = (await (await llm(a, session, "call-2")).json()) as { choices: { message: { content: string } }[] };
    assert.match(other.choices[0].message.content, /can't do that here/);
  });
  it("summarises when Vapi says the call ended, and streams in the form Vapi expects", async () => {
    const a = apps();
    const session = a.sessions.issue();
    await llm(a, session, "call-1", "first thing");
    await llm(a, session, "call-1", "second thing");
    const end = await a.voice.request("/events", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${SECRET}` }, body: JSON.stringify({ message: { type: "end-of-call-report", call: { id: "call-1" } } }) });
    assert.equal(end.status, 200);
    await new Promise((r) => setTimeout(r, 30));
    const day = fs.readdirSync(path.join(a.dir, "entries"))[0];
    assert.match(fs.readFileSync(path.join(a.dir, "entries", day), "utf8"), /### Summary/);
    const s2 = a.sessions.issue();
    const res = await a.voice.request("/llm/chat/completions", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${SECRET}` }, body: JSON.stringify({ call: { id: "c9" }, messages: [{ role: "system", content: `JOURNAL_SESSION=${s2}` }, { role: "user", content: "hello" }] }) });
    assert.match(res.headers.get("content-type") ?? "", /text\/event-stream/);
    assert.match(await res.text(), /\[DONE\]/);
  });
});
