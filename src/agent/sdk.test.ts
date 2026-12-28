import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Options, Query, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { Conversation } from "./engine";
import { createSdkEngine } from "./sdk";
import type { AgentTool, Channel } from "./types";

const PHRASE = "open sesame";

/** What the pretend model does with one message: call tools (through the real hook), then say something. */
type Step = (use: (name: string, args?: unknown) => Promise<string>) => Promise<string>;

function setup(steps: Step[], opts: { shell?: boolean } = {}) {
  const ran: string[] = [];
  const sent: string[] = [];
  const opened: Options[] = [];
  const tool = (name: string, gate: AgentTool["gate"], working?: string): AgentTool => ({ name, description: name, schema: z.object({}), gate, working, run: async () => (ran.push(name), `${name} done`) });
  let handlers: (t: AgentTool, args: unknown) => Promise<string>;
  let tools: AgentTool[] = [];
  const query = ({ prompt, options }: { prompt: AsyncIterable<SDKUserMessage>; options: Options }): Query => {
    opened.push(options);
    const run = handlers;
    const mine = tools;
    const use = async (name: string, args: unknown = {}) => {
      const t = mine.find((x) => x.name === name);
      const hook = options.hooks!.PreToolUse![0].hooks[0];
      const verdict = (await hook({ hook_event_name: "PreToolUse", tool_name: t ? `mcp__jarvis__${name}` : name } as never, "id", { signal: new AbortController().signal })) as { hookSpecificOutput?: { permissionDecisionReason?: string } };
      if (verdict.hookSpecificOutput) return `DENIED ${verdict.hookSpecificOutput.permissionDecisionReason}`;
      if (!t) return (ran.push(name), "ran");
      return run(t, args);
    };
    async function* out() {
      for await (const m of prompt) {
        sent.push(String(m.message.content));
        const step = steps.shift();
        if (!step) throw new Error("the model was called more often than scripted");
        const said = await step(use);
        yield { type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: said } } };
        yield { type: "result", subtype: "success", is_error: false, result: said };
      }
    }
    return Object.assign(out(), { close: () => {}, interrupt: async () => {} }) as unknown as Query;
  };
  const engine = createSdkEngine({
    query,
    mcpServer: (t, run) => ((tools = t), (handlers = run), {} as never),
    model: "sonnet",
    shell: opts.shell ?? true,
    tools: [tool("look", "free", "Looking."), tool("lights", "confirm"), tool("web_search", "free")],
    systemPrompt: () => "SYSTEM",
    phrase: () => PHRASE,
    confirmWith: (ch: Channel) => (ch === "voice" ? "passphrase" : "yes"),
  });
  const conv = (owner: boolean) => Object.assign(new Conversation(), { owner });
  return { engine, ran, sent, opened, conv, toolNames: () => tools.map((t) => t.name) };
}

describe("assistant on the Agent SDK", () => {
  it("runs a free tool, announces it once, streams the answer and keeps one process", async () => {
    const s = setup([async (use) => (await use("look"), "Red."), async () => "Still red."]);
    const c = s.conv(true);
    const notes: string[] = [];
    let streamed = "";
    assert.equal(await s.engine.respond(c, "what colour?", "telegram", (n) => notes.push(n), undefined, (d) => (streamed += d)), "Red.");
    assert.equal(await s.engine.respond(c, "sure?", "telegram"), "Still red.");
    assert.deepEqual(notes, ["Looking."]);
    assert.equal(streamed, "Red.");
    assert.equal(s.opened.length, 1);
    assert.ok(!s.sent[1].includes("Earlier in this conversation"), "the process already has the first turn");
  });

  it("parks a gated tool until yes, then tells the model what happened", async () => {
    const s = setup([async (use) => (assert.match(await use("lights"), /NOT DONE YET/), "Turn them on?"), async () => "Yes, they're on."]);
    const c = s.conv(true);
    await s.engine.respond(c, "lights on", "telegram");
    assert.deepEqual(s.ran, []);
    assert.equal(await s.engine.respond(c, "yes", "telegram"), "lights done");
    assert.deepEqual(s.ran, ["lights"]);
    await s.engine.respond(c, "did it work?", "telegram");
    assert.match(s.sent[1], /You: lights done/);
  });

  it("gives the owner's Telegram the shell at once", async () => {
    const s = setup([async (use) => use("Bash")]);
    assert.equal(await s.engine.respond(s.conv(true), "uptime", "telegram"), "ran");
    assert.ok(!s.toolNames().includes("web_search"), "Claude Code's own search replaces ours");
  });

  it("keeps the shell and browser from background jobs", async () => {
    const s = setup([async (use) => `${await use("Bash")} / ${await use("mcp__claude-in-chrome__navigate")}`]);
    assert.match(await s.engine.respond(s.conv(false), "job", "telegram"), /^DENIED .* \/ DENIED/);
    assert.deepEqual(s.ran, []);
  });

  it("on a call, locks the computer until the passphrase, then carries on without asking again", async () => {
    const s = setup([
      async (use) => {
        assert.match(await use("Bash"), /DENIED Locked/);
        await use("unlock_computer");
        return "What's the passphrase?";
      },
      async (use) => (await use("Bash"), "Up two days."),
    ]);
    const c = s.conv(false);
    await s.engine.respond(c, "check the uptime", "voice");
    assert.deepEqual(s.ran, []);
    assert.equal(await s.engine.respond(c, "open sesame", "voice"), "Up two days.");
    assert.deepEqual(s.ran, ["Bash"]);
    assert.ok(!/sesame/i.test(JSON.stringify([s.sent, c.history])), "the passphrase never reaches the model");
  });

  it("has no shell or file tools when the shell is switched off", async () => {
    const s = setup([async () => "Hi."], { shell: false });
    await s.engine.respond(s.conv(true), "hi", "telegram");
    assert.deepEqual(s.opened[0].tools, []);
    assert.ok(s.toolNames().includes("web_search"));
  });
});
