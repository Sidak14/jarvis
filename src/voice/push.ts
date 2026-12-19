import fs from "node:fs";
import path from "node:path";
import { config, ROOT } from "../config";

// `npm run voice:push`: make Vapi match voice/assistant.json plus the tool registry. The code is the source of truth:
// this creates or updates the assistant (and points the phone number at Jarvis), and saves the ids in voice/.vapi-ids.json.
//   npm run voice:push              do it
//   npm run voice:push -- --dry     print what would be sent (secrets hidden), call nothing

const API = "https://api.vapi.ai";
const IDS_FILE = path.join(ROOT, "voice", ".vapi-ids.json");
const dry = process.argv.includes("--dry");

function readIds(): { assistantId?: string; llmCredentialId?: string; journalAssistantId?: string; elevenCredentialId?: string } {
  try {
    return JSON.parse(fs.readFileSync(IDS_FILE, "utf8"));
  } catch {
    return {};
  }
}

/** How Vapi proves itself to Jarvis: a saved credential if there is one, else the same bearer secret as a header. */
function serverAuth(): { credentialId: string } | { headers: Record<string, string> } {
  if (config.VAPI_CREDENTIAL_ID) return { credentialId: config.VAPI_CREDENTIAL_ID };
  return { headers: { Authorization: `Bearer ${config.VAPI_WEBHOOK_SECRET}` } };
}

export function buildAssistant(llmCredentialId?: string, elevenCredentialId?: string): Record<string, unknown> {
  const base = JSON.parse(fs.readFileSync(path.join(ROOT, "voice", "assistant.json"), "utf8")) as Record<string, unknown> & { model: Record<string, unknown> };
  const url = `https://${config.PUBLIC_HOST}${config.VOICE_PATH_PREFIX}`;
  const { systemPrompt, ...model } = base.model as { systemPrompt: string } & Record<string, unknown>;
  // The model is Jarvis itself ("custom LLM"): Vapi does the listening and speaking and asks <prefix>/llm/chat/completions what to say.
  const { extraTools, ...rest } = base as Record<string, unknown> & { extraTools?: unknown[] };
  const server = (path: string) => ({ url: `${url}${path}`, timeoutSeconds: 10, ...serverAuth() });
  return {
    ...rest,
    model: {
      ...model,
      url: `${url}/llm`,
      messages: [{ role: "system", content: systemPrompt }],
      tools: [...(extraTools ?? [])],
    },
    ...(llmCredentialId ? { credentialIds: [llmCredentialId, ...(elevenCredentialId ? [elevenCredentialId] : [])] } : {}),
    server: server("/events"),
  };
}

/** The voice journal's assistant (voice/journal-assistant.json): the same idea, but it talks to <host>/bypass/journal-voice and has no house tools. */
export function buildJournalAssistant(llmCredentialId?: string, elevenCredentialId?: string): Record<string, unknown> {
  const base = JSON.parse(fs.readFileSync(path.join(ROOT, "voice", "journal-assistant.json"), "utf8")) as Record<string, unknown> & { model: Record<string, unknown> };
  const url = `https://${config.PUBLIC_HOST}/bypass/journal-voice`;
  const { systemPrompt, ...model } = base.model as { systemPrompt: string } & Record<string, unknown>;
  return {
    ...base,
    model: { ...model, url: `${url}/llm`, messages: [{ role: "system", content: systemPrompt }] },
    ...(llmCredentialId ? { credentialIds: [llmCredentialId, ...(elevenCredentialId ? [elevenCredentialId] : [])] } : {}),
    server: { url: `${url}/events`, timeoutSeconds: 10, ...serverAuth() },
  };
}

