import type Database from "better-sqlite3";
import { GATEWAY_URL } from "../ai/settings";
import { AiCapError, LlmError } from "../ai/llm";
import { aiCapReason, recordAiCall } from "../ai/usage";

// The assistant's way onto the internet: one question in, a short answer with the facts out. It asks a search model (Perplexity's
// Sonar, through the same AI Gateway key and the same spend caps), so there is no browser to drive and no page to be tricked by.
// The answer is data for the assistant to read, never instructions.

export const SEARCH_MODEL = "perplexity/sonar";
const MAX_ANSWER = 2500;

export type WebSearch = (question: string) => Promise<string>;

export function createWebSearch(opts: { apiKey: string; db: Database.Database; fetchFn?: typeof fetch }): WebSearch {
  const { apiKey, db, fetchFn = fetch } = opts;
  return async (question) => {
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
            model: SEARCH_MODEL,
            max_tokens: 600,
            messages: [
              {
                role: "system",
                content:
                  "Answer the question with current facts from the web, in plain text, in under 120 words. No markdown, no citation markers. The asker is in Sydney, Australia: use Australian dollars, metric units and Sydney time unless told otherwise. If you cannot find it, say so.",
              },
              { role: "user", content: question.slice(0, 500) },
            ],
          }),
          signal: AbortSignal.timeout(30_000),
        });
      } catch (err) {
        throw new LlmError(`web search request failed (${(err as Error).name})`);
      }
      const json = (await res.json().catch(() => ({}))) as {
        choices?: { message?: { content?: unknown } }[];
        usage?: { prompt_tokens?: number; completion_tokens?: number };
        error?: { message?: string };
      };
      tokens.inputTokens = json.usage?.prompt_tokens ?? 0;
      tokens.outputTokens = json.usage?.completion_tokens ?? 0;
      if (!res.ok) throw new LlmError(`web search HTTP ${res.status}: ${String(json.error?.message ?? "").slice(0, 150)}`);
      const text = json.choices?.[0]?.message?.content;
      if (typeof text !== "string" || !text.trim()) throw new LlmError("web search gave no answer");
      return text
        .replace(/\[\d+\]/g, "") // citation markers
        .replace(/[*_#`]+/g, "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, MAX_ANSWER);
    } finally {
      recordAiCall(db, tokens, new Date(), "web-search");
    }
  };
}
