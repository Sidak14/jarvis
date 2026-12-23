import { h, raw, type Html } from "../ui/html";
import { AC_MODES } from "./ac";

// The HTML files of the home screen. Each page is an empty frame that its script fills from /dashboard/api/...
// Samsung Family Hub browsers are old: plain HTML and CSS, no framework, nothing fancy (see public/*.js).

export const HOME_ASSET_VERSION = "19";

type Tab = "home" | "lights" | "tv" | "ac" | "vacuum" | "print" | "cameras";
// Each tab's icon is a path in a 24x24 box, drawn as a line.
const TABS: { key: Tab; label: string; href: string; icon: string }[] = [
  { key: "home", label: "Home", href: "/dashboard", icon: "M3 11l9-8 9 8M5 9.5V20h5v-6h4v6h5V9.5" },
  { key: "lights", label: "Lights", href: "/dashboard/lights", icon: "M9 18h6M10 21.5h4M12 2.5a6.5 6.5 0 0 0-4 11.6c.8.7 1.2 1.5 1.2 2.4h5.6c0-.9.4-1.7 1.2-2.4A6.5 6.5 0 0 0 12 2.5z" },
  { key: "tv", label: "TV", href: "/dashboard/tv", icon: "M3 5.5h18v11.5H3zM8 21h8M12 17v4" },
  { key: "ac", label: "AC", href: "/dashboard/ac", icon: "M12 2.5v19M4.2 7l15.6 10M19.8 7L4.2 17M9.5 4.5L12 7l2.5-2.5M9.5 19.5L12 17l2.5 2.5" },
  { key: "vacuum", label: "Vacuum", href: "/dashboard/vacuum", icon: "M12 3.5a8.5 8.5 0 1 0 0 17a8.5 8.5 0 1 0 0-17zM12 8a4 4 0 1 0 0 8a4 4 0 1 0 0-8zM8 4.5h8" },
  { key: "print", label: "Print", href: "/dashboard/print", icon: "M7 9V3h10v6M7 17H4v-7.5h16V17h-3M7 14h10v7H7z" },
  { key: "cameras", label: "Cameras", href: "/dashboard/cameras", icon: "M3 8h4l2-3h6l2 3h4v11H3zM12 10.5a3.5 3.5 0 1 0 0 7a3.5 3.5 0 1 0 0-7z" },
];

function frame(opts: { tab: Tab; title: string; script: string; body: Html }): string {
  const tabs = TABS.map(
    (t) => h`<a class="tab t-${raw(t.key)}${raw(t.key === opts.tab ? " on" : "")}" href="${t.href}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${t.icon}"/></svg><span>${t.label}</span></a>`,
  );
  return h`<!doctype html>
<html lang="en-AU"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no">
<meta name="color-scheme" content="dark">
<meta name="robots" content="noindex">
<title>${opts.title} · Jarvis</title>
<link rel="stylesheet" href="/dashboard/assets/fridge.css?v=${HOME_ASSET_VERSION}">
<script src="/dashboard/assets/home-common.js?v=${HOME_ASSET_VERSION}" defer></script>
<script src="/dashboard/assets/${opts.script}?v=${HOME_ASSET_VERSION}" defer></script>
</head><body class="home tab-${raw(opts.tab)}">
<div class="screen">
${opts.body}
  <p class="msg" id="msg" role="status" aria-live="polite">&nbsp;</p>
  <nav class="tabs" aria-label="Pages">${tabs}</nav>
</div>
</body></html>`.value;
}

export function homePage(): string {
  return frame({
    tab: "home",
    title: "Home",
    script: "home.js",
    body: h`
  <header class="hero" aria-label="Time and house">
    <div class="hero-main">
      <div class="hero-time"><span class="hero-clock" id="clock">&nbsp;</span><span class="hero-ap" id="clock-ap"></span></div>
      <div class="hero-text"><div class="hero-greet" id="greet">&nbsp;</div><div class="hero-date" id="date">&nbsp;</div></div>
    </div>
    <div class="hero-chips" id="chips"></div>
  </header>

  <div class="top">
    <section class="card week" aria-label="Next 7 days">
      <div class="week-head"><h2>Next 7 days</h2><span class="week-today" id="week-today">&nbsp;</span></div>
      <p class="week-sub">Times Gurveer is busy</p>
      <div class="days" id="days"></div>
    </section>
    <section class="people" id="people" aria-label="Who is where"></section>
  </div>

  <section class="card lights" aria-label="Lights">
    <h2 class="label">Lights</h2>
    <div class="lights-grid" id="lights"></div>
  </section>

  <section class="card garage" aria-label="Garage door">
    <h2 class="label">Garage</h2>
    <div class="garage-row">
      <div class="garage-door" aria-hidden="true"><div class="garage-slats" id="garage-slats"></div></div>
      <div class="garage-text"><div class="garage-status" id="garage-status">&nbsp;</div><div class="garage-note" id="garage-note">&nbsp;</div></div>
      <button type="button" class="garage-btn" id="garage-btn" disabled>&nbsp;</button>
    </div>
  </section>`,
  });
}

