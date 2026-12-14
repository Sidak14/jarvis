import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ROOT } from "../config";
import { itemsJs, kindOf, otherJs, planTimeline, timeFromExif, timeFromName, type Entry, type TimelineConfig } from "./build";

// npm run timeline:build -- "<folder of photos and videos>" [--out <folder>] [--dry]
// Makes the photo timeline's files from the originals: view/NNN.jpg (1800 px), view/NNN.mp4 (720 p), thumbs/NNN.jpg, data.js, other.js,
// and a copy of index.html. It uses the Mac's own tools (sips, avconvert, qlmanage), so it only runs on a Mac. It writes to
// data/timeline-build by default, never over the live data/timeline: look at it, then swap the folders yourself.
// What it needs: data/timeline/timeline.json (the weekend's start and end, each file's time, files to leave out).

const LIVE = path.join(ROOT, "data", "timeline");

function run(cmd: string, args: string[]): string {
  return execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 15 * 60_000 });
}

function cameraTime(file: string, kind: "photo" | "video"): string | null {
  try {
    if (kind === "photo") return timeFromExif(run("sips", ["-g", "creation", file]));
    // Spotlight prints UTC ("2026-12-07 11:27:13 +0000"); read it as the instant it is.
    const t = run("mdls", ["-raw", "-name", "kMDItemContentCreationDate", file]).trim();
    return /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d [+-]\d{4}$/.test(t) ? new Date(t.replace(" ", "T").replace(" ", "")).toISOString() : null;
  } catch {
    return null;
  }
}

/** A video's length in seconds. afinfo cannot open a clip with no sound, so Spotlight is asked about the original as well. */
function duration(converted: string, original: string): number | null {
  const tries = [
    () => /estimated duration: ([\d.]+)/.exec(run("afinfo", [converted]))?.[1],
    () => run("mdls", ["-raw", "-name", "kMDItemDurationSeconds", original]).trim(),
    () => run("mdls", ["-raw", "-name", "kMDItemDurationSeconds", converted]).trim(),
  ];
  for (const t of tries) {
    try {
      const n = Number(t());
      if (Number.isFinite(n) && n > 0) return n;
    } catch { /* try the next */ }
  }
  console.warn(`\nNo length for ${path.basename(original)}`);
  return null;
}

const sha1 = (file: string) => createHash("sha1").update(fs.readFileSync(file)).digest("hex");

function main(): void {
  const args = process.argv.slice(2);
  const src = args.find((a) => !a.startsWith("--") && args[args.indexOf(a) - 1] !== "--out");
  const outIdx = args.indexOf("--out");
  const out = path.resolve(outIdx >= 0 ? args[outIdx + 1] : path.join(ROOT, "data", "timeline-build"));
  const dry = args.includes("--dry");
  if (!src || !fs.existsSync(src)) {
    console.error('Usage: npm run timeline:build -- "<folder of originals>" [--out <folder>] [--dry]');
    process.exit(1);
  }
  const configPath = path.join(LIVE, "timeline.json");
  if (!fs.existsSync(configPath)) {
    console.error(`${configPath} is missing. It holds the weekend's start/end ("from", "to"), each file's time ("times") and files to leave out ("skip"). The backup has a copy.`);
    process.exit(1);
  }
  const cfg = JSON.parse(fs.readFileSync(configPath, "utf8")) as TimelineConfig;

  // 1. the files and their times
  const guessed: string[] = [];
  const entries: Entry[] = [];
  const seen = new Map<string, string>();
  const duplicates: string[] = [];
  for (const name of fs.readdirSync(src).sort()) {
    const file = path.join(src, name);
    const kind = kindOf(name);
    if (!kind || name.startsWith(".") || !fs.statSync(file).isFile()) continue;
    if (!cfg.skip.includes(name)) {
      const h = sha1(file);
      const same = seen.get(h);
      if (same) { duplicates.push(`${name} (same as ${same})`); cfg.skip.push(name); continue; }
      seen.set(h, name);
    }
    let time: string | null = cfg.times[name] ?? timeFromName(name);
    if (!time) {
      time = cameraTime(file, kind);
      if (time) guessed.push(`${name}  ${time}`);
    }
    if (!time) { console.error(`No time for ${name}: add it to timeline.json under "times".`); process.exit(1); }
    cfg.times[name] = time;
    entries.push({ name, time, kind, dur: null });
  }
  const plan = planTimeline(entries, cfg);
  console.log(`${plan.items.length} on the timeline, ${plan.other.length} in other, ${plan.skipped.length} left out.`);
  if (duplicates.length) console.log(`Skipped duplicates (added to "skip"):\n  ${duplicates.join("\n  ")}`);
  if (guessed.length) console.log(`Times guessed from the camera (check them, then they are saved in timeline.json):\n  ${guessed.join("\n  ")}`);
  if (dry) return;

  // 2. the media
  fs.mkdirSync(path.join(out, "view"), { recursive: true });
  fs.mkdirSync(path.join(out, "thumbs"), { recursive: true });
  const failed: string[] = [];
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "timeline-"));
  try {
    for (const e of [...plan.items, ...plan.other]) {
      try {
      const from = path.join(src, e.name);
      const view = path.join(out, e.view);
      const thumb = path.join(out, e.thumb);
      if (e.kind === "photo") {
        run("sips", ["-s", "format", "jpeg", "-s", "formatOptions", "80", "-Z", "1800", from, "--out", view]);
        run("sips", ["-s", "format", "jpeg", "-s", "formatOptions", "70", "-Z", "240", view, "--out", thumb]);
      } else {
        fs.rmSync(view, { force: true });
        run("avconvert", ["--source", from, "--output", view, "--preset", "Preset1280x720", "--replace"]);
        e.dur = duration(view, from);
        run("qlmanage", ["-t", "-s", "320", "-o", tmp, from]);
        run("sips", ["-s", "format", "jpeg", "-s", "formatOptions", "70", "-Z", "320", path.join(tmp, `${path.basename(from)}.png`), "--out", thumb]);
      }
      process.stdout.write(".");
      } catch (err) {
        failed.push(`${e.name}: ${String((err as { stderr?: string }).stderr || (err as Error).message).trim().split("\n")[0]}`);
        process.stdout.write("x");
      }
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log("");
  if (failed.length) {
    console.error(`These ${failed.length} file(s) could not be made, so data.js was not written (fix or add them to "skip" in timeline.json, then run again):\n  ${failed.join("\n  ")}`);
    process.exit(1);
  }

  // 3. the data and the page
  fs.writeFileSync(path.join(out, "data.js"), itemsJs(plan.items));
  fs.writeFileSync(path.join(out, "other.js"), otherJs(plan.other));
  if (fs.existsSync(path.join(LIVE, "index.html"))) fs.copyFileSync(path.join(LIVE, "index.html"), path.join(out, "index.html"));
  else console.log("There is no data/timeline/index.html to copy: restore the page from the backup (it is index.html.txt in the archive).");
  fs.writeFileSync(configPath, `${JSON.stringify(cfg, null, 1)}\n`);
  fs.copyFileSync(configPath, path.join(out, "timeline.json"));
  console.log(`Done: ${out}\nLook at it, then swap it in:  mv data/timeline data/timeline-old && mv data/timeline-build data/timeline`);
}

main();
