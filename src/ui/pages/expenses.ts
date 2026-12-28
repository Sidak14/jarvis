import { Banner, DataTable, EmptyState, Icon, Money, Moment, PageLayout, StatusPill, type Row, RelativeTime } from "../components";
import { dayAndTime, dayLabel, money, monthLabel, plural } from "../format";
import { h, raw, type Html } from "../html";
import type { ExpenseFilter, ExpensesVM } from "../vm/expenses";
import { sheetPill, sourcePill } from "./shared";

// The summary always covers the whole month. Search and filters only change the transactions.

const SOURCES = ["tap", "email", "bank", "manual"] as const;
const SHEETS: { value: string; label: string }[] = [
  { value: "synced", label: "Synced" },
  { value: "pending", label: "Pending" },
  { value: "failed", label: "Failed" },
  { value: "duplicate", label: "Merged" },
  { value: "unreadable", label: "Unreadable" },
];

function query(f: ExpenseFilter & { month: string }, over: Partial<Record<string, string>> = {}): string {
  const p = new URLSearchParams();
  const all: Record<string, string | undefined> = { month: f.month, source: f.source, category: f.category, sheet: f.sheet, q: f.q, tests: f.showTests ? "1" : undefined, ...over };
  for (const [k, v] of Object.entries(all)) if (v) p.set(k, v);
  const s = p.toString();
  return s ? `?${s}` : "";
}

const colours = ["#bca4ff", "#70dbbd", "#ffb578", "#8cbaff", "#f695b4", "#ecdb83", "#aaadbb"];

function monthPicker(vm: ExpensesVM, f: ExpenseFilter): Html {
  const adjacent = (month: string | null, label: string) => month
    ? h`<a href="/expenses${query({ ...f, month })}" aria-label="${label} month">${Icon("chevron")}</a>`
    : h`<span aria-hidden="true">${Icon("chevron")}</span>`;
  const keep = new URLSearchParams(query({ ...f, month: "" }));
  return h`<nav class="expense-month" aria-label="Expense month">
    ${adjacent(vm.prevMonth, "Previous")}
    <form action="/expenses" method="get" data-autosubmit>
      ${Array.from(keep, ([name, value]) => h`<input type="hidden" name="${name}" value="${value}">`)}
      <label>${Icon("calendar")}${monthLabel(vm.month)}${Icon("chevron")}
        <select aria-label="Select month" name="month">${vm.months.map((m) => h`<option value="${m}"${raw(m === vm.month ? " selected" : "")}>${monthLabel(m)}</option>`)}</select>
      </label>
      <button type="submit" class="btn">Go</button>
    </form>
    ${adjacent(vm.nextMonth, "Next")}
  </nav>`;
}

function breakdown(vm: ExpensesVM, f: ExpenseFilter): Html {
  const t = vm.tiles;
  // Refunds can make a category negative. Keep the signed amounts in the list.
  const positive = t.byCategory.reduce((sum, c) => sum + Math.max(0, c.cents), 0);
  let offset = 0;
  const segments = t.byCategory.map((c, i) => {
    if (c.cents <= 0) return "";
    const share = c.cents / positive * 100;
    const start = offset;
    offset += share;
    const gap = share === 100 ? 0 : Math.min(0.9, share / 3);
    return h`<circle cx="50" cy="50" r="42" pathLength="100" stroke="${colours[i % colours.length]}" stroke-dasharray="${share - gap} 100" stroke-dashoffset="${-start}"/>`;
  });
  const legend = t.byCategory.map((c, i) => {
    const selected = c.name === f.category;
    const href = query({ ...f, month: vm.month }, { category: selected ? "" : c.name });
    return h`<a href="/expenses${href}#transactions" class="expense-category${selected ? " selected" : ""}">
      <i style="background:${colours[i % colours.length]}"></i><span>${c.name}</span><b class="num">${money(c.cents)}</b>${Icon("chevron")}
    </a>`;
  });
  return h`<section class="expense-summary" aria-label="Monthly spending">
    <div class="expense-total">
      <div>
        <p>Spent in ${monthLabel(vm.month).split(" ")[0]}</p>
        <strong class="num">${money(t.totalCents)}</strong>
        <p>AUD · ${plural(t.count, "expense")}</p>
        ${t.uncategorised ? h`<p>${t.uncategorised} uncategorised</p>` : ""}
        ${t.otherCurrencyCount ? h`<p>Excludes ${plural(t.otherCurrencyCount, "expense")} in other currencies</p>` : ""}
      </div>
      <svg class="expense-ring" viewBox="0 0 100 100" fill="none" stroke-width="11" aria-hidden="true">
        <circle cx="50" cy="50" r="42" stroke="var(--border)"/>${segments}
      </svg>
    </div>
    <div class="expense-breakdown">
      ${legend.length ? legend.slice(0, 3) : h`<p class="note">Nothing spent this month</p>`}
      ${legend.length > 3 ? h`<details><summary>More categories (${legend.length - 3})</summary>${legend.slice(3)}</details>` : ""}
    </div>
  </section>`;
}