export function lightsPage(): string {
  return frame({
    tab: "lights",
    title: "Lights",
    script: "lights.js",
    body: h`
  <section class="card page-card" aria-label="All lights">
    <h2 class="page-title">All lights</h2>
    <div class="lights-grid all" id="lights"></div>
  </section>`,
  });
}

function key(name: string, label: string, cls = ""): Html {
  return h`<button type="button" class="rk ${cls}" data-key="${name}">${label}</button>`;
}

export function tvPage(): string {
  return frame({
    tab: "tv",
    title: "TV",
    script: "tv.js",
    body: h`
  <section class="card page-card" aria-label="TV">
    <div class="tv-head"><h2 class="page-title">TV</h2><span class="tv-status" id="tv-status">&nbsp;</span></div>
    <div class="tv-row">
      ${key("power", "Power", "rk-power")}
      <div class="tv-sources" id="tv-sources"></div>
    </div>
    <div class="dpad">
      <span></span>${key("up", "▲")}<span></span>
      ${key("left", "◀")}${key("ok", "OK", "rk-ok")}${key("right", "▶")}
      <span></span>${key("down", "▼")}<span></span>
    </div>
    <div class="tv-row tv-row3">${key("back", "Back")}${key("home", "Home")}${key("menu", "Menu")}</div>
    <div class="tv-pair">
      <div class="rocker">${key("vol_up", "Vol +")}<span class="rocker-label" id="tv-volume">Volume</span>${key("vol_down", "Vol −")}</div>
      <div class="rocker">${key("ch_up", "Ch +")}<span class="rocker-label">Channel</span>${key("ch_down", "Ch −")}</div>
    </div>
    <div class="tv-row tv-row3">${key("mute", "Mute")}${key("play", "Play")}${key("pause", "Pause")}</div>
  </section>`,
  });
}

export function camerasPage(): string {
  return frame({
    tab: "cameras",
    title: "Cameras",
    script: "cameras.js",
    body: h`
  <section class="card page-card cams-card" aria-label="Cameras">
    <h2 class="page-title" id="cam-title">Cameras</h2>
    <div class="cams" id="cams"></div>
    <div class="cam-big" id="cam-big" hidden></div>
  </section>`,
  });
}

export function acPage(): string {
  const modes = Object.entries(AC_MODES).map(([k, label]) => h`<button type="button" class="rk ac-opt" data-mode="${k}">${label}</button>`);
  return frame({
    tab: "ac",
    title: "Air conditioner",
    script: "ac.js",
    body: h`
  <section class="card page-card" aria-label="Air conditioner">
    <div class="tv-head"><h2 class="page-title">Air conditioner</h2><span class="tv-status" id="ac-status">&nbsp;</span></div>
    <div class="ac-temp">
      <button type="button" class="rk ac-step" id="ac-down" aria-label="Cooler">−</button>
      <div class="ac-big"><div class="ac-target" id="ac-target">--</div><div class="ac-now" id="ac-now">&nbsp;</div></div>
      <button type="button" class="rk ac-step" id="ac-up" aria-label="Warmer">+</button>
    </div>
    <button type="button" class="rk rk-power ac-power" id="ac-power">Power</button>
    <h3 class="ac-label">Mode</h3>
    <div class="ac-row">${modes}</div>
    <h3 class="ac-label">Turn off after <span class="ac-timer-left" id="ac-timer-left"></span></h3>
    <div class="ac-row" id="ac-timer-presets">
      <button type="button" class="rk ac-opt" data-timer="30">30 min</button>
      <button type="button" class="rk ac-opt" data-timer="60">1 hr</button>
      <button type="button" class="rk ac-opt" data-timer="120">2 hr</button>
      <button type="button" class="rk ac-opt" data-timer="240">4 hr</button>
    </div>
    <div class="ac-row ac-custom">
      <button type="button" class="rk ac-step ac-small" id="ac-t-down" aria-label="Shorter">−</button>
      <button type="button" class="rk ac-set" id="ac-t-set">Set 45 min</button>
      <button type="button" class="rk ac-step ac-small" id="ac-t-up" aria-label="Longer">+</button>
      <button type="button" class="rk ac-cancel" id="ac-t-cancel">Cancel timer</button>
    </div>
    <h3 class="ac-label">Zones</h3>
    <div class="ac-zones" id="ac-zones"></div>
  </section>`,
  });
}

