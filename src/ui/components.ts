import { config } from "../config";
import { esc } from "../html";
import { h, join, raw, Html, type Part } from "./html";
import { dateTime, dateTimeFull, money, relativeTime } from "./format";

// The reusable parts of every page, in one place. Each returns Html; everything interpolated is escaped by `h`
// (see html.ts), so merchant names, chat names and plan titles can not break the page.

// ---- Status pills: never colour alone. An icon AND a word.
export type PillKind = "ok" | "warn" | "error" | "off" | "dry" | "live" | "info";
const PILLS: Record<PillKind, { icon: string; label: string }> = {
  ok: { icon: "✓", label: "OK" },
  warn: { icon: "!", label: "Needs attention" },
  error: { icon: "✕", label: "Failing" },
  off: { icon: "–", label: "Off" },
  dry: { icon: "◐", label: "Dry run" },
  live: { icon: "●", label: "Live" },
  info: { icon: "i", label: "Info" },
};
export function StatusPill(kind: PillKind, label?: string): Html {
  const p = PILLS[kind];
  return h`<span class="pill pill-${kind}"><span class="pill-icon" aria-hidden="true">${p.icon}</span>${label ?? p.label}</span>`;
}

// ---- Small values
/** "5 min ago", with the full Sydney time on hover. `null` shows `fallback`. */
export function RelativeTime(d: Date | null | undefined, now: Date, fallback = "never"): Html {
  if (!d) return h`<span class="muted">${fallback}</span>`;
  return h`<time class="rel" datetime="${d.toISOString()}" title="${dateTimeFull(d)}">${relativeTime(d, now)}</time>`;
}
/** An absolute Sydney time ("Fri 13 Nov 2026, 12:27 pm"), full time on hover. */
export function Moment(d: Date | null | undefined, text?: string): Html {
  if (!d) return h`<span class="muted">—</span>`;
  return h`<time datetime="${d.toISOString()}" title="${dateTimeFull(d)}">${text ?? dateTime(d)}</time>`;
}
export function Money(cents: number | null | undefined, currency = "AUD"): Html {
  if (cents === null || cents === undefined) return h`<span class="muted">—</span>`;
  return h`<span class="money num">${money(cents, currency)}</span>`;
}
export const Mono = (text: string) => h`<code class="mono">${text}</code>`;
export const Muted = (text: Part) => h`<span class="muted">${text}</span>`;

// ---- Banner, EmptyState
export type BannerKind = "ok" | "warn" | "error" | "info";
export interface BannerItem {
  text: string;
  link?: string;
  label?: string;
}
export function Banner(kind: BannerKind, title: string, items: BannerItem[] = []): Html {
  const icon = kind === "ok" ? "✓" : kind === "error" ? "✕" : kind === "warn" ? "!" : "i";
  const role = kind === "error" ? "alert" : "status";
  const list = items.length
    ? h`<ul class="banner-list">${items.map((i) => h`<li>${i.link ? h`<a href="${i.link}">${i.label ?? i.text}</a>` : i.text}${i.link && i.label ? h` <span class="muted">${i.text}</span>` : ""}</li>`)}</ul>`
    : "";
  return h`<section class="banner banner-${kind}" role="${role}"><span class="banner-icon" aria-hidden="true">${icon}</span><div><p class="banner-title">${title}</p>${list}</div></section>`;
}
export function EmptyState(title: string, hint?: string): Html {
  return h`<div class="empty"><p class="empty-title">${title}</p>${hint ? h`<p class="muted">${hint}</p>` : ""}</div>`;
}

// ---- Tiles and cards
export interface StatTileProps {
  label: string;
  value: Part;
  sub?: Part;
  state?: "ok" | "warn" | "error" | "off";
  href?: string;
}
export function StatTile(t: StatTileProps): Html {
  const body = h`<span class="tile-label">${t.label}</span><span class="tile-value num">${t.value}</span>${t.sub ? h`<span class="tile-sub">${t.sub}</span>` : ""}`;
  const cls = `tile${t.state ? ` tile-${t.state}` : ""}`;
  return t.href ? h`<a class="${cls}" href="${t.href}">${body}</a>` : h`<div class="${cls}">${body}</div>`;
}
export const TileRow = (tiles: Html[]): Html => h`<div class="tiles">${tiles}</div>`;

