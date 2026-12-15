import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { HevyWorkout } from "./store";

// Hevy has no key for us, but Gurveer's Claude account has the Hevy connector. So we start a short, read-only Claude run and ask it
// for the last few weeks of workouts as JSON. Only the one read tool is allowed: the connector's create/update tools are not.

const READ_TOOL = "mcp__claude_ai_Hevy__get_user_workouts";

export const PROMPT = `Use the Hevy tool to get my workouts from the last 35 days (read only; change nothing). Reply with ONLY a JSON object, no other text and no code fence:
{"workouts":[{"id":"<workout id>","title":"<title>","start":"<ISO start time>","end":"<ISO end time or null>","exercises":[{"name":"<exercise>","sets":[{"kg":<number or null>,"reps":<number or null>}]}]}]}
If there are no workouts, reply {"workouts":[]}. Convert weights to kg.`;

/** Pull the workouts out of the model's answer (it may wrap the JSON in text). Returns null if there is no usable JSON. */
export function parseWorkouts(text: string): HevyWorkout[] | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
  const list = (raw as { workouts?: unknown }).workouts;
  if (!Array.isArray(list)) return null;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const out: HevyWorkout[] = [];
  for (const w of list as Record<string, unknown>[]) {
    const started = typeof w.start === "string" ? Date.parse(w.start) : NaN;
    if (!w || typeof w.id !== "string" || Number.isNaN(started)) continue;
    const exercises = Array.isArray(w.exercises) ? (w.exercises as Record<string, unknown>[]).map((e) => ({ name: String(e.name ?? "").slice(0, 80), sets: Array.isArray(e.sets) ? (e.sets as Record<string, unknown>[]).map((s) => ({ kg: num(s.kg), reps: num(s.reps) })) : [] })) : [];
    out.push({ id: w.id.slice(0, 80), title: String(w.title ?? "Workout").slice(0, 80), startedAt: new Date(started).toISOString(), endedAt: typeof w.end === "string" && !Number.isNaN(Date.parse(w.end)) ? new Date(w.end).toISOString() : null, exercises });
  }
  return out;
}

export type RunClaude = (prompt: string) => Promise<string>;

export const runClaude: RunClaude = (prompt) =>
  new Promise((resolve, reject) => {
    const bin = process.env.CLAUDE_BIN ?? path.join(os.homedir(), ".local", "bin", "claude");
    const cwd = path.join(os.tmpdir(), "jarvis-hevy"); // an empty folder, so no project files are loaded
    fs.mkdirSync(cwd, { recursive: true });
    execFile(bin, ["-p", prompt, "--allowedTools", READ_TOOL, "--output-format", "text"], { cwd, timeout: 180_000, maxBuffer: 4_000_000 }, (err, stdout, stderr) => {
      if (err) reject(new Error(`claude run failed: ${(stderr || err.message).slice(0, 300)}`));
      else resolve(stdout);
    });
  });

export async function fetchWorkouts(run: RunClaude = runClaude): Promise<HevyWorkout[]> {
  const text = await run(PROMPT);
  const workouts = parseWorkouts(text);
  if (!workouts) throw new Error(`Hevy answer was not usable: ${text.slice(0, 200)}`);
  return workouts;
}
