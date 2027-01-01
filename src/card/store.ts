import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { luhn } from "./mask";

// The saved card: one file only this user can read, outside the project (so not on GitHub, in the database or in the monthly
// backup email). Only the save-card command (cli.ts) writes it and only the filling program (host.ts) reads the number.

export interface Card {
  number: string;
  month: string;
  year: string;
  cvc: string;
  name: string;
}

export const payDir = (): string => process.env.JARVIS_PAY_DIR ?? path.join(os.homedir(), ".config", "jarvis-pay");
export const cardPath = (): string => path.join(payDir(), "card.json");
export const socketPath = (): string => path.join(payDir(), "fill.sock");

/** What is wrong with these details, or null. */
export function cardProblem(c: Card, now: Date): string | null {
  if (!/^\d{13,19}$/.test(c.number) || !luhn(c.number)) return "that card number isn't right";
  if (!/^(0[1-9]|1[0-2])$/.test(c.month) || !/^20\d\d$/.test(c.year)) return "the expiry date isn't right";
  if (new Date(Number(c.year), Number(c.month), 1) <= now) return "that card has expired";
  if (!/^\d{3,4}$/.test(c.cvc)) return "the security code isn't right";
  if (!c.name.trim()) return "the name is empty";
  return null;
}

export function saveCard(c: Card): void {
  fs.mkdirSync(payDir(), { recursive: true, mode: 0o700 });
  fs.chmodSync(payDir(), 0o700);
  const tmp = `${cardPath()}.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(c), { mode: 0o600 });
  fs.renameSync(tmp, cardPath());
}

export const cardSaved = (): boolean => fs.existsSync(cardPath());
export const deleteCard = (): void => fs.rmSync(cardPath(), { force: true });

export function readCard(): Card {
  if (fs.statSync(cardPath()).mode & 0o077) throw new Error("other users can read the card file");
  return JSON.parse(fs.readFileSync(cardPath(), "utf8")) as Card;
}
