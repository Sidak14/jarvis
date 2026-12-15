import type Database from "better-sqlite3";
import { AI_MODEL, GATEWAY_URL } from "../ai/settings";
import { AiCapError, LlmError } from "../ai/llm";
import { aiCapReason, recordAiCall } from "../ai/usage";

// One model call with tools, through the same gateway (and the same spend caps) as every other AI call in Jarvis.

export type ChatMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } }[] }
  | { role: "tool"; tool_call_id: string; content: string };

export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}
export interface ToolCall {
  id: string;
  name: string;
  /** Parsed arguments; null if the model sent something that was not JSON. */
  args: unknown;
  /** The arguments exactly as sent (kept so the conversation can be sent back unchanged). */
  raw: string;
}
export interface ModelTurn {
  content: string | null;
  toolCalls: ToolCall[];
}
/** `onText` (optional) is given each piece of the answer's text as it is written, so a caller can start speaking before the model has finished. */
export type Gateway = (messages: ChatMessage[], tools: ToolSpec[], onText?: (delta: string) => void) => Promise<ModelTurn>;

export function createGateway(opts: { apiKey: string; db: Database.Database; fetchFn?: typeof fetch; feature: string; maxTokens?: number }): Gateway {
  const { apiKey, db, fetchFn = fetch, feature } = opts;
  return async (messages, tools, onText) => {
    const capReason = aiCapReason(db);
    if (capReason) throw new AiCapError(capReason);
    const tokens = { inputTokens: 0, outputTokens: 0 };
    try {
      let res: Response;
      try {
        res = await fetchFn(GATEWAY_URL, {
          method: "POST",
          headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            model: AI_MODEL,
            max_tokens: opts.maxTokens ?? 1200,
            ...(onText ? { stream: true, stream_options: { include_usage: true } } : {}),
            messages,
            ...(tools.length ? { tools: tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } })) } : {}),
          }),
          signal: AbortSignal.timeout(40_000),
        });
      } catch (err) {
        throw new LlmError(`AI Gateway request failed (${(err as Error).name})`);
      }
      if (onText && res.ok && res.body) {
        // Streaming: server-sent events, each a small piece of the answer (and, for a tool call, pieces of its name and arguments).
        const reader = res.body.getReader();
        const dec = new TextDecoder();
        let buf = "";
        let content = "";
        const calls = new Map<number, { id: string; name: string; args: string }>();
        for (;;) {
          const { done, value } = await reader.read();
          if (value) buf += dec.decode(value, { stream: !done });
          const lines = buf.split("\n");
          buf = done ? "" : (lines.pop() ?? "");
          for (const raw of lines) {
            const line = raw.trim();
            if (!line.startsWith("data:")) continue;
            const data = line.slice(5).trim();
            if (!data || data === "[DONE]") continue;
            let chunk: { choices?: { delta?: { content?: unknown; tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string } }[] } }[]; usage?: { prompt_tokens?: number; completion_tokens?: number } };
            try {
              chunk = JSON.parse(data);
            } catch {
              continue;
            }
            if (chunk.usage) {
              tokens.inputTokens = chunk.usage.prompt_tokens ?? tokens.inputTokens;
              tokens.outputTokens = chunk.usage.completion_tokens ?? tokens.outputTokens;
            }
            const delta = chunk.choices?.[0]?.delta;
            if (typeof delta?.content === "string" && delta.content) {
              content += delta.content;
              onText(delta.content);
            }
            for (const tc of delta?.tool_calls ?? []) {
              const at = tc.index ?? 0;
              const cur = calls.get(at) ?? { id: "", name: "", args: "" };
              if (tc.id) cur.id = tc.id;
              if (tc.function?.name) cur.name += tc.function.name;
              if (tc.function?.arguments) cur.args += tc.function.arguments;
              calls.set(at, cur);
            }
          }
          if (done) break;
        }
        const toolCalls: ToolCall[] = [];
        for (const c of [...calls.entries()].sort((a, b) => a[0] - b[0]).map((e) => e[1])) {
          if (!c.id || !c.name) continue;
          let args: unknown = null;
          try {
            args = JSON.parse(c.args || "{}");
          } catch {
            /* stays null */
          }
          toolCalls.push({ id: c.id, name: c.name, args, raw: c.args || "{}" });
        }
        return { content: content || null, toolCalls };
      }
      const json = (await res.json().catch(() => ({}))) as {
        choices?: { message?: { content?: unknown; tool_calls?: { id?: string; function?: { name?: string; arguments?: string } }[] } }[];
        usage?: { prompt_tokens?: number; completion_tokens?: number };
        error?: { message?: string };
      };
      tokens.inputTokens = json.usage?.prompt_tokens ?? 0;
      tokens.outputTokens = json.usage?.completion_tokens ?? 0;
      if (!res.ok) throw new LlmError(`AI Gateway HTTP ${res.status}: ${String(json.error?.message ?? "").slice(0, 150)}`);
      const message = json.choices?.[0]?.message;
      if (!message) throw new LlmError("AI Gateway reply had no message");
      const toolCalls: ToolCall[] = [];
      for (const tc of message.tool_calls ?? []) {
        const raw = tc.function?.arguments ?? "{}";
        let args: unknown = null;
        try {
          args = JSON.parse(raw || "{}");
        } catch {
          /* stays null */
        }
        if (tc.id && tc.function?.name) toolCalls.push({ id: tc.id, name: tc.function.name, args, raw: raw || "{}" });
      }
      return { content: typeof message.content === "string" ? message.content : null, toolCalls };
    } finally {
      recordAiCall(db, tokens, new Date(), feature);
    }
  };
}
