import { h, raw, type Html } from "../ui/html";
import { HOME_LOCATION } from "./weather";
import { AC_MODES } from "./ac";

// The HTML files of the home screen. Each page is an empty frame that its script fills from /dashboard/api/...
// Samsung Family Hub browsers are old: plain HTML and CSS, no framework, nothing fancy (see public/*.js).

export const HOME_ASSET_VERSION = "24";

type Tab = "home" | "lights" | "tv" | "ac" | "vacuum" | "print" | "cameras";
// Each tab's icon is a path in a 24x24 box, drawn as a line.
const TABS: { key: Tab; label: string; href: string; icon: string }[] = [
  { key: "home", label: "Home", href: "/dashboard", icon: "M3 11l9-8 9 8M5 9.5V20h5v-6h4v6h5V9.5" },
  { key: "lights", label: "Lights", href: "/dashboard/lights", icon: "M9 18h6M10 21.5h4M12 2.5a6.5 6.5 0 0 0-4 11.6c.8.7 1.2 1.5 1.2 2.4h5.6c0-.9.4-1.7 1.2-2.4A6.5 6.5 0 0 0 12 2.5z" },
  { key: "tv", label: "TV", href: "/dashboard/tv", icon: "M2 6h20v15H2zM7 1l5 5 5-5" },
  { key: "ac", label: "AC", href: "/dashboard/ac", icon: "M12 2.5v19M4.2 7l15.6 10M19.8 7L4.2 17M9.5 4.5L12 7l2.5-2.5M9.5 19.5L12 17l2.5 2.5" },
  { key: "vacuum", label: "Vacuum", href: "/dashboard/vacuum", icon: "M12 3.5a8.5 8.5 0 1 0 0 17a8.5 8.5 0 1 0 0-17zM12 8a4 4 0 1 0 0 8a4 4 0 1 0 0-8zM8 4.5h8" },
  { key: "print", label: "Print", href: "/dashboard/print", icon: "M7 9V3h10v6M7 17H4v-7.5h16V17h-3M7 14h10v7H7z" },
  { key: "cameras", label: "Cameras", href: "/dashboard/cameras", icon: "M2 6h14v12H2zM16 10l6-4v12l-6-4z" },
];

function frame(opts: { tab: Tab; title: string; script: string; body: Html }): string {
  const tabs = TABS.map(
    (t) => h`<a class="tab t-${raw(t.key)}${raw(t.key === opts.tab ? " on" : "")}" ${t.key === opts.tab ? h`aria-current="page"` : null} href="${t.href}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${t.icon}"/></svg><span>${t.label}</span></a>`,
  );
  return h`<!doctype html>
<html lang="en-AU"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no">
<meta name="color-scheme" content="dark">
<meta name="robots" content="noindex">
<title>${opts.title} · Jarvis</title>
<link rel="stylesheet" href="/dashboard/assets/fridge.css?v=${HOME_ASSET_VERSION}">
<script src="/dashboard/assets/moon.js?v=${HOME_ASSET_VERSION}" defer></script>
<script src="/dashboard/assets/weather-art.js?v=${HOME_ASSET_VERSION}" defer></script>
<script src="/dashboard/assets/sky.js?v=${HOME_ASSET_VERSION}" defer></script>
<script src="/dashboard/assets/home-common.js?v=${HOME_ASSET_VERSION}" defer></script>
<script src="/dashboard/assets/weather.js?v=${HOME_ASSET_VERSION}" defer></script>
<script src="/dashboard/assets/${opts.script}?v=${HOME_ASSET_VERSION}" defer></script>
</head><body class="home tab-${raw(opts.tab)}">
<canvas id="sky" aria-hidden="true" data-place="${HOME_LOCATION.name}" data-lat="${HOME_LOCATION.lat}" data-lon="${HOME_LOCATION.lon}" data-zone="${HOME_LOCATION.zone}"></canvas>
<div class="screen">
  <header class="hero">
    <div>
      <time><span id="clock"></span><span id="clock-ap"></span></time>
      <div id="date"></div>
    </div>
    <button id="lighting" aria-haspopup="dialog" aria-label="Display lighting"><span aria-hidden="true" class="sun">☀</span><span id="scene-name">Auto</span> ﹀</button>
    <button id="fullscreen" aria-label="Full screen" hidden><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6"/></svg></button>
  </header>
  <main>${opts.body}</main>
  <p class="msg" id="msg" role="status" aria-live="polite"></p>
  <nav class="tabs" aria-label="Household controls">${tabs}</nav>
</div>
<div id="sky-dialog" role="dialog" aria-modal="true" aria-labelledby="sky-title" hidden>
  <section class="card">
    <button id="sky-close" aria-label="Close">×</button>
    <h2 id="sky-title">Display lighting</h2>
    <p id="sky-status"></p>
    <canvas id="sky-preview" aria-hidden="true"></canvas>
    <div class="row"><strong id="sky-time"></strong>Today's sky</div>
    <input id="sky-range" aria-label="Preview today's sky" type="range" min="0" max="1439">
    <div class="row"><span id="sky-rise"></span><span id="sky-set"></span></div>
    <div class="row lunar"><span id="moon-rise"></span><span id="moon-set"></span></div>
    <p id="sky-moon"></p>
    <div class="row"><span id="sky-location"></span><button id="sky-change" aria-label="Use device location">Change</button></div>
    <div class="scenes" role="group" aria-label="Display scene">
      ${["Auto","Dawn","Day","Sunset","Dusk","Night"].map((scene,i) => h`<button data-scene="${scene}"><span aria-hidden="true">${["◷","⛅︎","☀︎","☼","☁︎","☾"][i]}</span>${scene}</button>`)}
    </div>
    <p>Auto follows the sun, moon and ${HOME_LOCATION.name} weather. Choose a scene to keep it fixed.</p>
    <p>Forecast from <a class="provider" href="https://open-meteo.com/" target="_blank" rel="noopener noreferrer">Open-Meteo</a> (<a class="provider" href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener noreferrer">CC BY 4.0</a>), rounded for display. Rain shows the day's highest hourly chance of precipitation.</p>
  </section>
</div>
</body></html>`.value;
}

