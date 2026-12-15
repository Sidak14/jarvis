import assert from "node:assert/strict";
import net from "node:net";
import { describe, it } from "node:test";
import { buildMime, isEmailAddress, sendMail, MailError } from "./smtp";

const att = { filename: "scan-1.pdf", data: Buffer.from("%PDF-x"), contentType: "application/pdf" };

describe("email", () => {
  it("accepts plain addresses only", () => {
    assert.equal(isEmailAddress("a.b+c@example.com"), true);
    for (const bad of ["a@b", "a b@c.com", "<a@b.com>", "a@b.com,c@d.com", "a@b.com\r\nBcc: x@y.com", "Name <a@b.com>", ""]) assert.equal(isEmailAddress(bad), false, bad);
  });
  it("refuses header injection", () => {
    assert.throws(() => buildMime("me@x.com", { to: "a@b.com", subject: "hi\r\nBcc: z@z.com", text: "t", attachment: att }), MailError);
    assert.throws(() => buildMime("me@x.com", { to: "a@b.com\r\nBcc: z@z.com", subject: "s", text: "t", attachment: att }), MailError);
  });
  it("builds a message with the attachment", () => {
    const m = buildMime("me@x.com", { to: "a@b.com", subject: "Scan", text: "hello", attachment: att });
    assert.ok(m.includes("To: <a@b.com>") && m.includes('filename="scan-1.pdf"') && m.includes(Buffer.from("%PDF-x").toString("base64")));
  });
  it("builds a plain-text message without an attachment", () => {
    const text = "Your password is test1234";
    const m = buildMime("me@x.com", { to: "a@b.com", subject: "Test account", text });
    assert.ok(m.includes('Content-Type: text/plain; charset="utf-8"'));
    assert.ok(m.includes(`\r\n\r\n${Buffer.from(text).toString("base64")}\r\n`));
    assert.ok(!m.includes("multipart/") && !m.includes("Content-Disposition:"));
  });
  it("talks SMTP to a server", async () => {
    const got: string[] = [];
    const server = net.createServer((s) => {
      s.write("220 hi\r\n");
      let data = false, buf = "";
      s.on("data", (d) => {
        buf += d.toString();
        let i;
        while ((i = buf.indexOf("\r\n")) >= 0) {
          const line = buf.slice(0, i); buf = buf.slice(i + 2);
          if (data) { if (line === ".") { data = false; s.write("250 ok\r\n"); } continue; }
          got.push(line.startsWith("AUTH") ? "AUTH" : line);
          if (line.startsWith("EHLO")) s.write("250 ok\r\n");
          else if (line.startsWith("AUTH")) s.write("235 ok\r\n");
          else if (line.startsWith("MAIL") || line.startsWith("RCPT")) s.write("250 ok\r\n");
          else if (line === "DATA") { data = true; s.write("354 go\r\n"); }
        }
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as net.AddressInfo).port;
    await sendMail({ host: "127.0.0.1", port, user: "me@x.com", password: "pw", secure: false }, { to: "a@b.com", subject: "s", text: "t", attachment: att });
    server.close();
    assert.deepEqual(got.slice(0, 5), ["EHLO jarvis.local", "AUTH", "MAIL FROM:<me@x.com>", "RCPT TO:<a@b.com>", "DATA"]);
  });
});
