import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, it } from "node:test";
import Database from "better-sqlite3";
import { Conversation, createEngine } from "../agent/engine";
import type { ChatMessage, ModelTurn } from "../agent/gateway";
import type { ToolContext } from "../agent/types";
import { cardOnPage, hookSettings, refuse } from "./guard";
import { HIDDEN, maskCards } from "./mask";
import { addPurchase, allowShop, claim, createCardTables, getPurchase, overLimit, setPurchase, siteOf, spent } from "./purchases";
import { cardPath, cardProblem, readCard, saveCard } from "./store";
import { cardTools } from "./tools";

const FAKE = "4242424242424242";
const NOW = new Date("2027-01-10T02:00:00Z");

describe("card number masking", () => {
  it("hides typed and spoken numbers, and the code", () => {
    assert.equal(maskCards(`it's ${FAKE} ok`), `it's ${HIDDEN} ok`);
    assert.equal(maskCards("4242 4242-4242 4242"), HIDDEN);
    assert.equal(maskCards("four two four two, four two four two, four two four two, four two four two", true), HIDDEN);
    assert.ok(!/\d/.test(maskCards("double four 2 4 2 4 2 4 2 4 2 4 2 4 2 4", true)));
    assert.equal(maskCards("the cvv is 123"), "the cvv is [hidden]");
    assert.equal(maskCards("security code one two three"), "security code [hidden]");
  });
  it("leaves ordinary words and numbers alone", () => {
    for (const s of ["call 0405 642 326 at 7:30", "order 1234567812345678 please", "two pizzas, one coke, oh and $23.50", "code 1234 for the gate", "https://x.com/item/12"]) assert.equal(maskCards(s), s);
    assert.equal(maskCards("one two three at ten", true), "one two three at ten");
  });
  it("a misheard digit in speech is still hidden", () => assert.equal(maskCards("4242 4242 4242 4243", true), HIDDEN));
});

describe("the card file", () => {
  it("is private, checked, and refused if others can read it", () => {
    process.env.JARVIS_PAY_DIR = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "card-")), "d");
    const card = { number: FAKE, month: "04", year: "2030", cvc: "123", name: "G" };
    assert.equal(cardProblem(card, NOW), null);
    assert.ok(cardProblem({ ...card, number: "4242424242424241" }, NOW));
    assert.ok(cardProblem({ ...card, year: "2026" }, NOW));
    saveCard(card);
    assert.equal(fs.statSync(cardPath()).mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.dirname(cardPath())).mode & 0o777, 0o700);
    assert.deepEqual(readCard(), card);
    fs.chmodSync(cardPath(), 0o644);
    assert.throws(readCard);
    delete process.env.JARVIS_PAY_DIR;
  });
});

let db: Database.Database;
beforeEach(() => {
  db = new Database(":memory:");
  createCardTables(db);
  cardOnPage(false);
});
const buy = (cents: number, at = NOW) => addPurchase(db, { shop: "a.com", page_host: "a.com", items: "x", total_cents: cents, shown: "1.00" }, at);

describe("limits and approvals", () => {
  it("counts by Sydney day and month, and only a known failure is free", () => {
    setPurchase(db, buy(4000, new Date("2027-01-09T12:00:00Z")), "paid", NOW); // 11 pm the day before in Sydney
    setPurchase(db, buy(3000, new Date("2027-01-09T14:00:00Z")), "unclear", NOW); // 1 am today
    setPurchase(db, buy(9000), "failed", NOW);
    assert.deepEqual(spent(db, NOW), { day: 3000, month: 7000 });
    const limits = { day: 100, month: 500 };
    assert.equal(overLimit(db, 7000, limits, NOW), null);
    assert.match(overLimit(db, 7001, limits, NOW)!, /\$100 a day/);
    assert.match(overLimit(db, 4000, { day: 1000, month: 100 }, NOW)!, /a month/);
  });
  it("an approval works once, and not when it is old", () => {
    const id = buy(100);
    assert.equal(claim(db, id, NOW)?.id, id);
    assert.equal(claim(db, id, NOW), undefined);
    assert.equal(claim(db, buy(100, new Date(NOW.getTime() - 3 * 60_000)), NOW), undefined);
  });
  it("knows a website name when it sees one", () => {
    assert.equal(siteOf("https://www.Dominos.com.au/menu?x"), "dominos.com.au");
    for (const bad of ["com.au", "co.uk", "dominos", "localhost", "a b.com", "1.2.3.4", "x.com:8080", "me@x.com"]) assert.equal(siteOf(bad), null, bad);
  });
});

