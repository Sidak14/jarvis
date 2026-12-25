import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { ROOT } from "../config";
import { mergePdfsLinux, renderLinux, type Rendered } from "./render-linux";

// The helper that turns a PDF or a picture into what the printer accepts, and measures the colour in it.
// On a Mac: tools/pdf2pwg.swift, compiled the first time it is needed (a few seconds), and again when its source changes.
// Anywhere else (the Ubuntu box): Ghostscript, ImageMagick and qpdf, see render-linux.ts.

export type { Rendered };
const MAC = process.platform === "darwin";

const run = promisify(execFile);
const SOURCE = path.join(ROOT, "tools", "pdf2pwg.swift");
const BINARY = path.join(ROOT, "data", "bin", "pdf2pwg");

let building: Promise<void> | null = null;
export async function ensureTool(): Promise<string> {
  const stale = !fs.existsSync(BINARY) || fs.statSync(BINARY).mtimeMs < fs.statSync(SOURCE).mtimeMs;
  if (stale) {
    building ??= (async () => {
      fs.mkdirSync(path.dirname(BINARY), { recursive: true });
      await run("swiftc", ["-O", SOURCE, "-o", BINARY], { timeout: 240_000 });
    })().finally(() => {
      building = null;
    });
    await building;
  }
  return BINARY;
}

/** Render `input` to PWG raster at `output`. Colour or grey; `duplex` turns back sides the way this printer wants them. */
export async function render(input: string, output: string, color: boolean, duplex: boolean): Promise<Rendered> {
  if (!MAC) return renderLinux(input, output, color, duplex, 300);
  const bin = await ensureTool();
  const { stdout } = await run(bin, [input, output, color ? "color" : "gray", duplex ? "1" : "0", "300"], { timeout: 240_000, maxBuffer: 1 << 20 });
  const r = JSON.parse(stdout.trim().split("\n").pop() ?? "{}") as Partial<Rendered>;
  if (typeof r.pages !== "number" || r.pages < 1) throw new Error("couldn't read any pages from that file");
  return { pages: r.pages, colorFraction: r.colorFraction ?? 0, maxPageColorFraction: r.maxPageColorFraction ?? 0 };
}

/** Join several PDFs into one. */
export async function mergePdfs(inputs: string[], output: string): Promise<void> {
  if (!MAC) return mergePdfsLinux(inputs, output);
  const bin = await ensureTool();
  await run(bin, ["--merge", output, ...inputs], { timeout: 120_000 });
}

/** Colourful enough to be worth colour toner: a chart, a picture, a coloured design (not just a coloured heading or link). */
export function looksColourful(r: Rendered): boolean {
  return r.colorFraction > 0.015 || r.maxPageColorFraction > 0.03;
}
