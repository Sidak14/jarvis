import net from "node:net";
import { socketPath } from "./store";

/** Jarvis's side of the filling program (host.ts). */
export interface Filler {
  fill(id: number): Promise<{ ok?: boolean; filled?: string[]; error?: string }>;
  clear(): Promise<void>;
}

export function ask(msg: Record<string, unknown>, ms = 20_000): Promise<{ ok?: boolean; filled?: string[]; error?: string }> {
  return new Promise((resolve) => {
    let text = "";
    const c = net.connect(socketPath());
    const off = (error: string) => (c.destroy(), resolve({ error }));
    c.setTimeout(ms, () => off("the filling program didn't answer"));
    c.on("error", () => off("the card filler isn't running in Chrome"));
    c.on("connect", () => c.write(`${JSON.stringify(msg)}\n`));
    c.on("data", (d) => (text += d));
    c.on("end", () => {
      try {
        resolve(JSON.parse(text));
      } catch {
        resolve({ error: "the filling program gave no answer" });
      }
    });
  });
}

export const filler: Filler = { fill: (id) => ask({ op: "fill", id }), clear: async () => void (await ask({ op: "clear" }, 5_000)) };
