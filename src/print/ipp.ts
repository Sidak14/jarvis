// A very small IPP client: one operation, Print-Job, with the three options we use (copies, colour, sides).
// IPP is a binary format sent over HTTP. See RFC 8010 (encoding) and RFC 8011 (operations). Nothing here talks to anything but the printer.

export interface PrintOptions {
  copies: number;
  color: boolean;
  /** two-sided, flipped on the long edge */
  duplex: boolean;
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

const TAG = { operation: 0x01, job: 0x02, end: 0x03, integer: 0x21, keyword: 0x44, uri: 0x45, charset: 0x47, language: 0x48, mime: 0x49, name: 0x42 };

function str(tag: number, name: string, value: string): Buffer {
  const n = Buffer.from(name), v = Buffer.from(value);
  const out = Buffer.alloc(1 + 2 + n.length + 2 + v.length);
  out[0] = tag; out.writeUInt16BE(n.length, 1); n.copy(out, 3); out.writeUInt16BE(v.length, 3 + n.length); v.copy(out, 5 + n.length);
  return out;
}
function int(name: string, value: number): Buffer {
  const n = Buffer.from(name);
  const out = Buffer.alloc(1 + 2 + n.length + 2 + 4);
  out[0] = TAG.integer; out.writeUInt16BE(n.length, 1); n.copy(out, 3); out.writeUInt16BE(4, 3 + n.length); out.writeInt32BE(value, 5 + n.length);
  return out;
}

/** The request for Print-Job, followed by the document itself. */
export function buildPrintJob(host: string, document: Buffer, opts: PrintOptions, jobName: string, requestId = 1): Buffer {
  const head = Buffer.from([0x02, 0x00, 0x00, 0x02, 0, 0, 0, 0]); // IPP 2.0, operation Print-Job
  head.writeUInt32BE(requestId, 4);
  return Buffer.concat([
    head,
    Buffer.from([TAG.operation]),
    str(TAG.charset, "attributes-charset", "utf-8"),
    str(TAG.language, "attributes-natural-language", "en"),
    str(TAG.uri, "printer-uri", `ipp://${host}/ipp/print`),
    str(TAG.name, "requesting-user-name", "jarvis"),
    str(TAG.name, "job-name", jobName.replace(/[^\x20-\x7e]/g, "?").slice(0, 100)),
    str(TAG.mime, "document-format", "image/pwg-raster"),
    Buffer.from([TAG.job]),
    int("copies", Math.max(1, Math.min(99, Math.round(opts.copies)))),
    str(TAG.keyword, "sides", opts.duplex ? "two-sided-long-edge" : "one-sided"),
    str(TAG.keyword, "print-color-mode", opts.color ? "color" : "monochrome"),
    Buffer.from([TAG.end]),
    document,
  ]);
}

export class IppError extends Error {}

/** Status of an IPP reply: 0x0000-0x00ff are successes. Returns the code and the job id if the printer gave one. */
export function parseIppResponse(body: Buffer): { status: number; jobId: number | null } {
  if (body.length < 8) throw new IppError("the printer's reply was too short");
  const status = body.readUInt16BE(2);
  let jobId: number | null = null;
  let i = 8;
  while (i < body.length && body[i] !== TAG.end) {
    const tag = body[i++];
    if (tag <= 0x0f) continue; // a group marker
    const nameLen = body.readUInt16BE(i); i += 2;
    const name = body.toString("utf8", i, i + nameLen); i += nameLen;
    const valueLen = body.readUInt16BE(i); i += 2;
    if (name === "job-id" && valueLen === 4) jobId = body.readInt32BE(i);
    i += valueLen;
  }
  return { status, jobId };
}

export async function sendPrintJob(host: string, document: Buffer, opts: PrintOptions, jobName: string, fetchFn: Fetch = fetch): Promise<{ jobId: number | null }> {
  let res: Response;
  try {
    res = await fetchFn(`http://${host}:631/ipp/print`, {
      method: "POST",
      headers: { "Content-Type": "application/ipp" },
      body: new Uint8Array(buildPrintJob(host, document, opts, jobName)),
      signal: AbortSignal.timeout(120_000),
    });
  } catch (err) {
    throw new IppError(`couldn't reach the printer (${(err as Error).name})`);
  }
  if (!res.ok) throw new IppError(`the printer answered HTTP ${res.status}`);
  const { status, jobId } = parseIppResponse(Buffer.from(await res.arrayBuffer()));
  if (status > 0x00ff) throw new IppError(`the printer refused the job (IPP status 0x${status.toString(16).padStart(4, "0")})`);
  return { jobId };
}

/** Is the printer ready: its state (idle / processing / stopped), read with Get-Printer-Attributes. */
export async function printerState(host: string, fetchFn: Fetch = fetch): Promise<"idle" | "processing" | "stopped" | "unknown"> {
  const head = Buffer.from([0x02, 0x00, 0x00, 0x0b, 0, 0, 0, 2]);
  const body = Buffer.concat([
    head,
    Buffer.from([TAG.operation]),
    str(TAG.charset, "attributes-charset", "utf-8"),
    str(TAG.language, "attributes-natural-language", "en"),
    str(TAG.uri, "printer-uri", `ipp://${host}/ipp/print`),
    str(TAG.keyword, "requested-attributes", "printer-state"),
    Buffer.from([TAG.end]),
  ]);
  try {
    const res = await fetchFn(`http://${host}:631/ipp/print`, { method: "POST", headers: { "Content-Type": "application/ipp" }, body: new Uint8Array(body), signal: AbortSignal.timeout(8000) });
    const buf = Buffer.from(await res.arrayBuffer());
    const at = buf.indexOf("printer-state");
    if (at < 0) return "unknown";
    const value = buf.readInt32BE(at + "printer-state".length + 2); // after name: 2-byte length, then the 4-byte enum
    return value === 3 ? "idle" : value === 4 ? "processing" : value === 5 ? "stopped" : "unknown";
  } catch {
    return "unknown";
  }
}

export type JobState = "pending" | "processing" | "canceled" | "aborted" | "completed" | "gone" | "unknown";

/** Where one job is, read with Get-Job-Attributes. "gone" means the printer no longer knows it (it has finished and been forgotten). */
export async function jobState(host: string, jobId: number, fetchFn: Fetch = fetch): Promise<JobState> {
  const head = Buffer.from([0x02, 0x00, 0x00, 0x09, 0, 0, 0, 3]);
  const body = Buffer.concat([
    head,
    Buffer.from([TAG.operation]),
    str(TAG.charset, "attributes-charset", "utf-8"),
    str(TAG.language, "attributes-natural-language", "en"),
    str(TAG.uri, "printer-uri", `ipp://${host}/ipp/print`),
    int("job-id", jobId),
    str(TAG.keyword, "requested-attributes", "job-state"),
    Buffer.from([TAG.end]),
  ]);
  try {
    const res = await fetchFn(`http://${host}:631/ipp/print`, { method: "POST", headers: { "Content-Type": "application/ipp" }, body: new Uint8Array(body), signal: AbortSignal.timeout(8000) });
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length >= 4 && buf.readUInt16BE(2) === 0x0404) return "gone";
    const at = buf.indexOf("job-state\0");
    if (at < 0) return "unknown";
    const value = buf.readInt32BE(at + "job-state".length + 2);
    return value === 3 || value === 4 ? "pending" : value === 5 || value === 6 ? "processing" : value === 7 ? "canceled" : value === 8 ? "aborted" : value === 9 ? "completed" : "unknown";
  } catch {
    return "unknown";
  }
}

/**
 * Waits until the printer has finished a job. Resolves when it is done (or the printer has forgotten it, or can't be asked, or
 * `timeoutMs` passes: the next copy is then simply sent). Throws if the job was cancelled at the printer or failed.
 */
export async function waitForJob(
  host: string,
  jobId: number,
  o: { pollMs?: number; timeoutMs?: number; fetchFn?: Fetch; sleep?: (ms: number) => Promise<void>; now?: () => number } = {},
): Promise<void> {
  const poll = o.pollMs ?? 2000;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = o.now ?? Date.now;
  const until = now() + (o.timeoutMs ?? 10 * 60_000);
  let unknown = 0;
  while (now() < until) {
    const state = await jobState(host, jobId, o.fetchFn);
    if (state === "completed" || state === "gone") return;
    if (state === "canceled") throw new IppError("the job was cancelled at the printer");
    if (state === "aborted") throw new IppError("the printer gave up on the job");
    if (state === "unknown" && ++unknown >= 3) return; // can't be asked: don't hold the queue up for it
    await sleep(poll);
  }
}
