import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import Database from "better-sqlite3";
import { buildAgentTools } from "../agent/tools";
import { AgentJobs, parseLine, type JobRow, type Launch } from "./jobs";
import { LiveCalls, speakable, toolPhrase } from "../voice/live";
import { addCallback, armOnEvent, cancelCallback, createCallbackTables, describeCallback, getCallback, openCallbacks, upgradeCallbackTables } from "../callback/store";
import { toolDeps } from "../voice/wiring";

const NOW = new Date("2026-12-16T02:00:00Z"); // Wed 13:00 Sydney
const wait = (ms = 60) => new Promise((r) => setTimeout(r, ms));

/** A pretend `claude`: each launch is recorded, and the test writes its output lines and decides when it ends. */
function fakeClaude() {
  const procs: { args: string[]; out: string; pid: number }[] = [];
  const alive = new Set<number>();
  const killed: number[] = [];
  let next = 9_000_000;
  const launch: Launch = (args, out) => {
    const pid = next++;
    alive.add(pid);
    fs.writeFileSync(out, "");
    procs.push({ args, out, pid });
    return { pid };
  };
  const write = (i: number, o: object) => fs.appendFileSync(procs[i].out, `${JSON.stringify(o)}\n`);
  const say = (i: number, text: string) => write(i, { type: "assistant", message: { content: [{ type: "text", text }] } });
  const end = (i: number, result: string, session = "sess-1") => {
    write(i, { type: "result", subtype: "success", result, session_id: session });
    alive.delete(procs[i].pid);
  };
  return { procs, launch, alive, killed, write, say, end, isAlive: (p: number | null) => p !== null && alive.has(p), kill: (p: number) => (killed.push(p), alive.delete(p)) };
}

function jobsWith(fake = fakeClaude(), db = new Database(":memory:")) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-jobs-"));
  const finished: JobRow[] = [];
  const jobs = new AgentJobs({ db, dir, launch: fake.launch, isAlive: fake.isAlive, kill: fake.kill, pollMs: 5 });
  jobs.onFinish = (j) => finished.push(j);
  return { jobs, fake, db, dir, finished };
}

function setup() {
  const db = new Database(":memory:");
  createCallbackTables(db);
  upgradeCallbackTables(db);
  const j = jobsWith(fakeClaude(), db);
  const attached: { callId: string; job: JobRow }[] = [];
  const tools = buildAgentTools({ voice: toolDeps, ha: null, print: null, sendFile: null, mail: null, chats: null, maps: null, ownEmail: () => undefined, profileLine: () => undefined, db, jobs: j.jobs, live: { attach: async (callId, job) => (attached.push({ callId, job }), true) }, notify: () => {} });
  const tool = (name: string) => tools.find((t) => t.name === name)!;
  const run = (name: string, args: unknown, channel: "telegram" | "voice" = "voice") => tool(name).run(args as never, { now: NOW, channel, callId: channel === "voice" ? "call-1" : undefined });
  return { ...j, tool, run, attached };
}

