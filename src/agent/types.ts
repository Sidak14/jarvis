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
}

export interface ToolContext {
  now: Date;
  channel: "telegram" | "voice";
  /** The phone call this is part of (voice only). */
  callId?: string;
}

export type Channel = ToolContext["channel"];
