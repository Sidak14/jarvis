// Fills the saved card into a checkout page when Jarvis's filling program asks (src/card/host.ts), and only then. Chrome itself says
// which site each page and frame belongs to, so a look-alike or an advert's frame gets nothing.

const under = (host, site) => host === site || host.endsWith(`.${site}`);
let port = null;
let filled = null; // the plan last filled, so it can be cleared

function connect() {
  if (port) return;
  port = chrome.runtime.connectNative("com.jarvis.card");
  port.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    port = null;
  });
  port.onMessage.addListener(async (m) => {
    const p = port;
    let r;
    try {
      r = m.op === "probe" ? await probe(m) : m.op === "fill" ? await fill(m) : m.op === "clear" ? await clear() : { ok: true };
    } catch {
      r = { error: "the page changed while the card was being filled in" };
    }
    p?.postMessage({ ...r, id: m.id });
  });
}
chrome.alarms.create("connect", { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener(connect);
chrome.runtime.onStartup.addListener(connect);
chrome.runtime.onInstalled.addListener(connect);
connect();

// ---- these three run inside the page (in the extension's own world, which the page's scripts can't see)

/** Which visible card boxes this frame has. */
function look(amount) {
  const kinds = {
    number: /card.?(number|num\b|no\b)|cc.?num|^pan$|credit.?card$/i,
    cvc: /cvc|cvv|ccv|csc|security.?code|verification.?(value|code|number)/i,
    month: /exp.*(month|mm$)|cc.?month|card.?month/i,
    year: /exp.*(year|yy$)|cc.?year|card.?year/i,
    expiry: /exp(iry|iration|date|\b|_|-)|valid.?(thru|until)|mm ?\/ ?yy/i,
    name: /name.?on.?(the.?)?card|card.?holder|cc.?name/i,
  };
  const auto = { "cc-number": "number", "cc-csc": "cvc", "cc-exp": "expiry", "cc-exp-month": "month", "cc-exp-year": "year", "cc-name": "name" };
  const visible = (e) => {
    const r = e.getBoundingClientRect();
    return r.width > 20 && r.height > 8 && !e.disabled && !e.readOnly && e.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  };
  const boxes = {};
  const take = (kind, e) => kind && !boxes[kind] && (boxes[kind] = e);
  const all = [...document.querySelectorAll("input, select")].filter((e) => !["hidden", "checkbox", "radio", "submit", "button", "email", "search"].includes(e.type) && visible(e));
  for (const e of all) take((e.autocomplete || "").split(/\s+/).map((t) => auto[t]).find(Boolean), e);
  for (const e of all) {
    if (Object.values(boxes).includes(e)) continue;
    const words = [e.name, e.id, e.placeholder, e.getAttribute("aria-label"), ...[...(e.labels || [])].map((l) => l.innerText)].filter(Boolean);
    for (const [kind, re] of Object.entries(kinds)) if (words.some((w) => re.test(w))) { take(kind, e); break; }
  }
  if (boxes.month && boxes.year) delete boxes.expiry;
  globalThis.__boxes = boxes;
  const esc = (s) => s.replace(/\./g, "\\.");
  const [whole, part] = amount.split(".");
  const forms = [`${whole}.${part}`, `${whole.replace(/\B(?=(\d{3})+$)/g, ",")}.${part}`];
  const text = document.body?.innerText || "";
  return { host: location.hostname, secure: location.protocol === "https:", kinds: Object.keys(boxes), total: forms.some((f) => new RegExp(`(?<![\\d.,])${esc(f)}(?!\\d)`).test(text)) };
}

/** Puts these values in the boxes look() found. */
function put(host, values) {
  const boxes = globalThis.__boxes;
  if (location.hostname !== host || !boxes) return { error: "the page changed" };
  const done = [];
  for (const [kind, v] of Object.entries(values)) {
    const e = boxes[kind];
    if (!e?.isConnected) return { error: "the card boxes moved" };
    e.style.setProperty("-webkit-text-security", "disc", "important"); // dots, so a screenshot shows nothing
    e.focus();
    if (e.tagName === "SELECT") {
      const n = Number(v);
      const o = [...e.options].find((x) => [x.value, x.text].some((t) => /\d/.test(t) && (Number(t.match(/\d+/)[0]) === n || (kind === "year" && Number(t.match(/\d+/)[0]) === n % 100))));
      if (!o) return { error: `the ${kind} list has no match` };
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(e, o.value);
    } else {
      const text = kind === "expiry" ? (/yyyy/i.test(e.placeholder) || e.maxLength === 9 ? v.long : e.maxLength === 4 ? v.short.replace("/", "") : v.short) : kind === "year" && (e.maxLength === 2 || /^yy$/i.test(e.placeholder)) ? v.slice(-2) : v;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(e, text);
    }
    e.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "insertFromPaste" }));
    e.dispatchEvent(new Event("change", { bubbles: true }));
    e.blur();
    if (kind === "number" && e.value.replace(/\D/g, "") !== v) return { error: "the page did not take the card number" };
    done.push(kind);
  }
  return { done };
}

