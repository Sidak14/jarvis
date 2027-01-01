import type { z } from "zod";

/**
 * How much a tool needs before it runs:
 *  free        runs at once (everything that only reads, and closing the garage)
 *  confirm     the owner must say yes first (on a phone call, the passphrase)
 *  passphrase  the owner must say the passphrase first, on every channel (opening the garage)
 */
export type Gate = "free" | "confirm" | "passphrase";

export interface AgentTool {
  name: string;
  description: string;
  schema: z.ZodType;
  gate: Gate;
  /** What the owner is asked to confirm, in plain words ("print report.pdf, 2 copies, double-sided"). */
  describe?: (args: never) => string;
  /** Runs the tool. Returns text for the model (and, through it, for the owner). Throws only for real faults. */
  run: (args: never, ctx: ToolContext) => Promise<string>;
  /** What to say out loud when the tool starts ("Checking the drive time."), so a call is never silent. Optional. */
  working?: string;
  /** What run() returns is a note for the model ("tell him..."), not words to say to him. */
  forModel?: boolean;
  /** On a call, ask for the passphrase each time, even if it was given earlier on the call (spending money). */
  everyTime?: boolean;
  /** When how much it needs depends on what is asked. Default: `gate`. */
  gateFor?: (args: never, ctx: ToolContext) => Gate;
}

export interface ToolContext {
  now: Date;
  channel: "telegram" | "voice";
  /** The phone call this is part of (voice only). */
  callId?: string;
  /** It is surely him: his own Telegram chat, or a call on which the passphrase was given. */
  trusted?: boolean;
  /** He has just agreed to exactly this (a yes, or the passphrase). Set only by engine.ts when it runs a parked tool. */
  approved?: boolean;
  /** Say something now, before the tool has finished (a progress note). Only used on calls. */
  say?: (text: string) => void;
}

export type Channel = ToolContext["channel"];

/** An error whose message is safe and useful to give the model as the tool result (instead of a bare "that didn't work"). */
export class ToolNote extends Error {}
