import fs from "node:fs";
import net from "node:net";
import Database from "better-sqlite3";
import { claim, PAYMENT_SITES, setPurchase } from "./purchases";
import { readCard, socketPath } from "./store";

// The filling program. Chrome starts it for the card-filler extension (native messaging: length-prefixed JSON on stdin and stdout).
// Jarvis asks it, over a socket only this user can open, to fill purchase N. It checks the approval itself, has the extension look
// for the card boxes on the right site, and only then reads the card and hands it over. Jarvis is told "filled", never the number.

type Reply = { ok?: boolean; error?: string; [k: string]: unknown };

const waiting = new Map<number, (r: Reply) => void>();
let nextId = 1;

function toExtension(msg: Record<string, unknown>, ms = 6_000): Promise<Reply> {
  const id = nextId++;
  const body = Buffer.from(JSON.stringify({ ...msg, id }));
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length);
  return new Promise((resolve) => {
    const timer = setTimeout(() => (waiting.delete(id), resolve({ error: "the browser didn't answer" })), ms);
    waiting.set(id, (r) => (clearTimeout(timer), waiting.delete(id), resolve(r)));
    process.stdout.write(Buffer.concat([head, body]));
  });
}

async function fill(db: Database.Database, id: number): Promise<Reply> {
  const p = claim(db, id, new Date());
  if (!p) return { error: "there is no fresh approval for that" };
  const end = (status: "failed" | "unclear", error: string): Reply => (setPurchase(db, id, status, new Date()), { error });
  const where = { pageHost: p.page_host, shop: p.shop, paymentSites: PAYMENT_SITES };
  const found = await toExtension({ op: "probe", ...where, amount: p.shown });
  if (!found.ok) return end("failed", String(found.error));
  let card;
  try {
    card = readCard();
  } catch {
    return end("failed", "no card is saved, or its file can't be read");
  }
  const done = await toExtension({ op: "fill", plan: found.plan, card });
  if (!done.ok) {
    await toExtension({ op: "clear" }, 3_000);
    return end("failed", String(done.error));
  }
  setPurchase(db, id, "filled", new Date());
  return { ok: true, filled: done.filled };
}

function main(): void {
  const db = new Database(process.env.JARVIS_DB!, { fileMustExist: true });
  db.pragma("busy_timeout = 3000");

  let buf = Buffer.alloc(0);
  process.stdin.on("data", (d: Buffer) => {
    buf = Buffer.concat([buf, d]);
    while (buf.length >= 4 && buf.length >= 4 + buf.readUInt32LE(0)) {
      const len = buf.readUInt32LE(0);
      const msg = JSON.parse(buf.subarray(4, 4 + len).toString("utf8")) as Reply & { id: number };
      buf = buf.subarray(4 + len);
      waiting.get(msg.id)?.(msg);
    }
  });

  const sock = socketPath();
  fs.rmSync(sock, { force: true });
  const server = net.createServer((c) => {
    let text = "";
    c.on("error", () => {});
    c.on("data", (d) => {
      text += d;
      if (!text.includes("\n")) return;
      let req: { op?: string; id?: number };
      try {
        req = JSON.parse(text);
      } catch {
        return void c.end();
      }
      text = "";
      const work = req.op === "fill" ? fill(db, Number(req.id)) : req.op === "clear" ? toExtension({ op: "clear" }, 3_000) : toExtension({ op: "ping" }, 3_000);
      void work.catch((): Reply => ({ error: "the filling program failed" })).then((r) => c.end(`${JSON.stringify(r)}\n`));
    });
  });
  process.umask(0o177);
  server.listen(sock);
  // Chrome closed, or the extension reloaded: go. The socket is left for the next one to replace.
  process.stdin.on("end", () => process.exit(0));
}

if (require.main === module) main();
