import crypto from "node:crypto";
import net from "node:net";
import tls from "node:tls";

// Sends one email with an optional attachment over SMTP (Gmail: smtp.gmail.com, port 465, a Google "app password"). The
// conversation is a handful of lines. Everything that goes into a header is checked first, so an address or subject can never
// add headers or extra recipients.

export interface MailConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  /** TLS from the first byte (port 465). Only false in tests. */
  secure?: boolean;
}
export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  attachment?: { filename: string; data: Buffer; contentType: string };
}
export class MailError extends Error {}

/** One plain address: no names, no lists, no angle brackets, no spaces or control characters. */
export function isEmailAddress(s: string): boolean {
  return s.length <= 254 && /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/.test(s);
}

const b64 = (b: Buffer | string) => Buffer.from(b).toString("base64");
const wrap = (s: string) => s.replace(/(.{76})/g, "$1\r\n");
const header = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(s)}?=`);

/** The whole message as it goes over the wire (before dot-stuffing). */
export function buildMime(from: string, m: MailMessage, now: Date = new Date()): string {
  const { attachment } = m;
  const headers = [from, m.to, m.subject];
  if (attachment) headers.push(attachment.filename, attachment.contentType);
  if (headers.some((v) => /[\r\n]/.test(v))) throw new MailError("a line break in an email header");
  if (!isEmailAddress(m.to)) throw new MailError(`"${m.to.slice(0, 60)}" is not an email address`);
  const envelope = [
    `From: Jarvis <${from}>`,
    `To: <${m.to}>`,
    `Subject: ${header(m.subject)}`,
    `Date: ${now.toUTCString().replace("GMT", "+0000")}`,
    `Message-ID: <${crypto.randomBytes(12).toString("hex")}@jarvis.local>`,
    "MIME-Version: 1.0",
  ];
  const body = [
    'Content-Type: text/plain; charset="utf-8"',
    "Content-Transfer-Encoding: base64",
    "",
    wrap(b64(m.text)),
  ];
  if (!attachment) return [...envelope, ...body, ""].join("\r\n");

  const boundary = `jarvis-${crypto.randomBytes(12).toString("hex")}`;
  const name = attachment.filename.replace(/[^\w .()+-]/g, "_");
  return [
    ...envelope,
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    ...body,
    `--${boundary}`,
    `Content-Type: ${attachment.contentType}; name="${name}"`,
    "Content-Transfer-Encoding: base64",
    `Content-Disposition: attachment; filename="${name}"`,
    "",
    wrap(b64(attachment.data)),
    `--${boundary}--`,
    "",
  ].join("\r\n");
}

/** Talks to the server one line at a time and hands back each reply (a code and its text). */
function conversation(socket: net.Socket) {
  let buffer = "";
  const waiting: ((r: { code: number; text: string }) => void)[] = [];
  const replies: { code: number; text: string }[] = [];
  let failure: Error | null = null;
  const pump = () => {
    for (;;) {
      const end = buffer.split("\r\n");
      // a reply ends at a line shaped "250 text" (a space after the code); "250-text" lines continue it
      let used = 0, collected: string[] = [], done = false;
      for (const line of end.slice(0, -1)) {
        used += line.length + 2;
        collected.push(line);
        if (/^\d{3} /.test(line) || /^\d{3}$/.test(line)) { done = true; break; }
      }
      if (!done) return;
      buffer = buffer.slice(used);
      replies.push({ code: Number(collected[collected.length - 1].slice(0, 3)), text: collected.map((l) => l.slice(4)).join("\n") });
    }
  };
  const flush = () => {
    while (waiting.length && replies.length) waiting.shift()!(replies.shift()!);
  };
  socket.on("data", (d) => { buffer += d.toString("latin1"); pump(); flush(); });
  socket.on("error", (e) => { failure = e; });
  const next = (ms = 30_000) =>
    new Promise<{ code: number; text: string }>((resolve, reject) => {
      if (failure) return reject(failure);
      const t = setTimeout(() => reject(new MailError("the mail server stopped answering")), ms);
      waiting.push((r) => { clearTimeout(t); resolve(r); });
      socket.once("error", reject);
      socket.once("close", () => reject(new MailError("the mail server closed the connection")));
      flush();
    });
  return { next, send: (line: string) => socket.write(line + "\r\n") };
}

export async function sendMail(cfg: MailConfig, message: MailMessage, now: Date = new Date()): Promise<void> {
  const mime = buildMime(cfg.user, message, now); // checks the address and headers before anything is opened
  const socket: net.Socket = (cfg.secure ?? true)
    ? tls.connect({ host: cfg.host, port: cfg.port, servername: cfg.host })
    : net.connect({ host: cfg.host, port: cfg.port });
  socket.setTimeout(120_000, () => socket.destroy(new MailError("sending the email took too long")));
  const talk = conversation(socket);
  const expect = async (codes: number[], what: string, waitMs?: number) => {
    const r = await talk.next(waitMs);
    if (!codes.includes(r.code)) throw new MailError(`the mail server refused ${what} (${r.code}${r.code === 535 ? ": wrong username or app password" : ""})`);
    return r;
  };
  try {
    await expect([220], "the connection");
    talk.send("EHLO jarvis.local");
    await expect([250], "EHLO");
    talk.send(`AUTH PLAIN ${b64(`\0${cfg.user}\0${cfg.password}`)}`);
    await expect([235], "the login");
    talk.send(`MAIL FROM:<${cfg.user}>`);
    await expect([250], "the sender");
    talk.send(`RCPT TO:<${message.to}>`);
    await expect([250, 251], "the recipient");
    talk.send("DATA");
    await expect([354], "the message");
    socket.write(mime.replace(/\r\n\./g, "\r\n..") + ".\r\n");
    await expect([250], "the message", 100_000); // Gmail answers only once the whole attachment has arrived: a few MB can take over 30 seconds
    talk.send("QUIT");
  } finally {
    socket.destroy();
  }
}
