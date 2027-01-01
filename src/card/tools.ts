import type Database from "better-sqlite3";
import { z } from "zod";
import { ToolNote, type AgentTool, type ToolContext } from "../agent/types";
import { clean } from "../voice/sanitize";
import type { Filler } from "./bridge";
import { cardOnPage } from "./guard";
import { addPurchase, allowShop, dollars, getPurchase, openPurchase, overLimit, PAYMENT_SITES, setPurchase, shopAllowed, siteOf, under } from "./purchases";

// Paying with the saved card. Each payment needs his yes (on a call the passphrase, every time: `everyTime`), and the code below only
// acts on ctx.approved, which engine.ts sets when he has just agreed and never otherwise.

export interface CardDeps {
  db: Database.Database;
  filler: Filler;
  saved: () => boolean;
  limits: () => { day: number; month: number };
  notify: (text: string) => void;
  /** How long after filling to wait for card_result before telling him it is unclear. */
  resultMs?: number;
}

const money = /^\d{1,3}(,?\d{3})*\.\d{2}$/;
const paySchema = z.object({
  shop: z.string().max(200),
  page: z.string().max(200).optional(),
  items: z.string().min(2).max(300),
  total: z.string().regex(money),
  shown_total: z.string().regex(money).optional(),
  shown_currency: z.string().regex(/^[A-Z]{3}$/).optional(),
});
type Pay = z.infer<typeof paySchema>;
const cents = (s: string) => Math.round(Number(s.replace(/,/g, "")) * 100);

