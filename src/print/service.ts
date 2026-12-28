import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { feederLoaded, scan, type ScanOptions } from "./escl";
import { sendPrintJob, waitForJob, type PrintOptions } from "./ipp";
import { looksColourful, mergePdfs, render } from "./tool";

// Printing and scanning on the Brother MFC-L8690CDW, one job at a time. Used by the Telegram bot and the dashboard.

/** Most sheets of paper one request may use, and the longest a copy count can be (parse.ts). */
export const MAX_SHEETS = 100;

/** A request that can't be done, with a reason fit to show the owner. */
export class PrintRefused extends Error {}

export interface PrintRequest {
  copies: number;
  color: "auto" | "color" | "mono";
  duplex: boolean;
}
export interface PrintOutcome {
  pages: number;
  copies: number;
  sheets: number;
  color: boolean;
  /** Why: "you asked for it", or what the file looked like. */
  colorWhy: string;
  duplex: boolean;
}

/** One print request as the page shows it. */
export interface PrintJobStatus {
  id: number;
  name: string;
  state: "waiting" | "preparing" | "printing" | "done" | "failed";
  /** The copy being printed (1-based; 0 before it starts) and how many were asked for. */
  copy: number;
  copies: number;
  /** Pages in the document, once known. */
  pages: number | null;
  outcome: PrintOutcome | null;
  error: string | null;
}

export interface PrintService {
  /** Prints and waits until every copy is done (Telegram and the assistant). Joins the same queue as submit. */
  print(file: string, name: string, req: PrintRequest): Promise<PrintOutcome>;
  /** Adds a job to the queue and comes back at once (the dashboard). The file is copied, so the caller may delete it. Throws PrintRefused for a file that isn't a PDF or picture. */
  submit(file: string, name: string, req: PrintRequest): PrintJobStatus;
  /** Waiting and running jobs first, then the last few that finished. */
  jobs(): PrintJobStatus[];
  /** Scans, and returns one PDF. */
  scan(opts: ScanOptions): Promise<{ pdf: Buffer; name: string; source: "Platen" | "Feeder" }>;
}

/** What kind of file this is, from its first bytes (never from its name). */
export function sniff(head: Buffer): "pdf" | "image" | null {
  if (head.subarray(0, 5).toString("latin1") === "%PDF-") return "pdf";
  if (head[0] === 0xff && head[1] === 0xd8) return "image"; // JPEG
  if (head.subarray(0, 4).toString("latin1") === "\x89PNG") return "image";
  if (head.subarray(4, 8).toString("latin1") === "ftyp") return "image"; // HEIC / HEIF
  if (head.subarray(0, 3).toString("latin1") === "GIF" || head.subarray(0, 4).toString("latin1") === "II*\0" || head.subarray(0, 4).toString("latin1") === "MM\0*") return "image";
  return null;
}

/**
 * One print job per copy. The printer was asked for 5 copies (it says it supports up to 99) and printed one: it ignores the copies
 * setting for this kind of job. Separate jobs always work, each starts on a fresh sheet (so double-sided copies never share one), and
 * together they come out collated.
 */
export async function sendCopies(
  doc: Buffer,
  o: PrintOptions,
  name: string,
  send: (doc: Buffer, o: PrintOptions, name: string) => Promise<unknown>,
  onCopy: (copy: number) => void = () => {},
): Promise<void> {
  for (let i = 0; i < o.copies; i++) {
    onCopy(i + 1);
    try {
      await send(doc, { ...o, copies: 1 }, o.copies > 1 ? `${name} (${i + 1} of ${o.copies})` : name);
    } catch (err) {
      if (i === 0) throw err;
      throw new Error(`${i} of ${o.copies} copies were sent to the printer, then it stopped: ${(err as Error).message}`);
    }
  }
}

const KEEP_FINISHED = 8;
const KEEP_MS = 30 * 60_000;
const NOT_PRINTABLE = "I can only print PDFs and pictures (JPEG, PNG, HEIC). That file is something else.";

function sniffFile(file: string): void {
  const fd = fs.openSync(file, "r");
  const head = Buffer.alloc(16);
  fs.readSync(fd, head, 0, 16, 0);
  fs.closeSync(fd);
  if (!sniff(head)) throw new PrintRefused(NOT_PRINTABLE);
}

export interface PrintServiceOptions {
  host: string;
  log?: (m: string) => void;
  now?: () => Date;
  /** The pieces that talk to this computer's tools and the printer; tests give fakes. */
  render?: typeof render;
  /** Sends one copy and comes back when the printer has finished it. */
  sendOne?: (doc: Buffer, o: PrintOptions, name: string) => Promise<unknown>;
}

