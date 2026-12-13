import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import Database from "better-sqlite3";
import { Hono } from "hono";
import type { Llm } from "../ai/llm";
import { createHomeApp } from "../fridge/routes";
import { handleUpdate, createRateLimiter } from "../telegram/bot";
import { buildPrintJob, parseIppResponse, sendPrintJob, IppError } from "./ipp";
import { scan, scanSettings, ScanError } from "./escl";
import { parseInstruction, parseScan, quickParse, quickScan, MAX_COPIES } from "./parse";
import { createPrintTables } from "./schema";
import { PrintRefused, sniff, type PrintService } from "./service";
import { createPrintHooks, describeOutcome } from "./telegram";
import { looksColourful } from "./tool";

const llmSaying = (reply: string): Llm => ({ complete: async () => reply });
const brokenLlm: Llm = { complete: async () => { throw new Error("down"); } };

describe("print instructions", () => {
  it("defaults to one double-sided copy, colour decided from the file", () => {
    assert.deepEqual(quickParse("print it"), { intent: "print", copies: 1, color: "auto", duplex: true });
  });
  it("reads copies, black and white, and single-sided", () => {
    assert.deepEqual(quickParse("print 3 copies in black and white, single sided"), { intent: "print", copies: 3, color: "mono", duplex: false });
    assert.equal(quickParse("two copies please").copies, 2);
    assert.equal(quickParse("print it in colour").color, "color");
    assert.equal(quickParse("print it b&w").color, "mono");
    assert.equal(quickParse("5 copies").copies, 5);
  });
  it("knows a no, and something that isn't about printing", () => {
    assert.equal(quickParse("never mind").intent, "no");
    assert.equal(quickParse("what time is it").intent, "unclear");
  });
  it("never lets the number of copies past the limit", () => {
    assert.equal(quickParse("500 copies").copies, MAX_COPIES);
  });
  it("uses the model's answer, checked, and the plain rules if it fails", async () => {
    const r = await parseInstruction(llmSaying('{"intent":"print","copies":2,"color":"mono","double_sided":false}'), "run off a couple, plain, one side");
    assert.deepEqual(r, { intent: "print", copies: 2, color: "mono", duplex: false });
    assert.equal((await parseInstruction(llmSaying('{"intent":"print","copies":9999}'), "x")).copies, MAX_COPIES);
    assert.equal((await parseInstruction(llmSaying('{"intent":"print"}'), "x")).duplex, true, "double-sided unless told otherwise");
    assert.equal((await parseInstruction(llmSaying("not json at all"), "print 4 copies")).copies, 4);
    assert.equal((await parseInstruction(brokenLlm, "print 4 copies")).copies, 4);
    assert.equal((await parseInstruction(llmSaying('{"intent":"hack","copies":1}'), "print it")).intent, "print", "a made-up intent is refused and the rules take over");
    assert.equal((await parseInstruction(null, "print it")).intent, "print");
  });
  it("reads scan choices", async () => {
    assert.deepEqual(quickScan("scan"), { color: true, duplex: false });
    assert.deepEqual(quickScan("scan in black and white, both sides"), { color: false, duplex: true });
    assert.deepEqual(await parseScan(llmSaying('{"color":"mono","both_sides":true}'), "scan it grey, front and back"), { color: false, duplex: true });
    assert.deepEqual(await parseScan(brokenLlm, "scan b&w"), { color: false, duplex: false });
  });
});