export function Card(opts: { title: Part; pill?: Html; body: Part; footer?: Part; href?: string; id?: string }): Html {
  const title = opts.href ? h`<a href="${opts.href}">${opts.title}</a>` : h`${opts.title}`;
  return h`<section class="card"${opts.id ? raw(` id="${opts.id.replace(/[^a-z0-9_-]/gi, "")}"`) : ""}><header class="card-head"><h2 class="card-title">${title}</h2>${opts.pill ?? ""}</header><div class="card-body">${opts.body}</div>${opts.footer ? h`<footer class="card-foot">${opts.footer}</footer>` : ""}</section>`;
}
export const Section = (title: string, body: Part, count?: number): Html =>
  h`<section class="section"><h2 class="section-title">${title}${count === undefined ? "" : h` <span class="count">${count}</span>`}</h2>${body}</section>`;

/** A <dl> of label/value pairs (values may be Html). */
export function Facts(facts: { label: string; value: Part }[]): Html {
  return h`<dl class="facts">${facts.map((f) => h`<div><dt>${f.label}</dt><dd>${f.value}</dd></div>`)}</dl>`;
}

// ---- DataTable: a real table with a caption; under 640px every row becomes a stacked card (data-label on each cell).
/** A cell is plain text, Html, or {html, sort, mobileHide}: mobileHide leaves out a default-looking value in the stacked cards. */
export type Cell = Html | string | number | { html: Html; sort?: string | number; mobileHide?: boolean };
export interface Column {
  label: string;
  align?: "right";
  sort?: "text" | "num";
  hideLabel?: boolean;
}
export interface Row {
  cells: Cell[];
  /** Expandable details, shown under the row when its arrow is pressed. */
  detail?: Html;
  className?: string;
  attrs?: Record<string, string>;
}
let tableCounter = 0;
export function DataTable(opts: { caption: string; columns: Column[]; rows: Row[]; empty: Html; sortable?: boolean; id?: string }): Html {
  if (opts.rows.length === 0) return opts.empty;
  const id = (opts.id ?? `t${++tableCounter}`).replace(/[^a-z0-9_-]/gi, "");
  const hasDetail = opts.rows.some((r) => r.detail);
  const head = opts.columns.map((c, i) => {
    const sortable = opts.sortable !== false && c.sort;
    const cls = c.align === "right" ? "num" : "";
    return sortable
      ? h`<th scope="col" class="${cls}"><button type="button" class="sort" data-sort="${c.sort}" data-col="${i}">${c.label}<span class="sort-icon" aria-hidden="true"></span></button></th>`
      : h`<th scope="col" class="${cls}">${c.label}</th>`;
  });
  const body = opts.rows.map((r, ri) => {
    const detailId = `${id}-d${ri}`;
    const attrs = Object.entries(r.attrs ?? {}).map(([k, v]) => raw(` data-${k.replace(/[^a-z-]/gi, "")}="${String(v).replace(/[^\w .:/-]/g, "")}"`));
    const cells = r.cells.map((cell, ci) => {
      const plain = cell instanceof Html || typeof cell === "string" || typeof cell === "number";
      const html = cell instanceof Html ? cell : plain ? h`${cell}` : cell.html;
      const sort = plain || cell.sort === undefined ? "" : raw(` data-sort="${esc(cell.sort)}"`);
      const col = opts.columns[ci];
      const toggle = hasDetail && ci === 0 && r.detail ? h`<button type="button" class="expand" aria-expanded="false" aria-controls="${detailId}" aria-label="Show details"><span aria-hidden="true">▸</span></button>` : "";
      const classes = [col.align === "right" ? "num" : "", !plain && cell.mobileHide ? "hide-sm" : ""].filter(Boolean).join(" ");
      return h`<td${raw(classes ? ` class="${classes}"` : "")}${sort} data-label="${col.hideLabel ? "" : col.label}">${toggle}${html}</td>`;
    });
    const main = h`<tr${raw(r.className ? ` class="${r.className.replace(/[^\w -]/g, "")}"` : "")}${attrs}>${cells}</tr>`;
    const detail = r.detail ? h`<tr class="detail" id="${detailId}" hidden><td colspan="${opts.columns.length}">${r.detail}</td></tr>` : "";
    return join([main, detail]);
  });
  return h`<div class="table-wrap"><table class="data" id="${id}"><caption>${opts.caption}</caption><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}

// ---- A small progress meter (plays toward a threshold): dots when small, with the numbers as text too.
export function Progress(value: number, max: number, label: string): Html {
  const dots = max <= 10 ? Array.from({ length: max }, (_, i) => h`<span class="dot${i < value ? " on" : ""}"></span>`) : "";
  const pct = Math.min(100, Math.round((value / Math.max(1, max)) * 100));
  return h`<span class="progress" role="img" aria-label="${label}">${dots || h`<span class="bar"><span style="width:${pct}%"></span></span>`}<span class="progress-text num">${Math.min(value, 99)} / ${max}</span></span>`;
}

/** A horizontal bar list (spend by category). */
export function BarList(items: { label: string; value: number; text: Part }[]): Html {
  const max = Math.max(1, ...items.map((i) => i.value));
  return h`<ul class="bars">${items.map((i) => h`<li><span class="bar-label">${i.label}</span><span class="bar-track" aria-hidden="true"><span style="width:${Math.round((i.value / max) * 100)}%"></span></span><span class="bar-value num">${i.text}</span></li>`)}</ul>`;
}

// ---- The page shell
export type NavKey = "overview" | "expenses" | "plans" | "spotify" | "invoices" | "jobs" | "calls" | "home" | "timeline" | "dashboard" | "house";
const NAV: { key: NavKey; label: string; href: string }[] = [
  { key: "overview", label: "Overview", href: "/" },
  { key: "expenses", label: "Expenses", href: "/expenses" },
  { key: "plans", label: "Plans", href: "/plans" },
  { key: "spotify", label: "Spotify", href: "/spotify" },
  { key: "invoices", label: "Invoices", href: "/gmail" },
  { key: "jobs", label: "Jobs", href: "/jobs" },
  { key: "calls", label: "Calls", href: "/calls" },
  { key: "home", label: "Home Assistant", href: "/home-assistant" },
  { key: "timeline", label: "Timeline", href: "/timeline" },
  { key: "dashboard", label: "Dashboard", href: "/dashboard" },
  { key: "house", label: "House", href: "/house" },
];

/** Bump when dashboard.css / dashboard.js change, so browsers fetch the new files. */
export const ASSET_VERSION = "6";

const glyphs = {
  overview: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  expenses: "M20 8V6a2 2 0 0 0-2-2H5a2 2 0 0 0 0 4h16v12H5a2 2 0 0 1-2-2V6m18 6h-5a2 2 0 0 0 0 4h5",
  plans: "M4 5h16v16H4zM8 3v4m8-4v4M4 10h16M8 15l3 3 5-5",
  calendar: "M3 5h18v16H3zM8 3v4m8-4v4M3 10h18M8 14h1m3 0h1m3 0h1M8 17h1m3 0h1",
  spotify: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M6 9q6-2 12 1M7 12q5-1.5 10 1M8 15q4-1 8 1",
  invoices: "M3 5h18v14H3zM3 6l9 7 9-7",
  jobs: "M3 12h4l3-8 4 16 3-8h4",
  calls: "M4 3h4l2 5-3 2q2 5 7 7l2-3 5 2v4q0 2-5 1Q4 18 3 6q0-3 1-3",
  home: "M2 11l10-9 10 9M5 9v12h5v-7h4v7h5V9",
  timeline: "M4 4v16m4-14h12M8 12h8m-8 6h12",
  dashboard: "M3 4h18v13H3zM8 21h8m-4-4v4",
  house: "M12 3l8 4.5v9L12 21l-8-4.5v-9zM12 12l8-4.5M12 12v9M12 12L4 7.5",
  more: "M5 12h.1m6.9 0h.1m6.9 0h.1",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6",
  filter: "M3 7h4m4 0h10M3 17h10m4 0h4M7 5h4v4H7zm6 10h4v4h-4z",
  arrow: "M5 12h14m-6-6 6 6-6 6",
  chevron: "M9 6l6 6-6 6",
  plus: "M5 12h14M12 5v14",
  receipt: "M5 3l3 2 4-2 4 2 3-2v18l-3-2-4 2-4-2-3 2zM9 9h6m-6 4h4",
  card: "M2 5h20v14H2zM2 10h20M6 15h3",
  shop: "M4 8h16l1 13H3zM9 10V6a3 3 0 0 1 6 0v4",
  refresh: "M4 10a8 8 0 0 1 14-4l2 3m0-6v6h-6m6 5A8 8 0 0 1 6 18l-2-3m0 6v-6h6",
  theme: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 3v18M9 4v16M6 6v12",
  gym: "M3 8v8m3-11v14M1 12h22M18 5v14m3-11v8",
  telegram: "M2 11l20-8-4 18-7-6 6-7-9 6z",
  beeper: "M4 4h16v13H9l-5 4zM8 9h8m-8 4h5",
  ai: "M10 3q1 8 8 9-7 1-8 9-1-8-8-9 7-1 8-9m9-1v6m-3-3h6",
  upRight: "M6 18 18 6M7 6h11v11",
};
export function Icon(name: keyof typeof glyphs): Html {
  return h`<svg class="icon icon-${name}" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${name === "more" ? 4 : 1.75}" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="${glyphs[name]}"/></svg>`;
}