describe("Marketplace jobs", () => {
  it("get only look-only browser tools, and stay that way when continued or resumed after a restart", () => {
    const fake = fakeClaude();
    const db = new Database(":memory:");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-jobs-"));
    const make = () => new AgentJobs({ db, dir, browser: "device-1", launch: fake.launch, isAlive: fake.isAlive, kill: fake.kill, pollMs: 5 });
    const jobs = make();
    const lookOnly = (args: string[]) => {
      assert.ok(!args.includes("--dangerously-skip-permissions"));
      assert.equal(args[args.indexOf("--tools") + 1], "", "no commands or files");
      assert.ok(args.includes("--strict-mcp-config"), "no connected accounts");
      assert.doesNotMatch(args[args.indexOf("--allowedTools") + 1], /computer|form_input|javascript|batch|upload/);
      assert.match(args[args.indexOf("--disallowedTools") + 1], /__computer,.*javascript_tool,.*form_input/);
    };
    const first = jobs.start({ task: "find a desk", mode: "callback", browse: true });
    lookOnly(fake.procs[0].args);
    db.prepare(`UPDATE agent_jobs SET session_id = 'mk', status = 'done' WHERE id = ?`).run(first.id);
    const second = jobs.start({ task: "cheaper ones", mode: "callback", resume: "mk" });
    lookOnly(fake.procs[1].args);
    fake.alive.delete(fake.procs[1].pid);
    db.prepare(`UPDATE agent_jobs SET session_id = NULL WHERE id = ?`).run(second.id);
    make().recover();
    lookOnly(fake.procs[2].args);
    jobs.start({ task: "tidy my downloads", mode: "callback" });
    assert.ok(fake.procs[3].args.includes("--dangerously-skip-permissions"), "the computer tool is unchanged");
  });
  it("is not offered when no browser is set up", () => {
    assert.equal(setup().tool("marketplace"), undefined);
    assert.throws(() => jobsWith().jobs.start({ task: "x", mode: "callback", browse: true }), /isn't set up/);
  });
});

describe("Claude Code output", () => {
  it("turns stream-json lines into session, text, tool and done events", () => {
    assert.deepEqual(parseLine(JSON.stringify({ type: "system", subtype: "init", session_id: "s" })), [{ kind: "session", id: "s" }]);
    assert.deepEqual(parseLine(JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: " Looking. " }, { type: "tool_use", name: "Bash", input: { command: "ls" } }] } })), [
      { kind: "text", text: "Looking." },
      { kind: "tool", name: "Bash", input: { command: "ls" } },
    ]);
    assert.deepEqual(parseLine(JSON.stringify({ type: "result", subtype: "success", result: "2026", session_id: "s" })), [{ kind: "session", id: "s" }, { kind: "done", ok: true, text: "2026" }]);
    assert.equal((parseLine(JSON.stringify({ type: "result", subtype: "error_max_turns", is_error: true }))[0] as { ok: boolean }).ok, false);
    assert.deepEqual(parseLine("not json"), []);
  });
  it("speaks plainly and names what it is doing", () => {
    assert.equal(speakable("**Done.** See [the page](https://x.y/z) or https://a.b"), "Done. See the page or a link");
    assert.equal(toolPhrase("WebSearch", { query: "dentists" }), "Searching the web for dentists.");
    assert.equal(toolPhrase("TodoWrite"), null);
    assert.equal(toolPhrase("mcp__claude_ai_Gmail__search_threads"), "Checking your email.");
  });
});

describe("computer jobs", () => {
  it("runs, reports progress, and is delivered once when it ends", async () => {
    const { jobs, fake, finished } = jobsWith();
    const job = jobs.start({ task: "find dentists", mode: "telegram" });
    const seen: string[] = [];
    jobs.feed(job.id).on("event", (e) => seen.push(e.kind));
    fake.write(0, { type: "system", subtype: "init", session_id: "abc" });
    fake.say(0, "Searching now.");
    await wait();
    assert.equal(jobs.get(job.id)!.session_id, "abc");
    fake.end(0, "Three dentists", "abc");
    await wait();
    assert.deepEqual(seen, ["session", "text", "session", "done"]);
    assert.equal(finished.length, 1);
    assert.equal(finished[0].result, "Three dentists");
    assert.equal(jobs.get(job.id)!.status, "done");
    assert.ok(fake.procs[0].args.includes("stream-json") && fake.procs[0].args.includes("--dangerously-skip-permissions"));
  });

  it("an answer taken with waitFor is not delivered again; a stopped job is not delivered at all", async () => {
    const { jobs, fake, finished } = jobsWith();
    const a = jobs.start({ task: "a", mode: "telegram" });
    const quick = jobs.waitFor(a.id, 1000);
    fake.end(0, "quick");
    assert.equal((await quick)!.result, "quick");
    const b = jobs.start({ task: "b", mode: "telegram" });
    jobs.stop(b.id);
    assert.deepEqual(fake.killed, [fake.procs[1].pid]);
    await wait();
    assert.equal(finished.length, 0);
    assert.equal(jobs.get(b.id)!.status, "stopped");
  });

  it("a job that dies without an answer fails, and only two run at once", async () => {
    const { jobs, fake, finished } = jobsWith();
    jobs.start({ task: "x", mode: "telegram" });
    jobs.start({ task: "y", mode: "telegram" });
    assert.throws(() => jobs.start({ task: "z", mode: "telegram" }), /two computer jobs/);
    fake.alive.delete(fake.procs[0].pid);
    await wait();
    assert.equal(finished[0].status, "failed");
  });

  it("after a restart: a job that finished meanwhile is delivered, one that died is carried on from its session", async () => {
    const fake = fakeClaude();
    const first = jobsWith(fake);
    const a = first.jobs.start({ task: "done while down", mode: "callback" });
    const b = first.jobs.start({ task: "died", mode: "live", callId: "c1" });
    fake.write(1, { type: "system", subtype: "init", session_id: "sess-b" });
    await wait();
    // "restart": a new manager on the same database, the old one forgotten
    fake.end(0, "the answer");
    fake.alive.delete(fake.procs[1].pid);
    const again = new AgentJobs({ db: first.db, dir: first.dir, launch: fake.launch, isAlive: fake.isAlive, kill: fake.kill, pollMs: 5 });
    const finished: JobRow[] = [];
    again.onFinish = (j) => finished.push(j);
    first.jobs.onFinish = () => {};
    again.recover();
    assert.equal(finished[0].id, a.id);
    assert.equal(finished[0].result, "the answer");
    assert.equal(again.get(b.id)!.status, "stopped");
    const resumed = fake.procs[2].args;
    assert.equal(resumed[resumed.indexOf("--resume") + 1], "sess-b");
    assert.equal(again.running()[0].mode, "callback", "the call it was live on is gone");
  });
});