function toolbar(vm: ExpensesVM, f: ExpenseFilter): Html {
  const opt = (value: string, label: string, selected: boolean) => h`<option value="${value}"${raw(selected ? " selected" : "")}>${label}</option>`;
  const filtered = f.source || f.category || f.sheet || f.showTests;
  return h`<div class="expense-heading">
    <h2 class="section-title">Transactions <span class="count">${vm.rows.length}</span></h2>
    ${filtered || f.q ? h`<a href="/expenses?month=${vm.month}#transactions">Clear filters</a>` : ""}
  </div>
  <form class="expense-query" method="get" action="/expenses#transactions">
    <input type="hidden" name="month" value="${vm.month}">
    <div class="expense-search">
      <input type="search" name="q" value="${f.q ?? ""}" maxlength="80" placeholder="Merchant or category" aria-label="Search merchant or category">
      <button type="submit" aria-label="Search">${Icon("search")}</button>
    </div>
    <details${raw(filtered ? " open" : "")}>
      <summary>${Icon("filter")} Filters</summary>
      <div class="expense-filters">
        <label>Source<select name="source">${opt("", "All sources", !f.source)}${SOURCES.map((s) => opt(s, s[0].toUpperCase() + s.slice(1), f.source === s))}</select></label>
        <label>Category<select name="category">${opt("", "All categories", !f.category)}${vm.categories.map((c) => opt(c, c, f.category === c))}</select></label>
        <label>Sheet<select name="sheet">${opt("", "Any status", !f.sheet)}${SHEETS.map((s) => opt(s.value, s.label, f.sheet === s.value))}</select></label>
        <label class="expense-tests"><input type="checkbox" name="tests" value="1"${raw(f.showTests ? " checked" : "")}> Test rows</label>
        <button class="btn" type="submit">Apply filters</button>
      </div>
    </details>
  </form>`;
}

function detail(r: ExpensesVM["rows"][number], now: Date): Html {
  return h`<dl class="facts">
<div><dt>Expense</dt><dd>#${r.id}</dd></div>
<div class="expense-mobile"><dt>Merchant</dt><dd>${r.merchant}</dd></div>
<div class="expense-mobile"><dt>Purchased</dt><dd>${Moment(r.purchasedAt, dayAndTime(r.purchasedAt, now))}</dd></div>
<div class="expense-mobile"><dt>Category</dt><dd>${r.category ?? "Uncategorised"}</dd></div>
<div class="expense-mobile"><dt>Source</dt><dd>${sourcePill(r.source)}</dd></div>
<div class="expense-mobile"><dt>Sheet</dt><dd>${sheetPill(r.sheetStatus)}</dd></div>
<div><dt>Card / receipt</dt><dd>${r.card ?? "—"}</dd></div>
<div><dt>Sheet row</dt><dd>${r.sheetRow === null ? "not in the Sheet yet" : `row ${r.sheetRow}`}</dd></div>
<div><dt>Sync tries</dt><dd>${r.tries}</dd></div>
<div><dt>Added to Jarvis</dt><dd>${Moment(r.addedAt, dayAndTime(r.addedAt, now))}</dd></div>
${r.lastError ? h`<div><dt>Last error</dt><dd>${r.lastError}</dd></div>` : ""}
${r.emailMessageId ? h`<div><dt>Email</dt><dd><a href="https://mail.google.com/mail/u/0/#all/${encodeURIComponent(r.emailMessageId)}" target="_blank" rel="noreferrer">Open in Gmail</a></dd></div>` : ""}
</dl>`;
}

export function expensesPage(vm: ExpensesVM, f: ExpenseFilter, now: Date): string {
  const q = { ...f, month: vm.month };
  const { pendingSync, unreadable } = vm.tiles;
  const categoryColour = new Map(vm.tiles.byCategory.map((c, i) => [c.name, colours[i % colours.length]]));
  const rows: Row[] = vm.rows.map((r) => ({
    className: r.sheetStatus === "failed" || r.sheetStatus === "unreadable" ? "row-error" : r.sheetStatus === "pending" ? "row-warn" : undefined,
    attrs: r.isTest ? { test: "1" } : undefined,
    detail: detail(r, now),
    cells: [
      { html: h`<span class="expense-avatar" aria-hidden="true" style="--tint:${categoryColour.get(r.category ?? "Uncategorised") ?? "var(--muted)"}">${Array.from(r.merchant.trim())[0]?.toUpperCase() ?? "?"}</span>
        <span class="expense-merchant">${r.merchant}</span>${r.isTest ? StatusPill("off", "Test") : ""}`, sort: r.merchant.toLowerCase() },
      { html: h`<span class="expense-wide">${Moment(r.purchasedAt, dayAndTime(r.purchasedAt, now))}</span><span class="expense-mobile">${Moment(r.purchasedAt, dayLabel(r.purchasedAt))}</span>`, sort: r.purchasedAt.getTime() },
      { html: RelativeTime(r.addedAt, now), sort: r.addedAt.getTime() },
      { html: Money(r.amountCents, r.currency), sort: r.amountCents ?? 0 },
      h`${r.category ?? h`<span class="muted">Uncategorised</span>`}`,
      sourcePill(r.source),
      sheetPill(r.sheetStatus),
    ],
  }));
  const table = DataTable({
    caption: `Expenses, ${monthLabel(vm.month)}`,
    id: "expenses",
    columns: [
      { label: "Merchant", sort: "text" },
      { label: "Purchased", sort: "num" },
      { label: "Added", sort: "num" },
      { label: "Amount", align: "right", sort: "num" },
      { label: "Category", sort: "text" },
      { label: "Source" },
      { label: "Sheet" },
    ],
    rows,
    empty: EmptyState("No expenses match", f.source || f.category || f.sheet || f.q ? "Try clearing a filter." : "Nothing was logged in this month."),
  });

  const body = h`${vm.notes.map((n) => Banner(n.kind, n.text))}
${monthPicker(vm, f)}
${breakdown(vm, f)}
<section id="transactions">
  ${toolbar(vm, f)}
  ${vm.hiddenTests ? h`<p class="note">${plural(vm.hiddenTests, "test row")} hidden and left out of the totals. <a href="/expenses${query(q, { tests: "1" })}#transactions">Show test rows</a></p>` : ""}
  ${table}
  <p class="note">All months · ${pendingSync} pending sync · ${unreadable} unreadable</p>
</section>`;
  return PageLayout({ title: "Expenses", active: "expenses", body, now });
}