export function printPage(): string {
  const opt = (id: string, value: string, label: string, on = false) => h`<button type="button" class="rk ac-opt${raw(on ? " current" : "")}" data-group="${id}" data-value="${value}">${label}</button>`;
  return frame({
    tab: "print",
    title: "Print & scan",
    script: "print.js",
    body: h`
  <section class="card page-card pr-card" aria-label="Print">
    <h2 class="page-title">Print</h2>
    <input type="file" id="pr-file" accept=".pdf,application/pdf,image/*" hidden>
    <button type="button" class="rk pr-choose" id="pr-choose">Choose a PDF or picture</button>
    <p class="pr-name" id="pr-name">No file chosen</p>
    <h3 class="ac-label">Copies</h3>
    <div class="ac-temp pr-copies">
      <button type="button" class="rk ac-step ac-small" id="pr-less" aria-label="Fewer copies">−</button>
      <div class="ac-big"><div class="pr-count" id="pr-count">1</div></div>
      <button type="button" class="rk ac-step ac-small" id="pr-more" aria-label="More copies">+</button>
    </div>
    <h3 class="ac-label">Colour</h3>
    <div class="ac-row">${opt("color", "auto", "Auto", true)}${opt("color", "color", "Colour")}${opt("color", "mono", "Black & white")}</div>
    <h3 class="ac-label">Sides</h3>
    <div class="ac-row">${opt("sides", "double", "Double-sided", true)}${opt("sides", "single", "Single-sided")}</div>
    <button type="button" class="rk rk-go pr-go" id="pr-print" disabled>Print</button>
    <p class="pr-note">Auto picks black and white for a text document and colour when it has pictures or colour.</p>
  </section>

  <section class="card page-card pr-card pr-queue" id="pr-queue" aria-label="Print queue" aria-live="polite" hidden>
    <h2 class="page-title">Print queue</h2>
    <ul class="pr-jobs" id="pr-jobs"></ul>
  </section>

  <section class="card page-card pr-card" aria-label="Scan">
    <h2 class="page-title">Scan</h2>
    <div class="ac-row">${opt("scancolor", "color", "Colour", true)}${opt("scancolor", "mono", "Black & white")}${opt("scanduplex", "single", "One side", true)}${opt("scanduplex", "double", "Both sides")}</div>
    <h3 class="ac-label">Email it to</h3>
    <input type="email" id="pr-email" class="pr-email" placeholder="name@example.com (blank: send to Telegram)" autocomplete="off" autocapitalize="off" spellcheck="false">
    <button type="button" class="rk rk-go pr-go" id="pr-scan">Scan</button>
    <p class="pr-note">Uses the document feeder if there is paper in it, otherwise the glass. "Both sides" only works from the feeder. With an address it is emailed from your Gmail; without one it goes to your Telegram.</p>
  </section>`,
  });
}

export function vacuumPage(): string {
  const drive = (move: string, label: string, cls = "") => h`<button type="button" class="rk ${cls}" data-drive="${move}">${label}</button>`;
  return frame({
    tab: "vacuum",
    title: "Vacuums",
    script: "vacuum.js",
    body: h`
  <section class="card page-card" aria-label="Vacuums">
    <h2 class="page-title">Vacuums</h2>
    <div class="vacs" id="vacs"><p class="vac-wait">Loading…</p></div>
  </section>

  <section class="card page-card vac-drive" aria-label="Remote control">
    <div class="tv-head"><h2 class="page-title">Remote control</h2><span class="tv-status" id="drive-status">Off</span></div>
    <div class="ac-row" id="drive-robots"></div>
    <div class="dpad">
      <span></span>${drive("forward", "▲")}<span></span>
      ${drive("left", "⟲")}${drive("end", "Stop", "rk-ok")}${drive("right", "⟳")}
      <span></span>${drive("back", "▼")}<span></span>
    </div>
    <p class="pr-note">Hold an arrow to drive. Driving takes the robot off its job; Stop hands it back. There is no camera here, so watch it in the room or on the map.</p>
  </section>`,
  });
}