describe("the computer tool", () => {
  it("needs a yes or the passphrase, and answers a short Telegram job at once", async () => {
    const t = setup();
    assert.equal(t.tool("computer").gate, "confirm");
    const p = t.run("computer", { task: "make a folder called x" }, "telegram");
    await wait(20);
    t.fake.end(0, "made it");
    assert.equal(await p, "made it");
    assert.equal(t.finished.length, 0, "already answered, so not sent again");
  });

  it("on a call it first asks: live or call back; then runs the task he first gave", async () => {
    const t = setup();
    assert.match(String(await t.run("computer", { task: "research three dentists in Castle Hill with prices" })), /stay on the line.*call you back/);
    assert.equal(t.fake.procs.length, 0);
    assert.match(String(await t.run("computer", { task: "research dentists", mode: "live" })), /Started/);
    assert.equal(t.fake.procs[0].args[1], "research three dentists in Castle Hill with prices");
    assert.equal(t.attached[0].callId, "call-1");
    assert.match(String(await t.run("computer", { task: "check the weather", mode: "callback" })), /rung back/);
    assert.equal(t.jobs.get(2)!.mode, "callback");
  });

  it("'continue' carries on the last job's Claude session", async () => {
    const t = setup();
    const p = t.run("computer", { task: "draft an email" }, "telegram");
    await wait(20);
    t.fake.end(0, "drafted", "sess-9");
    await p;
    const q = t.run("computer", { task: "make it shorter", continue: true }, "telegram");
    await wait(20);
    const args = t.fake.procs[1].args;
    assert.equal(args[args.indexOf("--resume") + 1], "sess-9");
    assert.equal(args[1], "make it shorter");
    t.fake.end(1, "shorter now", "sess-9");
    assert.equal(await q, "shorter now");
  });
});