describe("IPP", () => {
  it("builds a Print-Job request with the options and the document", () => {
    const doc = Buffer.from("RAW");
    const b = buildPrintJob("192.168.4.24", doc, { copies: 2, color: false, duplex: true }, "my file.pdf");
    assert.deepEqual([...b.subarray(0, 4)], [2, 0, 0, 2], "IPP 2.0, Print-Job");
    const text = b.toString("latin1");
    for (const word of ["printer-uri", "ipp://192.168.4.24/ipp/print", "image/pwg-raster", "two-sided-long-edge", "monochrome", "copies"]) assert.ok(text.includes(word), word);
    assert.equal(b.subarray(b.length - 3).toString(), "RAW");
    assert.equal(b[b.length - 4], 0x03, "end-of-attributes tag just before the document");
    const one = buildPrintJob("h", doc, { copies: 1, color: true, duplex: false }, "x").toString("latin1");
    assert.ok(one.includes("one-sided") && one.includes("color") && !one.includes("monochrome"));
  });
  it("clamps copies to what the printer allows", () => {
    const b = buildPrintJob("h", Buffer.alloc(0), { copies: 5000, color: true, duplex: false }, "x");
    const at = b.indexOf("copies") + "copies".length + 2;
    assert.equal(b.readInt32BE(at), 99);
  });
  it("reads the printer's answer", async () => {
    const ok = Buffer.from([2, 0, 0, 0, 0, 0, 0, 1, 0x01, 0x47, 0, 4, ...Buffer.from("test"), 0, 1, 0x41, 0x03]);
    assert.equal(parseIppResponse(Buffer.from([2, 0, 0, 0, 0, 0, 0, 1, 3])).status, 0);
    assert.ok(ok.length > 8);
    await assert.rejects(sendPrintJob("h", Buffer.alloc(0), { copies: 1, color: true, duplex: false }, "x", async () => new Response(Buffer.from([2, 0, 0x04, 0x00, 0, 0, 0, 1, 3]))), IppError);
    await assert.doesNotReject(sendPrintJob("h", Buffer.alloc(0), { copies: 1, color: true, duplex: false }, "x", async () => new Response(Buffer.from([2, 0, 0, 0, 0, 0, 0, 1, 3]))));
    await assert.rejects(sendPrintJob("h", Buffer.alloc(0), { copies: 1, color: true, duplex: false }, "x", async () => { throw new Error("x"); }), /couldn't reach/);
  });
});

describe("scanning (eSCL)", () => {
  it("asks for the right source, colour and sides", () => {
    const xml = scanSettings({ color: false, duplex: true }, "Feeder");
    assert.ok(xml.includes("<pwg:InputSource>Feeder</pwg:InputSource>") && xml.includes("Grayscale8") && xml.includes("<scan:Duplex>true"));
    const glass = scanSettings({ color: true, duplex: true }, "Platen");
    assert.ok(glass.includes("RGB24") && !glass.includes("Duplex"), "no duplex on the glass");
  });
  const fake = (feeder: boolean, pages: number) => {
    let served = 0;
    return async (url: string, init?: RequestInit): Promise<Response> => {
      if (url.endsWith("/ScannerStatus")) return new Response(feeder ? "ScannerAdfLoaded" : "ScannerAdfEmpty");
      if (url.endsWith("/ScanJobs") && init?.method === "POST") return new Response("", { status: 201, headers: { location: "http://h/eSCL/ScanJobs/7" } });
      if (url.endsWith("/NextDocument")) return served < pages ? new Response(Buffer.from(`pdf${served++}`)) : new Response("", { status: 404 });
      return new Response("", { status: 500 });
    };
  };
  it("takes one page from the glass, all pages from the feeder", async () => {
    const glass = await scan("h", { color: true, duplex: false }, fake(false, 3));
    assert.equal(glass.source, "Platen");
    assert.equal(glass.documents.length, 1);
    const feeder = await scan("h", { color: true, duplex: false }, fake(true, 3));
    assert.equal(feeder.source, "Feeder");
    assert.equal(feeder.documents.length, 3);
  });
  it("says so when the scanner is busy or gives nothing", async () => {
    await assert.rejects(scan("h", { color: true, duplex: false }, async (u) => (u.endsWith("/ScannerStatus") ? new Response("") : new Response("", { status: 503 }))), /busy/);
    await assert.rejects(scan("h", { color: true, duplex: false }, fake(false, 0)), ScanError);
  });
});

describe("files and colour", () => {
  it("knows PDFs and pictures from their first bytes, not their names", () => {
    assert.equal(sniff(Buffer.from("%PDF-1.7 ...")), "pdf");
    assert.equal(sniff(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0])), "image");
    assert.equal(sniff(Buffer.from("\x89PNG\r\n\x1a\n", "latin1")), "image");
    assert.equal(sniff(Buffer.from("\0\0\0\x18ftypheic")), "image");
    assert.equal(sniff(Buffer.from("PK\x03\x04 a word document")), null);
    assert.equal(sniff(Buffer.from("#!/bin/sh\necho hi")), null);
  });
  it("calls a document colourful only when colour is a real part of it", () => {
    assert.equal(looksColourful({ pages: 5, colorFraction: 0.002, maxPageColorFraction: 0.006 }), false, "a coloured heading or link");
    assert.equal(looksColourful({ pages: 5, colorFraction: 0.04, maxPageColorFraction: 0.2 }), true, "a chart or picture");
    assert.equal(looksColourful({ pages: 1, colorFraction: 0.01, maxPageColorFraction: 0.01 }), false);
    assert.equal(looksColourful({ pages: 3, colorFraction: 0.01, maxPageColorFraction: 0.05 }), true, "one page with a big picture");
  });
  it("describes what it printed", () => {
    assert.equal(describeOutcome({ pages: 3, copies: 2, sheets: 4, color: false, colorWhy: "it looks like a text document", duplex: true }), "3 pages, 2 copies, double-sided, black and white (it looks like a text document), 4 sheets of paper.");
  });
});