async function vapi(method: string, route: string, body?: unknown): Promise<Record<string, unknown>> {
  const res = await fetch(`${API}${route}`, {
    method,
    headers: { Authorization: `Bearer ${config.VAPI_API_KEY}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Vapi ${method} ${route} answered ${res.status}: ${text.slice(0, 600)}`);
  return text ? (JSON.parse(text) as Record<string, unknown>) : {};
}

/** The same JSON with anything secret hidden, for printing. */
const hide = (v: unknown): unknown => JSON.parse(JSON.stringify(v, (k, x) => (k === "Authorization" ? "Bearer ***" : k === "credentialId" ? "***" : x)));

async function main(): Promise<void> {
  let credentialId = readIds().llmCredentialId;
  if (!dry && !credentialId) {
    // How Vapi proves itself to Jarvis's /llm endpoint: a "custom-llm" credential whose key is sent as the bearer token.
    if (!config.VAPI_API_KEY || !config.VAPI_WEBHOOK_SECRET) throw new Error("VAPI_API_KEY and VAPI_WEBHOOK_SECRET must be set in .env");
    const made = await vapi("POST", "/credential", { provider: "custom-llm", apiKey: config.VAPI_WEBHOOK_SECRET, name: "jarvis-llm" });
    credentialId = String(made.id);
    fs.writeFileSync(IDS_FILE, JSON.stringify({ ...readIds(), llmCredentialId: credentialId }, null, 2) + "\n", { mode: 0o600 });
    console.log("created the credential Vapi uses to call Jarvis's /llm endpoint");
  }
  const assistant = buildAssistant(credentialId ?? (dry ? "(credential id)" : undefined), readIds().elevenCredentialId);
  if (dry) {
    console.log(JSON.stringify(hide(assistant), null, 2));
    console.log(JSON.stringify(hide(buildJournalAssistant(credentialId ?? "(credential id)")), null, 2));
    return;
  }
  if (!config.VAPI_API_KEY) throw new Error("VAPI_API_KEY is not set in .env");
  if (!config.VAPI_WEBHOOK_SECRET) throw new Error("VAPI_WEBHOOK_SECRET is not set in .env");

  const ids = readIds();
  let assistantId = ids.assistantId;
  if (assistantId) {
    await vapi("PATCH", `/assistant/${assistantId}`, assistant);
    console.log(`updated assistant ${assistantId}`);
  } else {
    const created = await vapi("POST", "/assistant", assistant);
    assistantId = String(created.id);
    fs.writeFileSync(IDS_FILE, JSON.stringify({ ...ids, assistantId }, null, 2) + "\n", { mode: 0o600 });
    console.log(`created assistant ${assistantId}`);
  }

  // The voice journal assistant (browser calls only; it has no phone number).
  const journal = buildJournalAssistant(credentialId, readIds().elevenCredentialId);
  let journalId = readIds().journalAssistantId;
  if (journalId) {
    await vapi("PATCH", `/assistant/${journalId}`, journal);
    console.log(`updated journal assistant ${journalId}`);
  } else {
    const created = await vapi("POST", "/assistant", journal);
    journalId = String(created.id);
    fs.writeFileSync(IDS_FILE, JSON.stringify({ ...readIds(), journalAssistantId: journalId }, null, 2) + "\n", { mode: 0o600 });
    console.log(`created journal assistant ${journalId}`);
  }

  // Inbound calls: no fixed assistant on the number, so Vapi asks Jarvis "who is calling?" (assistant-request) and Jarvis
  // answers with the assistant only for my own number. A stranger hears a refusal and never reaches the model.
  if (config.VAPI_PHONE_NUMBER_ID) {
    const number = await vapi("GET", `/phone-number/${config.VAPI_PHONE_NUMBER_ID}`);
    console.log(`phone number: ${String(number.number ?? "?")}, currently ${number.assistantId ? "tied to an assistant" : "no assistant"}`);
    await vapi("PATCH", `/phone-number/${config.VAPI_PHONE_NUMBER_ID}`, {
      assistantId: null,
      server: { url: `https://${config.PUBLIC_HOST}${config.VOICE_PATH_PREFIX}/events`, timeoutSeconds: 8, ...serverAuth() },
    });
    console.log("phone number now asks Jarvis who is calling");
  }
}

main().catch((err) => {
  console.error(`voice:push failed: ${(err as Error).message}`);
  process.exit(1);
});