export function PageLayout(opts: { title: string; active: NavKey | null; body: Html; now: Date; subtitle?: string; bare?: boolean; screen?: boolean }): string {
  const links = NAV.map((n) => h`<span class="nav-item">${Icon(n.key)}<a href="${n.href}"${raw(opts.active === n.key ? ` aria-current="page"` : "")}>${n.label}</a></span>`);
  const screen = (opts.screen ?? Boolean(config.SCREEN_URL))
    ? h`<span class="nav-item">${Icon("dashboard")}<a href="/screen" target="_blank" rel="noopener noreferrer">Server screen</a></span>` : "";
  const date = opts.now.toLocaleDateString("en-AU", { weekday: "long", day: "numeric", month: "long", timeZone: "Australia/Sydney" });
  const brand = h`<a class="brand" href="/"><svg aria-hidden="true" viewBox="0 0 32 32" width="31" height="31">${Array.from({length: 12}, (_,i) => h`<rect x="14.4" y="1" width="3.2" height="${i%2 ? 10 : 13}" rx="1.6" transform="rotate(${i*30} 16 16)" fill="currentColor"/>`)}</svg>Jarvis</a>`;
  return h`<!doctype html>
<html lang="en-AU"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="robots" content="noindex">
<title>${opts.title} · Jarvis</title>
<link rel="stylesheet" href="/assets/dashboard.css?v=${ASSET_VERSION}">
<script src="/assets/dashboard.js?v=${ASSET_VERSION}" defer></script>
</head><body data-page="${opts.active ?? "notice"}">
<a class="skip" href="#main">Skip to content</a>
<header class="topbar"><div class="topbar-in">
  ${brand}
  <div class="tools">
    <label class="auto" title="Auto-refresh every minute"><input type="checkbox" id="auto-refresh" aria-label="Auto-refresh every minute">${Icon("refresh")}<span>Auto-refresh</span></label>
    <button class="appearance" type="button" aria-label="Light mode" aria-pressed="false" title="Toggle light mode">${Icon("theme")}</button>
  </div>
</div></header>
<nav class="nav" aria-label="Main">
  ${links.slice(0,4)}
  <details class="more-nav">
    <summary>${Icon("more")}More</summary>
    <div class="more-links"><strong>Manage</strong>${links.slice(4,8)}<strong>Shortcuts</strong>${links.slice(8)}${screen}</div>
  </details>
</nav>
<main id="main" class="page">
${opts.bare ? "" : h`<div class="page-head"><div><h1>${opts.title}</h1>${opts.subtitle ? h`<p class="muted">${opts.subtitle}</p>` : ""}</div><p class="stamp muted" title="Sydney time · Updated ${dateTimeFull(opts.now)}">${date}</p></div>`}
${opts.body}
<footer class="updated muted">Updated <time class="rel" datetime="${opts.now.toISOString()}" title="${dateTimeFull(opts.now)}">just now</time> · Sydney time</footer>
</main></body></html>`.value;
}