// ---- Telegram
function setup() {
  const db = new Database(":memory:");
  createPrintTables(db);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "print-test-"));
  const printed: { file: string; name: string; req: unknown }[] = [];
  const sent: { name: string; caption?: string }[] = [];
  const said: { text: string; replyTo?: number }[] = [];
  let scanFails = false;
  const service: PrintService = {
    async print(file, name, req) {
      printed.push({ file, name, req });
      return { pages: 2, copies: req.copies, sheets: req.copies, color: req.color === "color", colorWhy: "as asked", duplex: req.duplex };
    },
    async scan() {
      if (scanFails) throw new ScanError("the scanner is busy; try again in a minute");
      return { pdf: Buffer.from("%PDF-scan"), name: "scan-1.pdf", source: "Platen" };
    },
  };
  let file: Buffer = Buffer.from("%PDF-1.4 hello");
  const api = {
    async getFile(id: string) { return { filePath: `docs/${id}` }; },
    async downloadFile() { return file; },
    async sendDocument(_chat: number, _data: Buffer, name: string, caption?: string) { sent.push({ name, caption }); return 1; },
  };
  const hooks = createPrintHooks({ db, service, llm: null, api, notify: (text, o) => { said.push({ text, replyTo: o?.replyTo }); return 1; }, ownerId: 4242, dir });
  return { db, dir, hooks, printed, sent, said, setFile: (b: Buffer) => (file = b), failScan: () => (scanFails = true) };
}

