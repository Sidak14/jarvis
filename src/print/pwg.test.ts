import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { colourFraction, compress, pageHeader, readPnm, rotate180, type Bitmap } from "./pwg";

/** The printer's side: undo the PWG line compression. */
function decompress(buf: Buffer, width: number, height: number, px: number): Buffer {
  const out = Buffer.alloc(width * height * px);
  let pos = 0;
  let y = 0;
  while (y < height) {
    const repeat = buf[pos++] + 1;
    const line = Buffer.alloc(width * px);
    let x = 0;
    while (x < width) {
      const n = buf[pos++];
      if (n <= 127) {
        const pixel = buf.subarray(pos, pos + px);
        pos += px;
        for (let k = 0; k <= n; k++) pixel.copy(line, (x + k) * px);
        x += n + 1;
      } else {
        const count = 257 - n;
        buf.copy(line, x * px, pos, pos + count * px);
        pos += count * px;
        x += count;
      }
    }
    for (let k = 0; k < repeat; k++) line.copy(out, (y + k) * width * px);
    y += repeat;
  }
  assert.equal(pos, buf.length, "no bytes left over");
  return out;
}

function bitmap(width: number, height: number, channels: 1 | 3, fill: (x: number, y: number) => number[]): Bitmap {
  const data = Buffer.alloc(width * height * channels);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) Buffer.from(fill(x, y)).copy(data, (y * width + x) * channels);
  return { width, height, channels, data };
}

describe("PWG raster", () => {
  it("compresses lines so the printer gets back exactly the same pixels", () => {
    const cases: Bitmap[] = [
      bitmap(300, 300, 3, () => [255, 255, 255]), // blank: more identical lines than one repeat count holds
      bitmap(301, 40, 3, (x, y) => [(x * 7 + y) & 255, (x * 13) & 255, (y * 3) & 255]), // noise: long literal runs
      bitmap(200, 30, 1, (x, y) => [x < 100 ? 0 : (x + y) & 255]), // grey, runs then literals
      bitmap(3, 2, 3, (x) => [x, x, x]),
      bitmap(1, 1, 1, () => [7]),
    ];
    for (const b of cases) assert.deepEqual(decompress(compress(b), b.width, b.height, b.channels), b.data);
  });

  it("writes the page header fields the Brother reads", () => {
    const h = pageHeader(2479, 3508, 3, { dpi: 300, duplex: true, totalPages: 4 });
    assert.equal(h.length, 1796);
    assert.equal(h.toString("latin1", 0, 9), "PwgRaster");
    assert.equal(h.readUInt32BE(272), 1);
    assert.equal(h.readUInt32BE(276), 300);
    assert.equal(h.readUInt32BE(372), 2479);
    assert.equal(h.readUInt32BE(376), 3508);
    assert.equal(h.readUInt32BE(388), 24);
    assert.equal(h.readUInt32BE(392), 2479 * 3);
    assert.equal(h.readUInt32BE(400), 19, "sRGB");
    assert.equal(h.readUInt32BE(452), 4);
    assert.equal(h.toString("latin1", 1732, 1748), "iso_a4_210x297mm");
    assert.equal(pageHeader(10, 10, 1, { dpi: 300, duplex: false, totalPages: 1 }).readUInt32BE(400), 18, "sGray");
  });

  it("turns a back side by 180 degrees", () => {
    const b = bitmap(2, 2, 1, (x, y) => [y * 2 + x]);
    assert.deepEqual([...rotate180(b).data], [3, 2, 1, 0]);
  });

  it("measures colour, and grey is never colour", () => {
    assert.equal(colourFraction(bitmap(40, 40, 3, () => [255, 255, 255])), 0);
    assert.equal(colourFraction(bitmap(40, 40, 3, () => [200, 0, 0])), 1);
    assert.equal(colourFraction(bitmap(40, 40, 1, () => [0])), 0);
  });

  it("reads the PPM and PGM files Ghostscript and ImageMagick write", () => {
    const ppm = Buffer.concat([Buffer.from("P6\n# made by gs\n2 1\n255\n", "latin1"), Buffer.from([1, 2, 3, 4, 5, 6])]);
    assert.deepEqual(readPnm(ppm), { width: 2, height: 1, channels: 3, data: Buffer.from([1, 2, 3, 4, 5, 6]) });
    const pgm = Buffer.concat([Buffer.from("P5 1 2 255\n", "latin1"), Buffer.from([9, 8])]);
    assert.deepEqual(readPnm(pgm), { width: 1, height: 2, channels: 1, data: Buffer.from([9, 8]) });
    assert.throws(() => readPnm(Buffer.from("P6\n2 2\n255\n\x01", "latin1")), /cut short/);
  });
});