describe("paying", () => {
  const PHRASE = "open sesame";
  const pay = { shop: "dominos.com.au", items: "two pizzas", total: "23.50" };
  function setup(script: { name?: string; args?: unknown; say?: string }[], channel: "voice" | "telegram", fillResult: { ok?: boolean; error?: string } = { ok: true }) {
    const fills: number[] = [];
    const notes: string[] = [];
    const tools = cardTools({ db, filler: { fill: async (id) => (fills.push(id), { ...fillResult, filled: ["number"] }), clear: async () => {} }, saved: () => true, limits: () => ({ day: 100, month: 500 }), notify: (t) => notes.push(t) });
    const seen: ChatMessage[][] = [];
    const engine = createEngine({
      gateway: async (m) => {
        seen.push([...m]);
        const s = script.shift() ?? { say: "ok" };
        return { content: s.say ?? "", toolCalls: s.name ? [{ id: `c${seen.length}`, name: s.name, args: s.args ?? {}, raw: JSON.stringify(s.args ?? {}) }] : [] } as unknown as ModelTurn;
      },
      tools, systemPrompt: () => "S", phrase: () => PHRASE, confirmWith: (c) => (c === "voice" ? "passphrase" : "yes"), now: () => NOW,
    });
    const c = Object.assign(new Conversation(), { owner: channel === "telegram" });
    const lastTool = () => seen.flat().filter((m) => m.role === "tool").map((m) => m.content).pop() ?? "";
    return { c, fills, notes, tools, lastTool, say: (t: string) => engine.respond(c, t, channel) };
  }

  it("a new shop is asked about first; then the payment itself", async () => {
    const s = setup([{ name: "card_pay", args: pay }, { say: "new shop" }, { name: "card_new_shop", args: { site: pay.shop } }, { say: "ok to use it there?" }], "telegram");
    await s.say("buy it");
    assert.match(s.lastTool(), /card_new_shop/);
    await s.say("go on");
    await s.say("yes");
    assert.ok(db.prepare("SELECT 1 FROM card_shops").get());
    assert.deepEqual(s.fills, []);
  });
  it("on a call the passphrase is needed for every payment, even after it was given", async () => {
    allowShop(db, pay.shop, NOW);
    const s = setup([{ name: "card_pay", args: pay }, { say: "passphrase?" }, { name: "card_result", args: { outcome: "paid" } }, { say: "paid" }, { name: "card_pay", args: pay }, { say: "passphrase?" }], "voice");
    s.c.verified = true;
    await s.say("pay");
    assert.match(s.lastTool(), /NOT DONE YET.*\$23\.50 at dominos\.com\.au for two pizzas/);
    await s.say("yes");
    assert.deepEqual(s.fills, [], "a yes is not enough");
    await s.say(PHRASE);
    assert.equal(s.fills.length, 1);
    await s.say("so?");
    assert.equal(getPurchase(db, 1)!.status, "paid");
    assert.match(s.notes[0], /\$23\.50 at dominos\.com\.au, paid/);
    await s.say("again");
    assert.equal(s.fills.length, 1, "the second one waits too");
    assert.ok(s.c.pending);
  });
  it("refuses over the limit, an unknown payment page, and background jobs, without asking", async () => {
    allowShop(db, pay.shop, NOW);
    const s = setup([], "telegram");
    const t = s.tools.find((x) => x.name === "card_pay")!;
    const ctx: ToolContext = { now: NOW, channel: "telegram", trusted: true, approved: true };
    await assert.rejects(t.run({ ...pay, total: "100.01" } as never, ctx), /limit/);
    await assert.rejects(t.run({ ...pay, page: "dominos-pay.com" } as never, ctx), /doesn't belong/);
    await assert.rejects(t.run({ ...pay, page: "evildominos.com.au" } as never, ctx), /doesn't belong/);
    await assert.rejects(t.run(pay as never, { ...ctx, trusted: false }), /background/);
    await assert.rejects(t.run(pay as never, { ...ctx, approved: undefined }), /not agreed/);
    assert.deepEqual(s.fills, []);
    assert.equal(db.prepare("SELECT count(*) c FROM card_purchases").pluck().get(), 0);
    await t.run({ ...pay, page: "checkout.stripe.com" } as never, ctx);
    await assert.rejects(t.run(pay as never, ctx), /no result yet/);
  });
  it("a filling that fails costs nothing and unlocks the page", async () => {
    allowShop(db, pay.shop, NOW);
    const s = setup([], "telegram", { error: "the total is not on the page" });
    await assert.rejects(s.tools.find((x) => x.name === "card_pay")!.run(pay as never, { now: NOW, channel: "telegram", trusted: true, approved: true }), /nothing was paid: the total/);
    assert.equal(getPurchase(db, 1)!.status, "failed");
    assert.equal(refuse("mcp__claude-in-chrome__read_page", {}), null);
  });
  it("a payment cut off by a restart is reported as unclear", () => {
    setPurchase(db, buy(500), "filled", NOW);
    const s = setup([], "telegram");
    assert.equal(getPurchase(db, 1)!.status, "unclear");
    assert.match(s.notes[0], /check the Wise app/);
  });
});

describe("the guard", () => {
  it("refuses the card's files always, and page readers while the card is on the page", () => {
    assert.ok(refuse("Bash", { command: "cat ~/.config/jarvis-pay/card.json" }));
    assert.equal(refuse("Bash", { command: "ls" }), null);
    const read = "mcp__claude-in-chrome__read_page";
    assert.equal(refuse(read, {}), null);
    cardOnPage(true);
    assert.ok(refuse(read, {}));
    assert.ok(refuse("mcp__claude-in-chrome__navigate", { url: "javascript:alert(1)" }));
    assert.equal(refuse("mcp__claude-in-chrome__computer", { action: "screenshot" }), null);
    cardOnPage(false);
    assert.equal(refuse(read, {}), null);
  });
  it("works as the hook given to computer jobs", () => {
    const cmd = (JSON.parse(hookSettings()) as { hooks: { PreToolUse: { hooks: { command: string }[] }[] } }).hooks.PreToolUse[0].hooks[0].command;
    const run = (input: string) => spawnSync("sh", ["-c", cmd], { input }).status;
    assert.equal(run(JSON.stringify({ tool_name: "Read", tool_input: { file_path: "/home/x/.config/jarvis-pay/card.json" } })), 2);
    assert.equal(run(JSON.stringify({ tool_name: "Read", tool_input: { file_path: "/home/x/notes" } })), 0);
    assert.equal(run("nonsense"), 2);
  });
});