function wipe() {
  for (const e of Object.values(globalThis.__boxes || {})) {
    if (!e.isConnected || e.tagName === "SELECT") continue;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(e, "");
    e.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true }));
  }
}

// ----

async function probe({ pageHost, shop, paymentSites, amount }) {
  const open = (await chrome.tabs.query({})).filter((t) => {
    try {
      const u = new URL(t.url);
      return u.protocol === "https:" && under(u.hostname, pageHost);
    } catch {
      return false;
    }
  });
  if (!open.length) return { error: `no open tab is on ${pageHost}` };
  const seen = [];
  for (const tab of open) {
    const frames = (await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, func: look, args: [amount] }).catch(() => [])).filter((f) => f.result);
    if (frames.some((f) => f.result.kinds.includes("number"))) seen.push({ tab, frames });
  }
  if (!seen.length) return { error: `no card number box on ${pageHost} (it may need "credit card" to be chosen first)` };
  if (seen.length > 1) return { error: `more than one tab on ${pageHost} has card boxes: close the others` };
  const { tab, frames } = seen[0];
  const trusted = (f) => f.result.secure && (under(f.result.host, pageHost) || under(f.result.host, shop) || paymentSites.some((s) => under(f.result.host, s)));
  if (!frames.some((f) => f.frameId === 0 && f.result.total)) return { error: `the total ${amount} is not on the page` };
  const plan = [];
  const have = new Set();
  for (const f of frames.filter(trusted)) {
    const kinds = f.result.kinds.filter((k) => !have.has(k));
    kinds.forEach((k) => have.add(k));
    if (kinds.length) plan.push({ tabId: tab.id, documentId: f.documentId, host: f.result.host, kinds });
  }
  if (!have.has("number")) return { error: `the card box belongs to ${frames.find((f) => f.result.kinds.includes("number")).result.host}, which is not a payment company I know` };
  if (!have.has("expiry") && !(have.has("month") && have.has("year"))) return { error: "no expiry date box was found" };
  return { ok: true, plan };
}

async function fill({ plan, card }) {
  const value = { number: card.number, cvc: card.cvc, name: card.name, month: card.month, year: card.year, expiry: { short: `${card.month}/${card.year.slice(-2)}`, long: `${card.month}/${card.year}` } };
  filled = plan;
  const done = [];
  for (const p of plan) {
    const [r] = await chrome.scripting.executeScript({ target: { tabId: p.tabId, documentIds: [p.documentId] }, func: put, args: [p.host, Object.fromEntries(p.kinds.map((k) => [k, value[k]]))] });
    if (!r?.result?.done) return { error: r?.result?.error || "the page changed" };
    done.push(...r.result.done);
  }
  return { ok: true, filled: done };
}

async function clear() {
  for (const p of filled || []) await chrome.scripting.executeScript({ target: { tabId: p.tabId, documentIds: [p.documentId] }, func: wipe }).catch(() => {});
  filled = null;
  return { ok: true };
}
