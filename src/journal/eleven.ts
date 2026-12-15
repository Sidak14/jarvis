// The only file that talks to ElevenLabs. The key stays on the server: the browser gets a one-time speech-to-text token (good for one
// connection, 15 minutes) and asks THIS server to speak each sentence, so the key never reaches the page.

const API = "https://api.elevenlabs.io";

export interface ElevenOptions {
  apiKey: string;
  voiceId: string;
  model: string;
  fetchFn?: typeof fetch;
}

export function createEleven(opts: ElevenOptions) {
  const f = opts.fetchFn ?? fetch;

  /** A token the browser uses to open the realtime speech-to-text connection. */
  async function scribeToken(maxSeconds = 1800): Promise<string> {
    const res = await f(`${API}/v1/single-use-token/realtime_scribe?max_session_duration_seconds=${maxSeconds}`, { method: "POST", headers: { "xi-api-key": opts.apiKey }, signal: AbortSignal.timeout(10_000) });
    const json = (await res.json().catch(() => ({}))) as { token?: unknown };
    if (!res.ok || typeof json.token !== "string") throw new Error(`ElevenLabs token request failed (${res.status})`);
    return json.token;
  }

  /** One piece of speech as streamed mp3. The caller passes the body on to the browser. */
  async function speak(text: string, signal?: AbortSignal): Promise<Response> {
    const res = await f(`${API}/v1/text-to-speech/${encodeURIComponent(opts.voiceId)}/stream?output_format=mp3_44100_64`, {
      method: "POST",
      headers: { "xi-api-key": opts.apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({ text, model_id: opts.model }),
      signal: signal ?? AbortSignal.timeout(20_000),
    });
    if (!res.ok || !res.body) throw new Error(`ElevenLabs speech failed (${res.status})`);
    return res;
  }

  /** The voices on the account (id and name), for choosing one. */
  async function voices(): Promise<{ id: string; name: string; labels: Record<string, string> }[]> {
    const res = await f(`${API}/v2/voices?page_size=100`, { headers: { "xi-api-key": opts.apiKey }, signal: AbortSignal.timeout(10_000) });
    const json = (await res.json().catch(() => ({}))) as { voices?: { voice_id?: string; name?: string; labels?: Record<string, string> }[] };
    if (!res.ok) throw new Error(`ElevenLabs voices failed (${res.status})`);
    return (json.voices ?? []).filter((v) => v.voice_id).map((v) => ({ id: v.voice_id!, name: v.name ?? "", labels: v.labels ?? {} }));
  }

  return { scribeToken, speak, voices };
}
export type Eleven = ReturnType<typeof createEleven>;
