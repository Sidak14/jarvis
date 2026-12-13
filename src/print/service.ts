import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { feederLoaded, scan, type ScanOptions } from "./escl";
import { sendPrintJob, type PrintOptions } from "./ipp";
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

export interface PrintService {
  print(file: string, name: string, req: PrintRequest): Promise<PrintOutcome>;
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

export function createPrintService(opts: { host: string; log?: (m: string) => void; now?: () => Date }): PrintService {
  const log = opts.log ?? (() => {});
  const now = opts.now ?? (() => new Date());
  let queue: Promise<unknown> = Promise.resolve();
  const oneAtATime = <T>(job: () => Promise<T>): Promise<T> => {
    const next = queue.then(job, job);
    queue = next.catch(() => {});
    return next;
  };

  return {
    print: (file, name, req) =>
      oneAtATime(async () => {
        const fd = fs.openSync(file, "r");
        const head = Buffer.alloc(16);
        fs.readSync(fd, head, 0, 16, 0);
        fs.closeSync(fd);
        if (!sniff(head)) throw new PrintRefused("I can only print PDFs and pictures (JPEG, PNG, HEIC). That file is something else.");

        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-print-"));
        try {
          const out = path.join(dir, "job.pwg");
          // Colour first: it also tells us how colourful the file is. Rendered again in grey if it should print in black and white.
          let r = await render(file, out, true, req.duplex);
          let color: boolean, colorWhy: string;
          if (req.color === "color") [color, colorWhy] = [true, "as asked"];
          else if (req.color === "mono") [color, colorWhy] = [false, "as asked"];
          else if (looksColourful(r)) [color, colorWhy] = [true, "it has pictures or colour"];
          else [color, colorWhy] = [false, "it looks like a text document"];
          if (!color) r = await render(file, out, false, req.duplex);

          const sheets = Math.ceil(r.pages / (req.duplex ? 2 : 1)) * req.copies;
          if (sheets > MAX_SHEETS) throw new PrintRefused(`That would use ${sheets} sheets (${r.pages} pages x ${req.copies} copies), and my limit is ${MAX_SHEETS} for one request. Nothing was printed.`);

          const options: PrintOptions = { copies: req.copies, color, duplex: req.duplex };
          await sendPrintJob(opts.host, fs.readFileSync(out), options, name, undefined);
          log(`printed ${name}: ${r.pages} pages x ${req.copies}, ${color ? "colour" : "black and white"}, ${req.duplex ? "double" : "single"}-sided`);
          return { pages: r.pages, copies: req.copies, sheets, color, colorWhy, duplex: req.duplex };
        } finally {
          fs.rmSync(dir, { recursive: true, force: true });
        }
      }),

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
