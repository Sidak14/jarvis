import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { ROOT } from "../config";

const run = promisify(execFile);

export const PHOTO_DIR = path.join(ROOT, "data", "gym");
export const MAX_PHOTO_BYTES = 12 * 1024 * 1024;
const MAX_SIDE = 1600;

/** What the bytes really are (the file name and the browser's type are not trusted). */
export function sniff(b: Buffer): "jpeg" | "png" | "heic" | null {
  if (b.length > 12 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpeg";
  if (b.length > 12 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (b.length > 12 && b.subarray(4, 8).toString("latin1") === "ftyp" && /^(heic|heix|hevc|mif1|msf1)/.test(b.subarray(8, 12).toString("latin1"))) return "heic";
  return null;
}

/** A name that is safe to put in a URL and on disk: 24 hex characters and .jpg. */
export const isPhotoFile = (name: string): boolean => /^[a-f0-9]{24}\.jpg$/.test(name);

/**
 * Check the image, shrink it (if bigger) to 1600 px on the long side as a JPEG (phone photos are several MB, and HEIC does not open in
 * every browser), and save it under a random name. Uses macOS `sips`, or ImageMagick on Linux. Returns the file name, or throws if it is not a usable image.
 */
export async function savePhoto(bytes: Buffer): Promise<string> {
  const type = sniff(bytes);
  if (!type) throw new Error("Only JPEG, PNG or HEIC photos please.");
  if (bytes.length > MAX_PHOTO_BYTES) throw new Error("That photo is too big (12 MB max).");
  fs.mkdirSync(PHOTO_DIR, { recursive: true });
  const id = randomBytes(12).toString("hex");
  const input = path.join(PHOTO_DIR, `${id}.upload`);
  const output = path.join(PHOTO_DIR, `${id}.jpg`);
  fs.writeFileSync(input, bytes, { mode: 0o600 });
  try {
    if (process.platform === "darwin") {
      // -Z would also enlarge a small image, so only ask for it when the photo is bigger than the limit.
      const { stdout } = await run("sips", ["-g", "pixelWidth", "-g", "pixelHeight", input], { timeout: 30_000 });
      const sizes = [...stdout.matchAll(/pixel(?:Width|Height): (\d+)/g)].map((m) => Number(m[1]));
      const shrink = Math.max(...sizes) > MAX_SIDE ? ["-Z", String(MAX_SIDE)] : [];
      await run("sips", ["-s", "format", "jpeg", "-s", "formatOptions", "75", ...shrink, input, "--out", output], { timeout: 30_000 });
    } else {
      // ImageMagick (Ubuntu 24.04 ships version 6 as `convert`). "1600x1600>" only ever shrinks.
      const cmd = await run("magick", ["-version"]).then(() => "magick", () => "convert");
      await run(cmd, [`${input}[0]`, "-auto-orient", "-resize", `${MAX_SIDE}x${MAX_SIDE}>`, "-quality", "75", "-strip", `jpeg:${output}`], { timeout: 30_000 });
    }
    if (!fs.existsSync(output)) throw new Error("no output");
  } catch {
    throw new Error("Could not read that photo. Try another one.");
  } finally {
    fs.rmSync(input, { force: true });
  }
  return `${id}.jpg`;
}
