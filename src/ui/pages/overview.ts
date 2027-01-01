import { BarList, Banner, Card, EmptyState, Facts, Icon, PageLayout, RelativeTime, StatusPill } from "../components";
import { dayLabel, money, monthLabel, plural, usd } from "../format";
import { h, join, type Html } from "../html";
import type { Overview } from "../vm/overview";
import type { ModuleStatus } from "../vm/types";
import { stateKind } from "./shared";
import { trackArt } from "./spotify";

function health(vm: Overview) {
  if (vm.health.state === "ok") return h`<a class="healthy" href="#services" role="status">Everything is running</a>`;
  const n = vm.health.items.length;
  return Banner(vm.health.state, `${n} thing${n === 1 ? "" : "s"} need${n === 1 ? "s" : ""} attention`,
    vm.health.items.map((i) => ({ text: i.text, link: i.link, label: i.module })));
}

function service(m: ModuleStatus, now: Date) {
  const pills = join([StatusPill(stateKind(m.state)), m.mode ? StatusPill(m.mode === "dry" ? "dry" : "live") : ""], " ");
  return h`<details id="${m.key}" class="service">
    <summary><i class="indicator ${m.state}"></i>${m.name}<span>${RelativeTime(m.lastOkAt, now, m.state === "off" ? "Off" : "No runs")}</span>${Icon("chevron")}</summary>
    <div class="stack"><div>${pills}</div><p>${m.summary}</p>
    ${m.issues.length ? h`<ul class="issues">${m.issues.map(i => h`<li>${i}</li>`)}</ul>` : ""}
    ${Facts(m.facts)}
    ${m.link.startsWith("/#") || m.link === "/" ? "" : h`<a href="${m.link}">Open ${m.name}</a>`}
    </div></details>`;
}

// Keep both paths server-rendered. A chart point is one Sydney day, including days with no spend.
function spending(vm: Overview) {
  const days = vm.daily;
  let sum = 0;
  const points = days.map(d => {
    sum += d.cents;
    const label = dayLabel(new Date(d.date + "T00:00:00Z"));
    return { ...d, sum, label };
  });
  const graph = (key: "sum" | "cents") => {
    const min = Math.min(0, ...points.map(d => d[key]));
    const max = Math.max(1, ...points.map(d => d[key]));
    const coords = points.map((d, i) => ({
      x: points.length === 1 ? 100 : i * 100 / (points.length - 1),
      y: 92 - (d[key] - min) * 82 / (max - min),
    }));
    let path = "M0 " + coords[0].y;
    coords.forEach(({x, y}, i) => {
      const prev = coords[i-1] ?? { x: 0, y };
      const middle = (prev.x + x) / 2;
      path += ` C${middle} ${prev.y} ${middle} ${y} ${x} ${y}`;
    });
    return h`<div class="series" data-series="${key}">
      <svg aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none">
        <defs><linearGradient id="fill-${key}" x1="0" x2="0" y1="0" y2="1"><stop stop-color="currentColor" stop-opacity=".42"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></linearGradient></defs>
        <path d="${path} L100 100 H0 Z" fill="url(#fill-${key})"/>
        <path d="${path}" stroke="currentColor" stroke-width="2.6" vector-effect="non-scaling-stroke" fill="none"/>
      </svg>
      ${points.map((d,i) => h`<span data-point="${d.label} · ${money(d[key])}" style="left:${coords[i].x}%;top:${coords[i].y}%"></span>`)}
    </div>`;
  };
  const ticks = points.filter((_,i) => i === 0 || i === points.length-1 || (i+1)%7 === 0 && i < points.length-4);
  return h`<section class="spending">
    <div class="spread"><a href="/expenses">${Icon("expenses")} Spending ${Icon("upRight")}</a>
      <div class="switcher" data-switch="series" hidden><button aria-pressed="true" data-show="sum">Total</button><button aria-pressed="false" data-show="cents">Daily</button></div>
    </div>
    <strong class="balance num">${vm.tiles[0].value}</strong>
    <p class="note">${monthLabel(days[0].date.slice(0,7))} · ${plural(points.reduce((n,d)=>n+d.count,0),"expense")}</p>
    <div class="chart" role="slider" tabindex="0" aria-label="Spending by day" aria-valuemin="1" aria-valuemax="${days.length}" aria-valuenow="${days.length}" aria-valuetext="${points[points.length-1].label} · ${money(sum)}">
      ${graph("sum")}${graph("cents")}<output hidden></output>
    </div>
    <div class="axis">${ticks.map(d => h`<span style="left:${days.length === 1 ? 100 : points.indexOf(d)*100/(days.length-1)}%">${d === points[points.length-1] ? "Today" : d.label.split(" ").slice(1).join(" ")}</span>`)}</div>
  </section>`;
}

