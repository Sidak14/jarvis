/* The air conditioner page: temperature, power, mode, fan speed and which zones are on. Needs home-common.js.
   The page sends small commands ({ mode: "cool" }, { zone: "lounge", on: true }); the server checks them. */
(function () {
  "use strict";

  var statusEl = document.getElementById("ac-status");
  var targetEl = document.getElementById("ac-target");
  var nowEl = document.getElementById("ac-now");
  var powerEl = document.getElementById("ac-power");
  var zonesEl = document.getElementById("ac-zones");
  var ac = null;          // the last state we were told
  var wantTarget = null;  // a temperature being tapped in, not sent yet
  var targetTimer = null;
  var busy = 0;           // until this time, don't repaint from a poll (a command is still settling)

  var custom = 45;        // minutes shown on the "Set" button; the − and + buttons change it (5 min steps)

  function left(ms) {
    var m = Math.max(0, Math.ceil(ms / 60000));
    var h = Math.floor(m / 60);
    return (h ? h + " hr " : "") + (m % 60) + " min";
  }
  function dur(m) { return m >= 60 && m % 60 === 0 ? m / 60 + " hr" : m > 60 ? Math.floor(m / 60) + " hr " + (m % 60) + " min" : m + " min"; }
  function fmt(n) { return (Math.round(n * 2) / 2).toFixed(1); }

  function paint() {
    if (!ac) return;
    var on = ac.power === "on";
    var parts = [ac.power === "unavailable" ? "Not reachable" : on ? "On" : "Off"];
    if (on && ac.action && ac.action !== "off") parts.push(ac.action.charAt(0).toUpperCase() + ac.action.slice(1));
    statusEl.textContent = parts.join(" · ");
    statusEl.className = "tv-status" + (on ? " on" : "");
    document.body.setAttribute("data-ac", on ? ac.mode || "cool" : "off"); // cool = ice blue, heat = orange, fan = green, off = grey
    var shown = wantTarget !== null ? wantTarget : ac.target;
    targetEl.textContent = shown === null ? "--" : fmt(shown) + "°";
    nowEl.textContent = ac.current === null ? " " : "Room " + fmt(ac.current) + "°";
    powerEl.textContent = on ? "Turn off" : "Turn on";
    powerEl.className = "rk rk-power ac-power" + (on ? "" : " off");

    // Turn-off timer. Home Assistant runs it (any length); the page only starts, shows and cancels it.
    var ends = ac.timerEndsAt ? Date.parse(ac.timerEndsAt) : NaN;
    var running = !isNaN(ends) && ends > Date.now();
    document.getElementById("ac-timer-left").textContent = running ? "· off in " + left(ends - Date.now()) : "";
    document.getElementById("ac-t-cancel").disabled = !running;
    document.getElementById("ac-t-set").textContent = "Set " + dur(custom);
    each("[data-timer]", function (b) { b.disabled = !on; });
    document.getElementById("ac-t-set").disabled = !on;

    each("[data-mode]", function (b) { mark(b, b.getAttribute("data-mode") === ac.mode); });
    each("[data-fan]", function (b) { mark(b, b.getAttribute("data-fan") === ac.fan); });

    if (!zonesEl.firstChild) {
      ac.zones.forEach(function (z) {
        var b = Home.el("button", "rk ac-zone");
        b.type = "button";
        b.setAttribute("data-zone", z.id);
        b.innerHTML = '<span class="ac-zone-name"></span><span class="ac-zone-temp"></span>';
        b.querySelector(".ac-zone-name").textContent = z.name;
        b.addEventListener("click", function () {
          var now = b.getAttribute("data-on") === "1";
          send({ zone: z.id, on: !now });
        });
        zonesEl.appendChild(b);
      });
    }
    ac.zones.forEach(function (z) {
      var b = zonesEl.querySelector('[data-zone="' + z.id + '"]');
      if (!b) return;
      b.setAttribute("data-on", z.on ? "1" : "0");
      mark(b, z.on === true);
      // A zone's temperature only shows when its sensor has a reading.
      var t = b.querySelector(".ac-zone-temp");
      t.textContent = z.temp === null ? "" : fmt(z.temp) + "°";
      t.style.display = z.temp === null ? "none" : "";
    });
  }

  function each(sel, fn) { Array.prototype.forEach.call(document.querySelectorAll(sel), fn); }
  function mark(b, on) { b.className = b.className.replace(/ current/g, "") + (on ? " current" : ""); }

  function load() {
    if (Date.now() < busy) return;
    Home.api("GET", "/api/ac").then(function (r) {
      if (r.status === 403) { Home.setMsg("This screen isn't allowed in. Log in with an allowed email.", true); return; }
      if (!r.json.ac) { Home.setMsg(r.json.error || "Can't read the air conditioner.", true); return; }
      Home.setMsg(r.json.applying ? "Applying " + r.json.applying.count + " change" + (r.json.applying.count === 1 ? "" : "s") + ", about " + r.json.applying.seconds + " s. The AC is slow, one at a time." : "");
      ac = r.json.ac;
      paint();
    }).catch(function () { Home.setMsg("Can't reach Jarvis.", true); });
  }

  function send(body) {
    busy = Date.now() + 6000; // the unit takes a few seconds to report back; don't flash the old value meanwhile
    Home.setMsg("Queued…");
    // show the change right away
    if (ac) {
      if (body.zone) ac.zones.forEach(function (z) { if (z.id === body.zone) z.on = body.on; });
      if (body.power !== undefined) ac.power = body.power ? "on" : "off";
      if (body.mode) ac.mode = body.mode;
      if (body.fan) ac.fan = body.fan;
      if (body.timer === 0) ac.timerEndsAt = null;
      paint();
    }
    Home.api("POST", "/api/ac", body).then(function (r) {
      Home.setMsg(r.json.ok ? (r.json.queued ? "Queued: about " + r.json.seconds + " s. The AC takes one change at a time." : "") : (r.json.error || "That didn't work."), !r.json.ok);
      if (!r.json.ok) busy = 0;
    }).catch(function () { Home.setMsg("Can't reach Jarvis.", true); busy = 0; })
      .then(function () { setTimeout(function () { busy = 0; load(); }, 2500); });
  }

  // Temperature: each tap moves half a degree; the new value is sent once the taps stop.
  function step(delta) {
    if (!ac || ac.target === null) return;
    var from = wantTarget !== null ? wantTarget : ac.target;
    wantTarget = Math.min(ac.max, Math.max(ac.min, from + delta));
    paint();
    clearTimeout(targetTimer);
    targetTimer = setTimeout(function () {
      var t = wantTarget;
      send({ target: t });
      ac.target = t;
      wantTarget = null;
    }, 700);
  }
  document.getElementById("ac-down").addEventListener("click", function () { step(-0.5); });
  document.getElementById("ac-up").addEventListener("click", function () { step(0.5); });
  each("[data-timer]", function (b) { b.addEventListener("click", function () { startTimer(parseInt(b.getAttribute("data-timer"), 10)); }); });
  document.getElementById("ac-t-down").addEventListener("click", function () { custom = Math.max(5, custom - 5); paint(); });
  document.getElementById("ac-t-up").addEventListener("click", function () { custom = Math.min(1440, custom + 5); paint(); });
  document.getElementById("ac-t-set").addEventListener("click", function () { startTimer(custom); });
  document.getElementById("ac-t-cancel").addEventListener("click", function () { send({ timer: 0 }); });
  function startTimer(min) {
    if (ac) ac.timerEndsAt = new Date(Date.now() + min * 60000).toISOString(); // shown at once; the poll confirms it
    send({ timer: min });
  }
  powerEl.addEventListener("click", function () { if (ac) send({ power: ac.power !== "on" }); });
  each("[data-mode]", function (b) { b.addEventListener("click", function () { send({ mode: b.getAttribute("data-mode") }); }); });
  each("[data-fan]", function (b) { b.addEventListener("click", function () { send({ fan: b.getAttribute("data-fan") }); }); });

  Home.every(5000, load);
})();