export function homePage(): string {
  return frame({
    tab: "home",
    title: "Home",
    script: "home.js",
    body: h`
  <div class="overview">
    <div class="welcome">
      <h1 id="greet"></h1>
      <div class="weather-now">
        <span id="conditions" role="status"></span>
        <a id="weather-credit" class="provider" href="https://open-meteo.com/" target="_blank" rel="noopener noreferrer" hidden>Open-Meteo</a>
      </div>
    </div>
    <section id="forecast" aria-label="${HOME_LOCATION.name} seven-day forecast" hidden></section>
    <div class="house">
      <section class="people" id="people" aria-label="Who is where"></section>
      <section class="card garage" aria-label="Garage door">
        <h2 class="label">Garage</h2>
        <div class="garage-row">
          <div class="garage-door" aria-hidden="true"><div class="garage-slats" id="garage-slats"></div></div>
          <div class="garage-text"><div class="garage-status" id="garage-status">&nbsp;</div><div class="garage-note" id="garage-note">&nbsp;</div></div>
          <button type="button" class="garage-btn" id="garage-btn" disabled>&nbsp;</button>
        </div>
      </section>
    </div>
    <section class="card lights" aria-label="Lights">
      <div class="light-head">
        <a href="/dashboard/lights">Lights · <span id="light-count"></span> →</a>
        <button id="prev" aria-label="Previous lights">‹</button>
        <button id="next" aria-label="Next lights">›</button>
      </div>
      <div class="lights-grid" id="lights"></div>
    </section>
  </div>`,
  });
}

export function lightsPage(): string {
  return frame({
    tab: "lights",
    title: "Lights",
    script: "lights.js",
    body: h`
  <section class="light-page" aria-label="All lights">
    <aside class="card">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="${TABS[1].icon}"/></svg>
      <h2 class="page-title">Lights</h2><span id="light-count"></span>
      <button class="primary" id="all-off" disabled>All off</button>
    </aside>
    <div class="light-list">
      <div class="filters">${["All","Inside","Outside"].map(area => h`<button data-area="${area}" aria-pressed="${String(area === "All")}">${area}</button>`)}</div>
      <div class="lights-grid all" id="lights"></div>
    </div>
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
    <div class="device-columns">
      <div>
        <div class="tv-row">
          ${key("power", "Power", "rk-power")}
          <div class="tv-sources" id="tv-sources"></div>
        </div>
        <div class="dpad">
          <span></span>${key("up", "▲")}<span></span>
          ${key("left", "◀")}${key("ok", "OK", "rk-ok primary")}${key("right", "▶")}
          <span></span>${key("down", "▼")}<span></span>
        </div>
        <div class="tv-row tv-row3">${key("back", "Back")}${key("home", "Home")}${key("menu", "Menu")}</div>
      </div>
      <div class="tv-playback">
        <h3 class="ac-label">Sound &amp; playback</h3>
        <div class="tv-pair">
          <div class="rocker">${key("vol_up", "Vol +")}<span class="rocker-label" id="tv-volume">Volume</span>${key("vol_down", "Vol −")}</div>
          <div class="rocker">${key("ch_up", "Ch +")}<span class="rocker-label">Channel</span>${key("ch_down", "Ch −")}</div>
        </div>
        <div class="tv-row tv-row3">${key("mute", "Mute")}${key("play", "Play")}${key("pause", "Pause")}</div>
      </div>
    </div>
  </section>`,
  });
}