function highlights(vm: Overview) {
  const plan = vm.upcoming[0], track = vm.tracks[0];
  return h`<div class="highlights">
    ${spending(vm)}
    <a class="highlight listening" href="/spotify">
      <div class="spread"><strong>${Icon("spotify")} Spotify</strong>${Icon("upRight")}</div>
      <span class="big-stat">${vm.tiles[2].value}</span>
      <span class="small-stat">Liked this week</span>
      <span class="record" aria-hidden="true"></span>
      <span class="highlight-foot">${track ? h`${trackArt(track.id)}<span>${track.name}<small>${track.artists}</small></span>` : "No recent plays"}</span>
    </a>
    <a class="highlight schedule" href="/plans">
      <div class="spread"><strong>${Icon("calendar")} Plans</strong>${Icon("upRight")}</div>
      <span class="big-stat">${vm.upcoming.length}</span>
      <span class="small-stat">Upcoming</span>
      ${plan?.dayChip ? h`<span class="paper-date" aria-hidden="true">${plan.dayChip.month}<b>${plan.dayChip.day}</b></span>` : ""}
      <span class="highlight-foot"><span>${plan?.title ?? "No upcoming plans"}<small>${plan?.when ?? vm.tiles[3].value + " need attention"}</small></span></span>
    </a>
  </div>`;
}

function activity(vm: Overview, now: Date) {
  const events: { at: Date; icon: Html; type: string; title: string; sub: string; amount?: string; href: string }[] = [
    ...vm.recent.map(e => ({ at: e.purchasedAt, icon: Icon("shop"), type: "expenses", title: e.merchant, sub: e.category ?? "Uncategorised", amount: money(e.amountCents, e.currency), href: "/expenses?q=" + encodeURIComponent(e.merchant) })),
    ...vm.tracks.map(t => ({ at: t.lastPlayed, icon: trackArt(t.id), type: "music", title: t.name, sub: t.artists, href: "/spotify?q=" + encodeURIComponent(t.name) })),
  ];
  events.sort((a,b) => +b.at - +a.at);
  return h`<section class="activity"><div class="spread"><h2>Recent activity</h2>
    <select aria-label="Activity type" id="activity-filter" hidden><option value="all">All</option><option value="expenses">Expenses</option><option value="music">Spotify</option></select></div>
    <div class="list-panel">${events.map(e => h`<a href="${e.href}" class="event" data-kind="${e.type}">
      <span class="event-art">${e.icon}</span><span class="event-label">${e.title}<small>${e.sub}</small></span>
      <span class="event-time">${e.amount}<small>${RelativeTime(e.at,now)}</small></span>
    </a>`)}<p class="note no-events">No recent activity</p></div>
  </section>`;
}

export function overviewPage(vm: Overview, now: Date): string {
  const ai = vm.ai;
  const usage = Card({ title: "AI spend", id: "ai", body: h`
    <p>${usd(ai.spendUsd)} of ${usd(ai.capUsd,0)} this month (estimate) · ${ai.callsToday} calls today</p>
    ${ai.byFeature.length ? BarList(ai.byFeature.map(f => ({ label: f.label, value: f.costUsd, text: h`${usd(f.costUsd,4)} <span class="muted">· ${f.calls} calls</span>` }))) : EmptyState("No breakdown yet")}
    ${ai.untaggedUsd > 0.00005 ? h`<p class="note">Earlier or untagged spend: ${usd(ai.untaggedUsd,4)}</p>` : ""}` });
  const body = h`${health(vm)}${highlights(vm)}
    <div class="overview-columns">${activity(vm,now)}
    <section id="services"><div class="spread"><h2>Services</h2><a href="/jobs">Jobs ${Icon("arrow")}</a></div>
      <div class="list-panel">${vm.modules.map(m => service(m,now))}</div></section></div>
    <section id="house"><div class="spread"><h2>House</h2><a href="/house">Walk through ${Icon("arrow")}</a></div>
      <a href="/house" class="tile"><span class="tile-label">3D walk-through</span><span class="tile-value">Kitchen, dining and living</span><span class="tile-sub">Look around in the browser</span></a></section>
    <section><h2>System</h2><div class="system-stats">${[1,3,4,5].map(i => {
      const t = vm.tiles[i];
      return h`<a href="${t.href}" class="tile tile-${t.state}"><span class="tile-label">${t.label}</span><span class="tile-value">${t.value}</span><span class="tile-sub">${t.sub}</span></a>`;
    })}</div></section>${usage}`;
  return PageLayout({ title: "Overview", active: "overview", body, now });
}
