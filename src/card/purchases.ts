import type Database from "better-sqlite3";

// Every payment with the saved card: what he agreed to, and how it went. Never the card number. The filling program only fills for a
// row that is 'approved' and recent, and claims it first, so one yes is good for one filling.
//   approved -> filling -> filled -> paid | failed | unclear

export type PurchaseStatus = "approved" | "filling" | "filled" | "paid" | "failed" | "unclear";
export interface Purchase {
  id: number;
  created_at: string;
  shop: string;
  page_host: string;
  items: string;
  total_cents: number;
  /** The amount as the checkout page shows it ("23.50"): the filling program looks for it on the page. */
  shown: string;
  status: PurchaseStatus;
  updated_at: string;
}

export const APPROVAL_MS = 2 * 60_000;

export function createCardTables(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS card_purchases (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at  TEXT NOT NULL,
      shop        TEXT NOT NULL,
      page_host   TEXT NOT NULL,
      items       TEXT NOT NULL,
      total_cents INTEGER NOT NULL,
      shown       TEXT NOT NULL,
      status      TEXT NOT NULL,
      updated_at  TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS card_shops (site TEXT PRIMARY KEY, allowed_at TEXT NOT NULL);
  `);
}

const SECOND_LEVEL = /^(com|net|org|co|gov|edu|asn|id|ac|ne|or)\.[a-z]{2}$/;

/** "https://www.Dominos.com.au/menu" -> "dominos.com.au". null when it is not a website name. */
export function siteOf(text: string): string | null {
  const host = text.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/[/?#].*$/, "").replace(/^www\./, "");
  if (!/^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/.test(host) || SECOND_LEVEL.test(host)) return null;
  return host;
}
export const under = (host: string, site: string): boolean => host === site || host.endsWith(`.${site}`);

/** Companies whose own pages or frames hold the card boxes for other shops. */
export const PAYMENT_SITES = ["stripe.com", "stripe.network", "braintreegateway.com", "braintree-api.com", "adyen.com", "adyenpayments.com", "checkout.com", "squareup.com", "squarecdn.com", "shopify.com", "shopifycs.com", "shopifyinc.com", "shop.app", "eway.com.au", "ewaypayments.com", "windcave.com", "paymentexpress.com", "securepay.com.au", "fatzebra.com.au", "fatzebra.com", "pinpayments.com", "pin.net.au", "mastercard.com", "cybersource.com", "worldpay.com", "bluesnap.com", "tyro.com", "bpoint.com.au", "paydock.com", "spreedly.com", "recurly.com", "chargebee.com", "paddle.com"];

export const shopAllowed = (db: Database.Database, site: string): boolean => Boolean(db.prepare(`SELECT 1 FROM card_shops WHERE site = ?`).get(site));
export const allowShop = (db: Database.Database, site: string, now: Date) => void db.prepare(`INSERT OR IGNORE INTO card_shops VALUES (?, ?)`).run(site, now.toISOString());

const sydneyDay = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: "Australia/Sydney" });

/** Cents spent today and this month (Sydney). Anything not known to have failed counts. */
export function spent(db: Database.Database, now: Date): { day: number; month: number } {
  const today = sydneyDay(now);
  const rows = db.prepare(`SELECT created_at, total_cents FROM card_purchases WHERE status != 'failed' AND created_at >= ?`).all(new Date(now.getTime() - 33 * 86_400_000).toISOString()) as { created_at: string; total_cents: number }[];
  const out = { day: 0, month: 0 };
  for (const r of rows) {
    const d = sydneyDay(new Date(r.created_at));
    if (d === today) out.day += r.total_cents;
    if (d.slice(0, 7) === today.slice(0, 7)) out.month += r.total_cents;
  }
  return out;
}

export const dollars = (cents: number): string => `$${(cents / 100).toFixed(2)}`;

export function overLimit(db: Database.Database, cents: number, limits: { day: number; month: number }, now: Date): string | null {
  const s = spent(db, now);
  if (s.day + cents > limits.day * 100) return `That would pass the card's limit of $${limits.day} a day (${dollars(s.day)} used today).`;
  if (s.month + cents > limits.month * 100) return `That would pass the card's limit of $${limits.month} a month (${dollars(s.month)} used this month).`;
  return null;
}

export function addPurchase(db: Database.Database, p: Pick<Purchase, "shop" | "page_host" | "items" | "total_cents" | "shown">, now: Date): number {
  const at = now.toISOString();
  return Number(db.prepare(`INSERT INTO card_purchases (created_at, shop, page_host, items, total_cents, shown, status, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'approved', ?)`).run(at, p.shop, p.page_host, p.items, p.total_cents, p.shown, at).lastInsertRowid);
}
export const getPurchase = (db: Database.Database, id: number) => db.prepare(`SELECT * FROM card_purchases WHERE id = ?`).get(id) as Purchase | undefined;
export const openPurchase = (db: Database.Database) => db.prepare(`SELECT * FROM card_purchases WHERE status IN ('approved', 'filling', 'filled') ORDER BY id DESC LIMIT 1`).get() as Purchase | undefined;
export const setPurchase = (db: Database.Database, id: number, status: PurchaseStatus, now: Date) => void db.prepare(`UPDATE card_purchases SET status = ?, updated_at = ? WHERE id = ?`).run(status, now.toISOString(), id);

/** Takes an approval, once. undefined if there is none, it is old, or it has been used. */
export function claim(db: Database.Database, id: number, now: Date): Purchase | undefined {
  const r = db.prepare(`UPDATE card_purchases SET status = 'filling', updated_at = ? WHERE id = ? AND status = 'approved' AND created_at >= ?`).run(now.toISOString(), id, new Date(now.getTime() - APPROVAL_MS).toISOString());
  return r.changes === 1 ? getPurchase(db, id) : undefined;
}
