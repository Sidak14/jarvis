import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { A4_PT, FILE_MAGIC, colourFraction, compress, pageHeader, readPnm, rotate180, type Bitmap } from "./pwg";

// Printing on Linux (the Lenovo running Ubuntu): what tools/pdf2pwg.swift does on the Mac, with standard packages instead of
// CoreGraphics. Ghostscript draws each PDF page onto an A4 bitmap (fitted, landscape pages turned), ImageMagick does the same
// for a picture (with a 5 mm margin), and src/print/pwg.ts measures the colour and writes the PWG raster.
//   sudo apt install ghostscript imagemagick qpdf

const run = promisify(execFile);

export interface Rendered {
  pages: number;
  /** Share of the sampled pixels that are coloured, over all pages; and on the most colourful page. */
  colorFraction: number;
  maxPageColorFraction: number;
}

const isPdf = (file: string) => {
  const fd = fs.openSync(file, "r");
  try {
    const head = Buffer.alloc(5);
    fs.readSync(fd, head, 0, 5, 0);
    return head.toString("latin1") === "%PDF-";
  } finally {
    fs.closeSync(fd);
  }
};

let magickCmd: Promise<string> | null = null;
/** ImageMagick 7 is `magick`; Ubuntu 24.04 ships ImageMagick 6, which is `convert`. */
function magick(): Promise<string> {
  magickCmd ??= run("magick", ["-version"]).then(
    () => "magick",
    () => "convert",
  );
  return magickCmd;
}

async function pdfToBitmaps(input: string, dir: string, color: boolean, dpi: number): Promise<string[]> {
  await run(
    "gs",
    [
      "-q", "-dSAFER", "-dBATCH", "-dNOPAUSE",
      `-sDEVICE=${color ? "ppmraw" : "pgmraw"}`,
      `-r${dpi}`,
      `-dDEVICEWIDTHPOINTS=${A4_PT.w}`, `-dDEVICEHEIGHTPOINTS=${A4_PT.h}`, "-dFIXEDMEDIA",
      "-dPDFFitPage", "-dUseCropBox",
      "-dTextAlphaBits=4", "-dGraphicsAlphaBits=4",
      `-sOutputFile=${path.join(dir, "p-%05d.pnm")}`,
      input,
    ],
    { timeout: 240_000, maxBuffer: 1 << 20 },
  );
  return fs.readdirSync(dir).filter((f) => /^p-\d+\.pnm$/.test(f)).sort().map((f) => path.join(dir, f));
}

async function imageToBitmap(input: string, dir: string, color: boolean, dpi: number): Promise<string[]> {
  const W = Math.round((A4_PT.w * dpi) / 72);
  const H = Math.round((A4_PT.h * dpi) / 72);
  const margin = Math.round((14 * dpi) / 72); // 5 mm, as on the Mac
  const out = path.join(dir, `p-00001.${color ? "ppm" : "pgm"}`);
  await run(
    await magick(),
    [
      `${input}[0]`,
      "-auto-orient",
      "-background", "white", "-alpha", "remove", "-alpha", "off",
      "-rotate", "90>", // landscape pictures are turned so they use the sheet
      "-resize", `${W - 2 * margin}x${H - 2 * margin}`,
      "-gravity", "center", "-extent", `${W}x${H}`,
      ...(color ? ["-colorspace", "sRGB", "-type", "TrueColor"] : ["-colorspace", "Gray"]),
      "-depth", "8",
      `${color ? "ppm" : "pgm"}:${out}`,
    ],
    { timeout: 240_000, maxBuffer: 1 << 20 },
  );
  return [out];
}

/** Render `input` (PDF or picture) to PWG raster at `output`. */
export async function renderLinux(input: string, output: string, color: boolean, duplex: boolean, dpi = 300): Promise<Rendered> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-print-"));
  try {
    const files = isPdf(input) ? await pdfToBitmaps(input, dir, color, dpi) : await imageToBitmap(input, dir, color, dpi);
    if (!files.length) throw new Error("couldn't read any pages from that file");
    const fd = fs.openSync(output, "w");
    let sum = 0;
    let worst = 0;
    try {
      fs.writeSync(fd, FILE_MAGIC);
      files.forEach((file, index) => {
        let page: Bitmap = readPnm(fs.readFileSync(file));
        fs.rmSync(file, { force: true });
        const frac = colourFraction(page);
        sum += frac;
        worst = Math.max(worst, frac);
        if (duplex && index % 2 === 1) page = rotate180(page);
        fs.writeSync(fd, pageHeader(page.width, page.height, page.channels, { dpi, duplex, totalPages: files.length }));
        fs.writeSync(fd, compress(page));
      });
    } finally {
      fs.closeSync(fd);
    }
    // Every page has the same number of samples (all A4 at one dpi), so the overall share is the mean of the pages.
    return { pages: files.length, colorFraction: color ? sum / files.length : 0, maxPageColorFraction: color ? worst : 0 };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Join several PDFs into one, losslessly (qpdf). */
export async function mergePdfsLinux(inputs: string[], output: string): Promise<void> {
  await run("qpdf", ["--empty", "--pages", ...inputs, "--", output], { timeout: 120_000 });
}
