import tls from "node:tls";
import { sydneyDate } from "./build";

// A very small Gmail IMAP client: just enough to find Jarvis's own backup emails and move old ones to the Trash (Gmail keeps the
// Trash for 30 days). It logs in with the same app password the SMTP sender uses. It can only do these three things.

export interface ImapConfig {
  host: string;
  port?: number;
  user: string;
  password: string;
}
export interface MailRef {
  uid: number;
  subject: string;
  from: string;
  to: string;
}
/** What the backup job needs from the mailbox (the real one is below; tests give a fake). */
export interface Mailbox {
  find(): Promise<MailRef[]>;
  trash(uids: number[]): Promise<void>;
}

const quote = (s: string) => `"${s.replace(/[\\"]/g, (c) => `\\${c}`)}"`;
const SUBJECT = /^Jarvis backup (\d{4}-\d{2}-\d{2})\b/;

/** Reads the FETCH answers of `UID FETCH ... (UID BODY.PEEK[HEADER.FIELDS (SUBJECT FROM TO)])`. */
export function parseFetch(text: string): MailRef[] {
  const out: MailRef[] = [];
  const head = /\* \d+ FETCH \(UID (\d+) BODY\[[^\]]*\] \{(\d+)\}\r\n/g;
  let m: RegExpExecArray | null;
  while ((m = head.exec(text))) {
    const start = head.lastIndex;
    const raw = text.slice(start, start + Number(m[2]));
    head.lastIndex = start + Number(m[2]);
    const unfolded = raw.replace(/\r\n[ \t]+/g, " ");
    const field = (name: string) => new RegExp(`^${name}:[ \\t]*(.*)$`, "im").exec(unfolded)?.[1].trim() ?? "";
    out.push({ uid: Number(m[1]), subject: field("Subject"), from: field("From"), to: field("To") });
  }
  return out;
}

/** The backup emails from a month before this one: Jarvis's own (from and to the owner), named "Jarvis backup <date>: ...". Nothing else. */
export function oldBackups(mails: MailRef[], owner: string, now: Date): MailRef[] {
  const thisMonth = sydneyDate(now).slice(0, 7);
  const me = owner.toLowerCase();
  return mails.filter((m) => {
    const sub = SUBJECT.exec(m.subject);
    return Boolean(sub) && sub![1].slice(0, 7) < thisMonth && m.from.toLowerCase().includes(me) && m.to.toLowerCase().includes(me);
  });
}

/** Is the backup email for this date in the mailbox? */
export const hasBackup = (mails: MailRef[], owner: string, now: Date): boolean => {
  const me = owner.toLowerCase();
  return mails.some((m) => SUBJECT.exec(m.subject)?.[1] === sydneyDate(now) && m.from.toLowerCase().includes(me));
};

export function createMailbox(cfg: ImapConfig): Mailbox {
  /** Opens a session, runs `fn`, and always logs out. */
  async function session<T>(fn: (cmd: (text: string) => Promise<string>) => Promise<T>): Promise<T> {
    const socket = tls.connect({ host: cfg.host, port: cfg.port ?? 993, servername: cfg.host });
    socket.setTimeout(60_000, () => socket.destroy(new Error("the mailbox took too long")));
    let buffer = "";
    let failure: Error | null = null;
    let wake: (() => void) | null = null;
    socket.on("data", (d) => { buffer += d.toString("latin1"); wake?.(); });
    socket.on("error", (e) => { failure = e; wake?.(); });
    socket.on("close", () => { failure ??= new Error("the mailbox closed the connection"); wake?.(); });
    const until = (done: () => number): Promise<string> =>
      new Promise((resolve, reject) => {
        const check = () => {
          const end = done();
          if (end >= 0) { const got = buffer.slice(0, end); buffer = buffer.slice(end); wake = null; return resolve(got); }
          if (failure) { wake = null; return reject(failure); }
          wake = check;
        };
        check();
      });
    let n = 0;
    const cmd = async (text: string): Promise<string> => {
      const tag = `J${++n}`;
      socket.write(`${tag} ${text}\r\n`);
      const reply = await until(() => {
        const m = new RegExp(`(^|\\r\\n)${tag} (OK|NO|BAD)[^\\r\\n]*\\r\\n`).exec(buffer);
        return m ? m.index + m[0].length : -1;
      });
      if (!new RegExp(`${tag} OK`).test(reply)) throw new Error(`the mailbox refused "${text.split(" ")[0]}"`);
      return reply;
    };
    try {
      await until(() => { const i = buffer.indexOf("\r\n"); return i >= 0 ? i + 2 : -1; }); // the greeting
      await cmd(`LOGIN ${quote(cfg.user)} ${quote(cfg.password)}`);
      return await fn(cmd);
    } finally {
      try { socket.write("J99 LOGOUT\r\n"); } catch { /* already closed */ }
      socket.destroy();
    }
  }

  return {
    async find() {
      return session(async (cmd) => {
        await cmd(`SELECT ${quote("[Gmail]/All Mail")}`);
        const found = await cmd(`UID SEARCH SUBJECT ${quote("Jarvis backup")}`);
        const uids = (/\* SEARCH ([\d ]+)/.exec(found)?.[1] ?? "").trim().split(/\s+/).filter(Boolean).map(Number);
        if (!uids.length) return [];
        const fetched = await cmd(`UID FETCH ${uids.join(",")} (UID BODY.PEEK[HEADER.FIELDS (SUBJECT FROM TO)])`);
        return parseFetch(fetched);
      });
    },
    async trash(uids) {
      if (!uids.length) return;
      await session(async (cmd) => {
        await cmd(`SELECT ${quote("[Gmail]/All Mail")}`);
        await cmd(`UID STORE ${uids.join(",")} +X-GM-LABELS (\\Trash)`);
      });
    },
  };
}