describe("following a job live on a call", () => {
  const URL = "https://phone-call-websocket.aws-us-west-2-backend-production1.vapi.ai/abc123/control";
  function live() {
    const j = jobsWith();
    const said: string[] = [];
    const calls = new LiveCalls({ jobs: j.jobs, post: async (_u, b) => void said.push((b as { content: string }).content), debounceMs: 0, keepAliveMs: 10_000_000 });
    j.jobs.onFinish = (job) => void (job.call_id && calls.finished(job.call_id, job));
    return { ...j, said, calls };
  }

  it("needs a control URL from Vapi", async () => {
    const l = live();
    const job = l.jobs.start({ task: "x", mode: "live", callId: "c" });
    assert.equal(await l.calls.attach("c", job), false);
    l.calls.noteControlUrl("c", "https://evil.example.com/control");
    assert.equal(await l.calls.attach("c", job), false, "only a Vapi URL is used");
  });

  it("speaks what it says, waits while he talks, and reads the answer at the end", async () => {
    const l = live();
    l.calls.noteControlUrl("c", URL);
    const job = l.jobs.start({ task: "x", mode: "live", callId: "c" });
    assert.equal(await l.calls.attach("c", job), true);
    l.fake.say(0, "Looking at **three** options.");
    await wait();
    assert.deepEqual(l.said, ["Looking at three options."]);
    l.calls.speech("c", "user", "started");
    l.fake.say(0, "Found one.");
    await wait();
    assert.equal(l.said.length, 1, "nothing is said while he talks");
    l.fake.end(0, "Smile Dental is best.");
    await wait();
    assert.equal(l.said.length, 1);
    l.calls.speech("c", "user", "stopped");
    await wait(2700);
    assert.match(l.said[1], /^Smile Dental is best\. Anything else for it\?$/);
  });

  it("his words interrupt the job and go to the same session; 'call me back' and hanging up leave it running for a call-back", async () => {
    const l = live();
    l.calls.noteControlUrl("c", URL);
    const job = l.jobs.start({ task: "plan a trip", mode: "live", callId: "c" });
    await l.calls.attach("c", job);
    l.fake.write(0, { type: "system", subtype: "init", session_id: "trip" });
    await wait();
    assert.equal(l.calls.turn("c", "make it Melbourne instead"), "Got it.");
    assert.equal(l.jobs.get(job.id)!.status, "stopped");
    const args = l.fake.procs[1].args;
    assert.equal(args[1], "make it Melbourne instead");
    assert.equal(args[args.indexOf("--resume") + 1], "trip");
    assert.match(l.calls.turn("c", "actually just call me back when it's done")!, /ring you back/);
    assert.equal(l.jobs.running()[0].mode, "callback");
    assert.equal(l.calls.attached("c"), false);

    const job2 = l.jobs.start({ task: "other", mode: "live", callId: "d" });
    l.calls.noteControlUrl("d", URL);
    await l.calls.attach("d", job2);
    assert.equal(l.calls.turn("d", "ok bye"), null, "the assistant says goodbye");
    assert.equal(l.jobs.get(job2.id)!.mode, "callback");
  });

  it("'stop' stops it", async () => {
    const l = live();
    l.calls.noteControlUrl("c", URL);
    const job = l.jobs.start({ task: "x", mode: "live", callId: "c" });
    await l.calls.attach("c", job);
    assert.equal(l.calls.turn("c", "Stop it."), "Stopped it.");
    assert.equal(l.jobs.get(job.id)!.status, "stopped");
  });
});

describe("seeing, cancelling and timing call-backs", () => {
  it("lists what is open and cancels one", async () => {
    const t = setup();
    const a = armOnEvent(t.db, { note: "x", trigger: "me:leave:work", from: NOW, until: new Date(NOW.getTime() + 86_400_000), afterMin: 2 }, NOW);
    assert.match(String(await t.run("callbacks_list", {})), new RegExp(`#${a}: x \\(waiting until you next leave work`));
    assert.match(String(await t.run("callback_cancel", { id: a })), /Cancelled/);
    assert.match(String(await t.run("callback_cancel", { id: a })), /no waiting/);
    assert.equal(openCallbacks(t.db).length, 0);
    assert.match(String(await t.run("callbacks_list", {})), /Nothing/);
  });

  it("'not before 17:00' holds the event call-back until 5pm Sydney today", async () => {
    const t = setup();
    await t.run("call_me_back", { note: "ring me", when: "arrive_work", not_before: "17:00" });
    const cb = openCallbacks(t.db)[0];
    assert.equal(cb.arm_from, "2026-12-16T06:00:00.000Z"); // 17:00 AEDT
    assert.ok(Date.parse(cb.arm_until!) > Date.parse(cb.arm_from!));
    void addCallback; void cancelCallback; void getCallback; void describeCallback;
  });
});