export function createPrintService(opts: PrintServiceOptions): PrintService {
  const log = opts.log ?? (() => {});
  const now = opts.now ?? (() => new Date());
  const renderFile = opts.render ?? render;
  const sendOne =
    opts.sendOne ??
    (async (doc: Buffer, o: PrintOptions, n: string) => {
      const { jobId } = await sendPrintJob(opts.host, doc, o, n, undefined);
      if (jobId != null) await waitForJob(opts.host, jobId); // so "copy 2 of 5" means the printer has finished copy 1
    });
  let queue: Promise<unknown> = Promise.resolve();
  const oneAtATime = <T>(job: () => Promise<T>): Promise<T> => {
    const next = queue.then(job, job);
    queue = next.catch(() => {});
    return next;
  };

  type Tracked = PrintJobStatus & { finishedAt: number | null };
  const tracked: Tracked[] = [];
  let nextId = 1;
  const snapshot = (j: Tracked): PrintJobStatus => ({ id: j.id, name: j.name, state: j.state, copy: j.copy, copies: j.copies, pages: j.pages, outcome: j.outcome, error: j.error });

  /** Puts a job in the line. `cleanup` runs when it is over, however it ends. */
  function enqueue(file: string, name: string, req: PrintRequest, cleanup?: () => void): { job: Tracked; done: Promise<PrintOutcome> } {
    const job: Tracked = { id: nextId++, name, state: "waiting", copy: 0, copies: req.copies, pages: null, outcome: null, error: null, finishedAt: null };
    tracked.push(job);
    const done = oneAtATime(async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-print-"));
      try {
        job.state = "preparing";
        sniffFile(file);
        const out = path.join(dir, "job.pwg");
        // Colour first: it also tells us how colourful the file is. Rendered again in grey if it should print in black and white.
        let r = await renderFile(file, out, true, req.duplex);
        let color: boolean, colorWhy: string;
        if (req.color === "color") [color, colorWhy] = [true, "as asked"];
        else if (req.color === "mono") [color, colorWhy] = [false, "as asked"];
        else if (looksColourful(r)) [color, colorWhy] = [true, "it has pictures or colour"];
        else [color, colorWhy] = [false, "it looks like a text document"];
        if (!color) r = await renderFile(file, out, false, req.duplex);
        job.pages = r.pages;

        const sheets = Math.ceil(r.pages / (req.duplex ? 2 : 1)) * req.copies;
        if (sheets > MAX_SHEETS) throw new PrintRefused(`That would use ${sheets} sheets (${r.pages} pages x ${req.copies} copies), and my limit is ${MAX_SHEETS} for one request. Nothing was printed.`);

        job.state = "printing";
        const options: PrintOptions = { copies: req.copies, color, duplex: req.duplex };
        await sendCopies(fs.readFileSync(out), options, name, sendOne, (copy) => (job.copy = copy));
        log(`printed ${name}: ${r.pages} pages x ${req.copies}, ${color ? "colour" : "black and white"}, ${req.duplex ? "double" : "single"}-sided`);
        const outcome = { pages: r.pages, copies: req.copies, sheets, color, colorWhy, duplex: req.duplex };
        job.outcome = outcome;
        job.state = "done";
        return outcome;
      } catch (err) {
        job.state = "failed";
        job.error = (err as Error).message;
        throw err;
      } finally {
        job.finishedAt = Date.now();
        fs.rmSync(dir, { recursive: true, force: true });
        cleanup?.();
      }
    });
    done.catch(() => {}); // a job nobody awaits (the dashboard's) must not become an unhandled rejection; its error is in job.error
    return { job, done };
  }

  return {
    print: (file, name, req) => enqueue(file, name, req).done,

    submit(file, name, req) {
      sniffFile(file); // refuse a wrong kind of file now, not later
      const keep = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-queued-"));
      const copy = path.join(keep, "file");
      fs.copyFileSync(file, copy);
      return snapshot(enqueue(copy, name, req, () => fs.rmSync(keep, { recursive: true, force: true })).job);
    },

    jobs() {
      const t = Date.now();
      const finished = tracked.filter((j) => j.finishedAt != null);
      for (const j of finished.slice(0, Math.max(0, finished.length - KEEP_FINISHED)).concat(finished.filter((j) => t - j.finishedAt! > KEEP_MS))) {
        const i = tracked.indexOf(j);
        if (i >= 0) tracked.splice(i, 1);
      }
      return [...tracked.filter((j) => j.finishedAt == null), ...tracked.filter((j) => j.finishedAt != null).reverse()].map(snapshot);
    },

    scan: (s) =>
      oneAtATime(async () => {
        const result = await scan(opts.host, s);
        const d = now();
        const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}-${String(d.getHours()).padStart(2, "0")}${String(d.getMinutes()).padStart(2, "0")}`;
        let pdf = result.documents[0];
        if (result.documents.length > 1) {
          const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-scan-"));
          try {
            const parts = result.documents.map((buf, i) => {
              const p = path.join(dir, `p${String(i).padStart(3, "0")}.pdf`);
              fs.writeFileSync(p, buf);
              return p;
            });
            const merged = path.join(dir, "all.pdf");
            await mergePdfs(parts, merged);
            pdf = fs.readFileSync(merged);
          } finally {
            fs.rmSync(dir, { recursive: true, force: true });
          }
        }
        log(`scanned ${result.documents.length} piece(s) from the ${result.source === "Feeder" ? "document feeder" : "glass"}`);
        return { pdf, name: `scan-${stamp}.pdf`, source: result.source };
      }),
  };
}

export { feederLoaded };