describe("print from Telegram", () => {
  it("keeps a file that was sent, and prints it when the owner replies print it", async () => {
    const s = setup();
    await s.hooks.onFile({ message_id: 10, document: { file_id: "A", file_name: "report.pdf" } });
    assert.match(s.said[0].text, /Got report\.pdf/);
    assert.equal(s.printed.length, 0, "nothing prints until asked");
    assert.equal(await s.hooks.onReply(10, "print 2 copies, black and white, single sided"), true);
    assert.deepEqual(s.printed[0].req, { copies: 2, color: "mono", duplex: false });
    assert.equal(s.printed[0].name, "report.pdf");
    assert.match(s.said[s.said.length - 1].text, /Sent to the printer: 2 pages, 2 copies, single-sided/);
  });
  it("defaults to one double-sided copy", async () => {
    const s = setup();
    await s.hooks.onFile({ message_id: 11, document: { file_id: "A", file_name: "a.pdf" } });
    await s.hooks.onReply(11, "print it");
    assert.deepEqual(s.printed[0].req, { copies: 1, color: "auto", duplex: true });
  });
  it("takes the biggest size of a photo", async () => {
    const s = setup();
    s.setFile(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
    await s.hooks.onFile({ message_id: 12, photo: [{ file_id: "small", file_size: 10 }, { file_id: "big", file_size: 9000 }] });
    assert.match(s.said[0].text, /photo-12\.jpg/);
  });
  it("prints straight away when the file came with a caption that says print", async () => {
    const s = setup();
    await s.hooks.onFile({ message_id: 13, caption: "print 3 copies", document: { file_id: "A", file_name: "a.pdf" } });
    assert.equal(s.printed[0].req && (s.printed[0].req as { copies: number }).copies, 3);
  });
  it("refuses a file that isn't a PDF or picture, and keeps nothing", async () => {
    const s = setup();
    s.setFile(Buffer.from("PK\x03\x04 word document"));
    await s.hooks.onFile({ message_id: 14, document: { file_id: "A", file_name: "x.docx" } });
    assert.match(s.said[0].text, /only print PDFs and pictures/);
    assert.equal((s.db.prepare(`SELECT COUNT(*) AS n FROM print_files`).get() as { n: number }).n, 0);
    assert.equal(fs.existsSync(s.dir) ? fs.readdirSync(s.dir).length : 0, 0);
  });
  it("ignores a reply to anything that isn't a waiting file, and a reply that isn't a print request", async () => {
    const s = setup();
    assert.equal(await s.hooks.onReply(999, "print it"), false);
    await s.hooks.onFile({ message_id: 15, document: { file_id: "A", file_name: "a.pdf" } });
    assert.equal(await s.hooks.onReply(15, "what is this"), true);
    assert.equal(s.printed.length, 0);
    assert.match(s.said[s.said.length - 1].text, /Reply to the file with/);
    await s.hooks.onReply(15, "never mind");
    assert.equal(s.printed.length, 0);
  });
  it("sends a scan to the owner as a file, or says what went wrong", async () => {
    const s = setup();
    await s.hooks.onScan("scan in black and white");
    assert.equal(s.sent[0].name, "scan-1.pdf");
    assert.match(s.sent[0].caption ?? "", /black and white/);
    s.failScan();
    await s.hooks.onScan("scan");
    assert.match(s.said[s.said.length - 1].text, /Couldn't scan: the scanner is busy/);
  });
});

describe("the bot hands print and scan to the hooks, but only for the owner", () => {
  const OWNER = 4242;
  function bot() {
    const db = new Database(":memory:");
    db.exec(`CREATE TABLE telegram_state (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT NOT NULL)`);
    const calls: string[] = [];
    const deps = {
      db,
      ownerId: OWNER,
      api: { sendMessage: async () => 1, answerCallbackQuery: async () => {}, clearButtons: async () => {} },
      notify: () => 1,
      limiter: createRateLimiter(100, 60_000),
      print: {
        onFile: async () => void calls.push("file"),
        onReply: async (id: number) => (id === 5 ? (calls.push("reply"), true) : false),
        onScan: async () => void calls.push("scan"),
      },
    };
    const msg = (from: number, extra: object) => ({ update_id: 1, message: { message_id: 7, chat: { id: from, type: "private" }, from: { id: from }, ...extra } });
    return { deps, calls, msg };
  }
  it("a file, a reply to a file, and the word scan", async () => {
    const { deps, calls, msg } = bot();
    await handleUpdate(deps, msg(OWNER, { document: { file_id: "x", file_name: "a.pdf" } }));
    await handleUpdate(deps, msg(OWNER, { text: "print it", reply_to_message: { message_id: 5 } }));
    await handleUpdate(deps, msg(OWNER, { text: "can you scan this" }));
    await handleUpdate(deps, msg(OWNER, { text: "/scan both sides" }));
    assert.deepEqual(calls, ["file", "reply", "scan", "scan"]);
  });
  it("a stranger gets nothing", async () => {
    const { deps, calls, msg } = bot();
    await handleUpdate(deps, msg(999, { document: { file_id: "x" } }));
    await handleUpdate(deps, msg(999, { text: "scan" }));
    assert.deepEqual(calls, []);
  });
});

// ---- the dashboard page
describe("dashboard print and scan", () => {
  const IN = { host: "127.0.0.1:8080" };
  const HOST = "jarvis.test";
  function app(on = true) {
    const printed: unknown[] = [];
    const scans: string[] = [];
    const service: PrintService = {
      async print(file, name, req) {
        assert.ok(fs.existsSync(file), "the upload is on disk while it prints");
        assert.equal(fs.readFileSync(file).toString(), "%PDF-1.4 x");
        printed.push({ name, ...req });
        return { pages: 1, copies: req.copies, sheets: 1, color: false, colorWhy: "it looks like a text document", duplex: req.duplex };
      },
      async scan(o) { scans.push(JSON.stringify(o)); return { pdf: Buffer.from("%PDF-s"), name: "scan-1.pdf", source: "Feeder" }; },
    };
    const sentScans: string[] = [];
    return {
      printed, scans, sentScans,
      app: createHomeApp({
        access: { localHosts: ["127.0.0.1:8080"], publicHost: HOST, emails: ["me@example.com"] },
        ha: null, people: () => [], week: async () => [], publicDir: "public",
        print: on ? { service, sendScan: async (_p, name) => void sentScans.push(name) } : null,
      }),
    };
  }
  const upload = (a: Hono, fields: Record<string, string>, content = "%PDF-1.4 x", headers: Record<string, string> = {}) => {
    const form = new FormData();
    form.set("file", new Blob([content]), "my report.pdf");
    for (const [k, v] of Object.entries(fields)) form.set(k, v);
    return a.request("/api/print", { method: "POST", headers: { ...IN, "x-fridge": "1", ...headers }, body: form });
  };
  it("serves the Print tab and its script", async () => {
    const { app: a } = app();
    const html = await (await a.request("/print", { headers: IN })).text();
    assert.ok(html.includes("Email it to") && html.includes('href="/dashboard/print"'));
    assert.equal((await a.request("/assets/print.js", { headers: IN })).status, 200);
    assert.equal((await a.request("/print", { headers: { host: HOST, "cf-connecting-ip": "198.51.100.1" } })).status, 403);
  });
  it("prints an uploaded file with the chosen options", async () => {
    const { app: a, printed } = app();
    const res = await upload(a, { copies: "3", color: "mono", sides: "single" });
    assert.equal(res.status, 200);
    assert.deepEqual(printed, [{ name: "my report.pdf", copies: 3, color: "mono", duplex: false }]);
    assert.match(((await res.json()) as { message: string }).message, /Sent to the printer/);
    await upload(a, { copies: "1", color: "weird", sides: "double" });
    assert.deepEqual(printed[1], { name: "my report.pdf", copies: 1, color: "auto", duplex: true });
  });
  it("refuses a bad request, a stranger, a missing file, or no printer", async () => {
    const { app: a, printed } = app();
    assert.equal((await upload(a, { copies: "0" })).status, 400);
    assert.equal((await upload(a, { copies: "21" })).status, 400);
    assert.equal((await upload(a, { copies: "1" }, "%PDF-1.4 x", { "x-fridge": "" })).status, 403, "needs our own page's header");
    assert.equal((await a.request("/api/print", { method: "POST", headers: { ...IN, "x-fridge": "1" }, body: new FormData() })).status, 400);
    assert.equal((await upload(a, { copies: "1" }, "%PDF-1.4 x", { host: HOST, "cf-connecting-ip": "198.51.100.1" })).status, 403);
    assert.deepEqual(printed, []);
    const off = app(false).app;
    assert.equal((await upload(off, { copies: "1" })).status, 503);
    assert.deepEqual(await (await off.request("/api/print", { headers: IN })).json(), { on: false });
  });
  it("scans and sends the result to Telegram", async () => {
    const { app: a, scans, sentScans } = app();
    const res = await a.request("/api/scan", { method: "POST", headers: { ...IN, "x-fridge": "1", "content-type": "application/json" }, body: JSON.stringify({ color: false, duplex: true }) });
    assert.equal(res.status, 200);
    assert.deepEqual(scans, ['{"color":false,"duplex":true}']);
    assert.deepEqual(sentScans, ["scan-1.pdf"]);
    const noHeader = await a.request("/api/scan", { method: "POST", headers: { ...IN, "content-type": "application/json" }, body: "{}" });
    assert.equal(noHeader.status, 403);
  });
  it("says why a print was refused", async () => {
    const f = app();
    const refusing = createHomeApp({
      access: { localHosts: ["127.0.0.1:8080"], publicHost: HOST, emails: [] }, ha: null, people: () => [], week: async () => [], publicDir: "public",
      print: { service: { print: async () => { throw new PrintRefused("That would use 400 sheets."); }, scan: async () => { throw new Error("x"); } }, sendScan: async () => {} },
    });
    const res = await upload(refusing, { copies: "1" });
    assert.equal(res.status, 502);
    assert.match(((await res.json()) as { error: string }).error, /400 sheets/);
    void f;
  });
});