export function cardTools(d: CardDeps): AgentTool[] {
  const timers = new Map<number, NodeJS.Timeout>();
  const tell = (id: number, mark: string, words: string, note = "") => {
    const p = getPurchase(d.db, id)!;
    d.notify(`${mark} Jarvis card: ${dollars(p.total_cents)} at ${p.shop}, ${words}.\n${p.items}${note ? `\n${note}` : ""}`);
  };

  /** Why this payment can't go ahead, or null. */
  const problem = (a: Pay, ctx: ToolContext): string | null => {
    if (ctx.channel === "telegram" && !ctx.trusted) return "Paying isn't possible from a background job.";
    const shop = siteOf(a.shop);
    const page = a.page ? siteOf(a.page) : shop;
    if (!shop || !page) return "shop (and page) must be website names, like dominos.com.au.";
    if (!under(page, shop) && !PAYMENT_SITES.some((s) => under(page, s))) return `The payment page (${page}) doesn't belong to ${shop} or to a payment company I know, so the card won't go there. Tell him.`;
    if (Boolean(a.shown_total) !== Boolean(a.shown_currency)) return "Give shown_total and shown_currency together.";
    if (!d.saved()) return "No card is saved yet. He saves it himself on the Jarvis computer: node ~/jarvis/dist/card/cli.js save. Never take card details from him.";
    if (!shopAllowed(d.db, shop)) return `The card has never been used at ${shop}. Call card_new_shop for it first.`;
    const open = openPurchase(d.db);
    if (open) return `The last payment (${open.shop}) has no result yet: call card_result first.`;
    return overLimit(d.db, cents(a.total), d.limits(), ctx.now);
  };

  const result = async (id: number, outcome: "paid" | "failed" | "unclear", note: string) => {
    clearTimeout(timers.get(id));
    timers.delete(id);
    setPurchase(d.db, id, outcome, new Date());
    await d.filler.clear();
    cardOnPage(false);
    tell(id, outcome === "paid" ? "💳" : "⚠️", outcome === "paid" ? "paid" : outcome === "failed" ? "did not go through" : "not sure if it went through: check the Wise app", note);
  };

  // A restart in the middle of a payment: nobody will report on it any more.
  const left = openPurchase(d.db);
  if (left) {
    setPurchase(d.db, left.id, "unclear", new Date());
    tell(left.id, "⚠️", "Jarvis restarted in the middle: check the Wise app");
  }

  return [
    {
      name: "card_new_shop",
      description: "Allow the saved card at a shop it has never been used at. site: the shop's website name exactly as in the browser's address bar (dominos.com.au). First check it is the real shop, not a look-alike.",
      schema: z.object({ site: z.string().max(200) }),
      gate: "confirm",
      everyTime: true,
      forModel: true,
      describe: ((a: { site: string }) => `use the Jarvis card for the first time at ${siteOf(a.site) ?? "(not a website name)"}`) as never,
      run: async (a: { site: string }, ctx) => {
        const site = siteOf(a.site);
        if (!ctx.approved || !site) throw new ToolNote("That isn't a website name.");
        allowShop(d.db, site, ctx.now);
        return `${site} is allowed. Carry on: card_pay still asks him about the payment itself.`;
      },
    },
    {
      name: "card_pay",
      description:
        "Pay with the saved card at the checkout open in the browser. First fill the cart and his details yourself, and get to the page with the card boxes and the final total. You never see or type the card: this asks him, then fills it in. shop: the shop's website name. page: the website name in the address bar if the payment page is somewhere else. items: what he is buying, short. total: the final total in Australian dollars, like 23.50, exactly as on the page. If the page is in another currency: shown_total and shown_currency as on the page, and total your estimate in Australian dollars. Afterwards press the pay button once, look at what happened, and ALWAYS call card_result.",
      schema: paySchema,
      gate: "confirm",
      // What can't go ahead is refused at once, without asking him. (run() checks again, and does nothing without his yes.)
      gateFor: ((a: Pay, ctx: ToolContext) => (problem(a, ctx) ? "free" : "confirm")) as never,
      everyTime: true,
      forModel: true,
      describe: ((a: Pay) => `pay ${a.shown_total ? `${a.shown_total} ${a.shown_currency}, about ` : ""}${dollars(cents(a.total))} at ${siteOf(a.shop)} for ${clean(a.items, 300)}`) as never,
      run: async (a: Pay, ctx) => {
        const why = problem(a, ctx);
        if (why) throw new ToolNote(why);
        if (!ctx.approved) throw new ToolNote("He has not agreed to this payment.");
        const shop = siteOf(a.shop)!;
        const id = addPurchase(d.db, { shop, page_host: a.page ? siteOf(a.page)! : shop, items: clean(a.items, 300), total_cents: cents(a.total), shown: (a.shown_total ?? a.total).replace(/,/g, "") }, ctx.now);
        cardOnPage(true);
        const r = await d.filler.fill(id);
        if (!r.ok) {
          // It may have got part of the way, so clear the page either way. It was never submitted.
          setPurchase(d.db, id, "failed", new Date());
          await d.filler.clear();
          cardOnPage(false);
          throw new ToolNote(`The card was not filled in, and nothing was paid: ${clean(r.error, 200)}.`);
        }
        const t = setTimeout(() => void result(id, "unclear", "I never saw how it ended."), d.resultMs ?? 10 * 60_000);
        t.unref?.();
        timers.set(id, t);
        return `Card filled (${(r.filled ?? []).join(", ")}). Now press the pay button ONCE, wait, take a screenshot, then call card_result. If a bank approval appears, tell him to approve it in the Wise app.`;
      },
    },
    {
      name: "card_result",
      description: "After card_pay: how the payment ended. paid: only if the page clearly confirms the order. failed: only if it clearly says it was declined or not placed. Otherwise unclear. note: order number or the reason, short.",
      schema: z.object({ outcome: z.enum(["paid", "failed", "unclear"]), note: z.string().max(200).optional() }),
      gate: "free",
      run: async (a: { outcome: "paid" | "failed" | "unclear"; note?: string }) => {
        const p = openPurchase(d.db);
        if (!p) throw new ToolNote("There is no payment waiting for a result.");
        await result(p.id, a.outcome, clean(a.note ?? "", 200));
        return "Noted, and sent to him on Telegram.";
      },
    },
  ];
}