export function camerasPage(): string {
  return frame({
    tab: "cameras",
    title: "Cameras",
    script: "cameras.js",
    body: h`
  <section class="cams-card" aria-label="Cameras">
    <div class="cam-head"><h1 id="cam-title">Cameras</h1><span id="cam-count"></span>
      <button id="cam-fit" aria-pressed="false">⛶ &nbsp; Fit views</button>
    </div>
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
    <div class="device-columns">
      <div>
        <div class="ac-temp">
          <button type="button" class="rk ac-step" id="ac-down" aria-label="Cooler">−</button>
          <div class="ac-big"><div class="ac-target" id="ac-target">--</div><div class="ac-now" id="ac-now">&nbsp;</div></div>
          <button type="button" class="rk ac-step" id="ac-up" aria-label="Warmer">+</button>
        </div>
        <button type="button" class="rk primary ac-power" id="ac-power">Power</button>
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
      </div>
      <div>
        <h3 class="ac-label">Room zones</h3>
        <div class="ac-zones" id="ac-zones"></div>
      </div>
    </div>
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
  <div class="device-columns">
    <section class="card page-card pr-card" aria-label="Print">
      <h2 class="page-title"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9V3h12v6M6 17H2V9h20v8h-4M6 14h12v7H6zM17 11.5h1"/></svg>Print</h2>
      <input type="file" id="pr-file" accept=".pdf,application/pdf,image/*" hidden>
      <button type="button" class="rk pr-field" id="pr-choose">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 2h10l6 6v14H4zM14 2v6h6M12 18v-7m-3 3 3-3 3 3"/></svg>
        <span id="pr-name">Choose PDF or image</span>
      </button>
      <div class="pr-copies">
        <span>Copies</span>
        <button type="button" class="rk ac-step ac-small" id="pr-less" aria-label="Fewer copies">−</button>
        <span id="pr-count">1</span>
        <button type="button" class="rk ac-step ac-small" id="pr-more" aria-label="More copies">+</button>
      </div>
      <div class="pr-options" role="group" aria-label="Colour">${opt("color", "auto", "Auto", true)}${opt("color", "color", "Colour")}${opt("color", "mono", "Black & white")}</div>
      <div class="pr-options" role="group" aria-label="Sides">${opt("sides", "single", "Single-sided")}${opt("sides", "double", "Double-sided", true)}</div>
      <button type="button" class="rk primary pr-go" id="pr-print" disabled>Preview print job</button>
    </section>

    <section class="card page-card pr-card" aria-label="Scan">
      <h2 class="page-title"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 7V2h5m10 0h5v5m0 10v5h-5M7 22H2v-5M6 6h12v12H6z"/></svg>Scan</h2>
      <label class="pr-field">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 4h20v16H2zM2 4l10 10L22 4M2 20l7-9m6 0 7 9"/></svg>
        <input type="email" id="pr-email" class="pr-email" aria-label="Email it to (optional)" placeholder="Email address (optional)" autocomplete="off" autocapitalize="off" spellcheck="false">
      </label>
      <p class="pr-note">Leave blank for Telegram. Use the feeder for double-sided scans.</p>
      <div class="pr-options" role="group" aria-label="Colour">${opt("scancolor", "color", "Colour", true)}${opt("scancolor", "mono", "Black & white")}</div>
      <div class="pr-options" role="group" aria-label="Sides">${opt("scanduplex", "single", "Single-sided", true)}${opt("scanduplex", "double", "Double-sided")}</div>
      <button type="button" class="rk primary pr-go" id="pr-scan">Scan</button>
    </section>
  </div>

  <section class="card page-card pr-card pr-queue" id="pr-queue" aria-label="Print queue" aria-live="polite" hidden>
    <h2 class="page-title">Print queue</h2>
    <ul class="pr-jobs" id="pr-jobs"></ul>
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
  <div class="device-columns">
    <section class="card page-card" aria-label="Vacuums">
      <h2 class="page-title">Vacuums</h2>
      <div class="pr-options" id="drive-robots" role="group" aria-label="Select vacuum"></div>
      <div class="vacs" id="vacs"><p class="vac-wait">Loading…</p></div>
    </section>

    <section class="card page-card vac-drive" aria-label="Remote control">
      <div class="tv-head"><h2 class="page-title">Remote control</h2><span class="tv-status" id="drive-status">Off</span></div>
      <h3 class="vac-name" id="drive-name"></h3>
      <div class="dpad">
        <span></span>${drive("forward", "▲")}<span></span>
        ${drive("left", "⟲")}${drive("end", "Stop", "rk-ok primary")}${drive("right", "⟳")}
        <span></span>${drive("back", "▼")}<span></span>
      </div>
      <p class="pr-note">Hold an arrow to drive. Driving takes the robot off its job; Stop hands it back. There is no camera here, so watch it in the room or on the map.</p>
    </section>
  </div>`,
  });
}
