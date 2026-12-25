// PWG raster for the Brother printer, written in TypeScript so it runs anywhere (Linux has no CoreGraphics). The same format as
// tools/pdf2pwg.swift: a "RaS2" file of 1796-byte page headers, each followed by the page's rows in PWG/CUPS line compression.

export const A4_PT = { w: 595, h: 842 };

/** One rendered page: 8-bit grey (1 byte a pixel) or RGB (3 bytes a pixel), rows top to bottom, no padding. */
export interface Bitmap {
  width: number;
  height: number;
  channels: 1 | 3;
  data: Buffer;
}

export interface PageOptions {
  dpi: number;
  duplex: boolean;
  totalPages: number;
}

export const FILE_MAGIC = Buffer.from("RaS2", "latin1");

/** The 1796-byte page header (big-endian), the same fields the Swift helper writes. */
export function pageHeader(width: number, height: number, channels: 1 | 3, o: PageOptions): Buffer {
  const h = Buffer.alloc(1796);
  const put = (off: number, v: number) => h.writeUInt32BE(v >>> 0, off);
  const str = (off: number, s: string) => h.write(s.slice(0, 63), off, "latin1");
  const gray = channels === 1;
  str(0, "PwgRaster");
  put(272, o.duplex ? 1 : 0); // Duplex
  put(276, o.dpi);
  put(280, o.dpi); // HWResolution
  put(292, A4_PT.w);
  put(296, A4_PT.h); // ImagingBoundingBox
  put(340, 1); // NumCopies (copies are an IPP attribute)
  put(352, A4_PT.w);
  put(356, A4_PT.h); // PageSize
  put(372, width);
  put(376, height);
  put(384, 8); // BitsPerColor
  put(388, channels * 8); // BitsPerPixel
  put(392, width * channels); // BytesPerLine
  put(396, 0); // chunked colour order
  put(400, gray ? 18 : 19); // sGray / sRGB
  put(420, channels); // NumColors
  put(452, o.totalPages); // TotalPageCount
  put(456, 1);
  put(460, 1); // CrossFeedTransform, FeedTransform
  put(472, 0xffffff); // AlternatePrimary
  str(1732, "iso_a4_210x297mm");
  return h;
}

/** Turn a page by 180 degrees (this printer wants the back of a duplex sheet that way). */
export function rotate180(b: Bitmap): Bitmap {
  const px = b.channels;
  const n = b.width * b.height;
  const out = Buffer.allocUnsafe(b.data.length);
  for (let i = 0; i < n; i++) b.data.copy(out, (n - 1 - i) * px, i * px, i * px + px);
  return { ...b, data: out };
}

/** Share of the sampled pixels (every 4th pixel of every 4th row) that are clearly coloured. Grey pages are 0. */
export function colourFraction(b: Bitmap): number {
  if (b.channels === 1) return 0;
  let coloured = 0;
  let sampled = 0;
  for (let y = 0; y < b.height; y += 4) {
    for (let x = 0; x < b.width; x += 4) {
      const o = (y * b.width + x) * 3;
      const r = b.data[o], g = b.data[o + 1], bl = b.data[o + 2];
      if (Math.max(r, g, bl) - Math.min(r, g, bl) > 48) coloured++;
      sampled++;
    }
  }
  return sampled ? coloured / sampled : 0;
}

/** PWG/CUPS raster line compression: a repeat count for identical lines, then runs of identical pixels or literal pixels. */
export function compress(b: Bitmap): Buffer {
  const px = b.channels;
  const rowBytes = b.width * px;
  const chunks: Buffer[] = [];
  let out = Buffer.allocUnsafe(rowBytes * 2 + 16);
  let pos = 0;
  const flushIfNeeded = (need: number) => {
    if (pos + need > out.length) {
      chunks.push(out.subarray(0, pos));
      out = Buffer.allocUnsafe(Math.max(rowBytes * 2 + 16, need));
      pos = 0;
    }
  };
  const row = (r: number) => b.data.subarray(r * rowBytes, (r + 1) * rowBytes);
  const samePx = (data: Buffer, a: number, c: number) => {
    for (let k = 0; k < px; k++) if (data[a + k] !== data[c + k]) return false;
    return true;
  };

  let r = 0;
  while (r < b.height) {
    const cur = row(r);
    let same = 1;
    while (r + same < b.height && same < 256 && row(r + same).equals(cur)) same++;
    flushIfNeeded(rowBytes * 2 + 8);
    out[pos++] = same - 1;
    const n = b.width;
    let i = 0;
    while (i < n) {
      let run = 1;
      while (i + run < n && run < 128 && samePx(cur, (i + run) * px, i * px)) run++;
      if (run >= 2) {
        out[pos++] = run - 1;
        cur.copy(out, pos, i * px, i * px + px);
        pos += px;
        i += run;
      } else {
        let lit = 1;
        while (i + lit < n && lit < 128) {
          const a = (i + lit) * px;
          if (i + lit + 1 < n && samePx(cur, a, a + px)) break;
          lit++;
        }
        out[pos++] = lit === 1 ? 0 : 257 - lit;
        cur.copy(out, pos, i * px, (i + lit) * px);
        pos += lit * px;
        i += lit;
      }
    }
    r += same;
  }
  chunks.push(out.subarray(0, pos));
  return Buffer.concat(chunks);
}

/** Read a binary PPM (P6) or PGM (P5) file, as Ghostscript and ImageMagick write them. */
export function readPnm(buf: Buffer): Bitmap {
  let pos = 0;
  const token = (): string => {
    for (;;) {
      while (pos < buf.length && /\s/.test(String.fromCharCode(buf[pos]))) pos++;
      if (buf[pos] === 0x23) {
        while (pos < buf.length && buf[pos] !== 0x0a) pos++;
        continue;
      }
      break;
    }
    const start = pos;
    while (pos < buf.length && !/\s/.test(String.fromCharCode(buf[pos]))) pos++;
    return buf.toString("latin1", start, pos);
  };
  const magic = token();
  if (magic !== "P6" && magic !== "P5") throw new Error(`not a binary PPM/PGM (${magic})`);
  const width = Number(token());
  const height = Number(token());
  const max = Number(token());
  if (!(width > 0 && height > 0) || max !== 255) throw new Error("unsupported PPM/PGM");
  pos++; // the single whitespace byte after maxval
  const channels = magic === "P6" ? 3 : 1;
  const data = buf.subarray(pos, pos + width * height * channels);
  if (data.length !== width * height * channels) throw new Error("PPM/PGM is cut short");
  return { width, height, channels, data };
}
