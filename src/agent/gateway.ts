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
export type Gateway = (messages: ChatMessage[], tools: ToolSpec[]) => Promise<ModelTurn>;

export function createGateway(opts: { apiKey: string; db: Database.Database; fetchFn?: typeof fetch; feature: string; maxTokens?: number }): Gateway {
  const { apiKey, db, fetchFn = fetch, feature } = opts;
  return async (messages, tools) => {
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
            messages,
            ...(tools.length ? { tools: tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } })) } : {}),
          }),
          signal: AbortSignal.timeout(40_000),
        });
      } catch (err) {
        throw new LlmError(`AI Gateway request failed (${(err as Error).name})`);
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
