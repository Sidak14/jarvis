/* Illustrated sky for the Family Hub. Times and moon position are estimates, for display only. */
(function () {
  "use strict";
  var rad = Math.PI / 180, sin = Math.sin, cos = Math.cos;
  var id = function (name) { return document.getElementById(name); };
  var dialog = id("sky-dialog"), range = id("sky-range"), scenes = document.querySelectorAll("[data-scene]");
  var mode = "Auto", place, preview = null;
  // Zenith, horizon, sunlight, far ridge, middle ridge, forest, foreground.
  var colors = {
    Dawn:   ["504f83", "ffb699", "ffdeb7", "a18091", "735f82", "473e64", "242239"],
    Day:    ["2e527c", "a8cfe0", "fff5d8", "7095ae", "486e8b", "274964", "10273c"],
    Sunset: ["61416b", "ff985b", "ffdc94", "ba6e62", "825064", "512f49", "271e35"],
    Dusk:   ["272951", "c48094", "ffd1b7", "755579", "463e68", "292945", "171d33"],
    Night:  ["070e23", "344e77", "e8f3ff", "263d60", "1c2c4a", "121f39", "091225"]
  };
  function estimate() {
    var zone = "";
    try { zone = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch (e) {}
    if (!zone || zone === "Australia/Sydney") return { lat: -33.87, lon: 151.21, name: "Sydney · estimate" };
    // A time zone gives only an approximate longitude. Use an equatorial day until location is available.
    return { lat: 0, lon: -new Date().getTimezoneOffset() / 4, name: "Time zone · estimate" };
  }
  place = estimate();
  try {
    var saved = JSON.parse(localStorage.getItem("jarvis-sky"));
    if (saved) {
      if (Object.prototype.hasOwnProperty.call(colors, saved.mode)) mode = saved.mode;
      if (typeof saved.lat === "number" && Math.abs(saved.lat) <= 90 && typeof saved.lon === "number" && Math.abs(saved.lon) <= 180)
        place = { lat: saved.lat, lon: saved.lon, name: "Device location" };
    }
  } catch (e) {}
  function save() {
    var data = { mode: mode };
    if (place.name === "Device location") { data.lat = place.lat; data.lon = place.lon; }
    try { localStorage.setItem("jarvis-sky", JSON.stringify(data)); } catch (e) {}
  }

  // NOAA solar equations, evaluated at local noon (including today's daylight saving offset).
  // https://gml.noaa.gov/grad/solcalc/solareqns.PDF
  function sun(date) {
    var y = date.getFullYear(), jan = Date.UTC(y, 0, 1);
    var g = 2 * Math.PI * (Date.UTC(y, date.getMonth(), date.getDate()) - jan) / (Date.UTC(y + 1, 0, 1) - jan);
    var eq = 229.18 * (0.000075 + 0.001868*cos(g) - 0.032077*sin(g) - 0.014615*cos(2*g) - 0.040849*sin(2*g));
    var dec = 0.006918 - 0.399912*cos(g) + 0.070257*sin(g) - 0.006758*cos(2*g) + 0.000907*sin(2*g) - 0.002697*cos(3*g) + 0.00148*sin(3*g);
    var lat = place.lat * rad, noon = 720 - 4 * place.lon - eq - new Date(y, date.getMonth(), date.getDate(), 12).getTimezoneOffset();
    var angle = (cos(90.833 * rad) - sin(lat)*sin(dec)) / (cos(lat)*cos(dec));
    var half = Math.acos(Math.max(-1, Math.min(1, angle))) * 4 / rad;
    return { rise: noon - half, set: noon + half, polar: Math.abs(angle) >= 1 };
  }
  // Leading terms of the lunar orbit from https://www.aa.quae.nl/en/reken/hemelpositie.html
  function moon(date) {
    var d = (date.getTime() - Date.UTC(2000, 0, 1, 12)) / 86400000;
    var lon = rad * (218.316 + 13.176396*d + 6.289*sin(rad*(134.963 + 13.064993*d)));
    var lat = rad * 5.128*sin(rad*(93.272 + 13.22935*d)), tilt = 23.44*rad;
    var ra = Math.atan2(sin(lon)*cos(tilt) - Math.tan(lat)*sin(tilt), cos(lon));
    var dec = Math.asin(sin(lat)*cos(tilt) + cos(lat)*sin(tilt)*sin(lon));
    var hour = rad*(280.46 + 360.985647*d + place.lon) - ra, phi = place.lat*rad;
    var altitude = sin(phi)*sin(dec) + cos(phi)*cos(dec)*cos(hour);
    var phase = lon - rad*(280.46 + 0.9856474*d + 1.915*sin(rad*(357.528 + 0.9856003*d)));
    var names = ["New moon", "Waxing crescent", "First quarter", "Waxing gibbous", "Full moon", "Waning gibbous", "Last quarter", "Waning crescent"];
    var name = names[(Math.round(phase / (45*rad)) % 8 + 8) % 8];
    return { phase: phase, altitude: altitude, eastWest: sin(hour), label: name + " · " + Math.round(50*(1-cos(phase))) + "% lit · " + (altitude > 0 ? "Above" : "Below") + " horizon" };
  }
  function mix(a, b, f) { return a + (b - a) * f; }
  function skyAt(t, solar, selected) {
    var rise = solar.rise, set = solar.set, span = set - rise;
    var stops = [[rise-75,"Night"], [rise,"Dawn"], [rise+90,"Day"], [set-100,"Day"], [set-10,"Sunset"], [set+30,"Dusk"], [set+85,"Night"]];
    if (solar.polar) selected = selected === "Auto" ? (span ? "Day" : "Night") : selected;
    var a = selected, b = selected, f = 0;
    if (selected === "Auto") {
      a = b = "Night";
      for (var i = 1; i < stops.length; i++) {
        var start = stops[i-1], end = stops[i];
        if (t >= start[0] && t < end[0]) {
          a = start[1]; b = end[1]; f = (t-start[0]) / (end[0]-start[0]);
          break;
        }
      }
    } else t = { Dawn: rise, Day: rise+0.7*span, Sunset: set-10, Dusk: set+30, Night: 0 }[selected];
    var palette = colors[a].map(function (hex, i) {
      return "rgb(" + [0,2,4].map(function (j) {
        return Math.round(mix(parseInt(hex.substr(j,2),16), parseInt(colors[b][i].substr(j,2),16), f));
      }).join(",") + ")";
    });
    return { name: f < 0.5 ? a : b, palette: palette, progress: (t-rise)/(span || 1), night: mix(a === "Night" ? 1 : 0, b === "Night" ? 1 : 0, f) };
  }

  function paint(canvas, sky, lunar) {
    var w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    var scale = Math.min(window.devicePixelRatio || 1, 2, 1920 / Math.max(w, h));
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
    var ctx = canvas.getContext("2d"), c = sky.palette, seed = 37;
    ctx.scale(scale, scale);
    // Keep the same mountain outlines and trees across resizes and lighting changes.
    function random() { seed = seed * 16807 % 2147483647; return seed / 2147483647; }
    var grad = ctx.createLinearGradient(0,0,0,h*0.65);
    grad.addColorStop(0,c[0]); grad.addColorStop(0.34,c[0]); grad.addColorStop(1,c[1]);
    ctx.fillStyle = grad;
    ctx.fillRect(0,0,w,h);
    ctx.fillStyle = "#fff";
    for (var i = 0; i < 150; i++) {
      ctx.globalAlpha = sky.night * random();
      var size = (0.5 + random()) * w/850;
      ctx.fillRect(random()*w, random()*h*0.54, size, size);
    }
    function disc(x,y,r,color) {
      ctx.fillStyle = color;
      ctx.beginPath(); ctx.arc(x,y,r,0,Math.PI*2); ctx.fill();
    }
    function halo(x,y,r,color) {
      var glow = ctx.createRadialGradient(x,y,0,x,y,r);
      glow.addColorStop(0,color); glow.addColorStop(1,color.replace("rgb(", "rgba(").replace(")", ",0)"));
      disc(x,y,r,glow);
    }
    var p = sky.progress, x = (0.06+0.88*p)*w, y = (0.39-0.27*sin(Math.PI*p))*h, r = Math.min(w*0.05,h*0.1);
    if (p > -0.12 && p < 1.12) {
      ctx.globalAlpha = 0.32;
      halo(x,y,r*8,c[1]); halo(x,y,r*2,c[2]);
      ctx.globalAlpha = 1;
      disc(x,y,r,c[2]);
    }
    if (lunar.altitude > 0 && sky.night > 0) {
      x = w*(0.5+0.42*lunar.eastWest);
      y = h*(0.42-0.30*lunar.altitude);
      ctx.globalAlpha = sky.night*0.24;
      halo(x,y,r*4,"rgb(194,223,255)");
      ctx.globalAlpha = sky.night;
      disc(x,y,r,"#263853");
      ctx.fillStyle = "#e2efff";
      var side = (sin(lunar.phase) > 0 ? 1 : -1) * (place.lat < 0 ? -1 : 1);
      ctx.beginPath();
      for (i = 0; i <= 100; i++) {
        var angle = i*Math.PI/50;
        ctx.lineTo(x + side*r*sin(angle)*(i > 50 ? -cos(lunar.phase) : 1), y + r*cos(angle));
      }
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    function pine(px,py,height) {
      ctx.moveTo(px,py-height);
      for (var side = -1; side <= 1; side += 2) {
        for (var j = 1; j <= 11; j++) {
          var t = (side < 0 ? j : 12-j)/11, width = height*(0.03+t*0.18)*(0.65+random()*0.5)*side;
          var bottom = py-height*(1-t);
          ctx.lineTo(px+width*(side < 0 ? 0.35 : 1), bottom-(side < 0 ? height*0.13 : 0));
          ctx.lineTo(px+width*(side < 0 ? 1 : 0.35), bottom-(side < 0 ? 0 : height*0.13));
        }
      }
      ctx.closePath();
    }
    function ridge(points, color, trees) {
      var count = 560;
      ctx.fillStyle = color;
      ctx.beginPath(); ctx.moveTo(0,h);
      var noise = 0, forest = [];
      for (var k = 0; k < count; k++) {
        var u = k/count*(points.length-1), n = Math.floor(u);
        noise = noise*0.84 + (random()-0.5)*0.009;
        var px = k/count*w, py = h*(mix(points[n],points[n+1],u-n)+noise);
        ctx.lineTo(px,py);
        if (trees && k%trees === 0) forest.push([px,py+h*0.008,h*trees*(0.008+random()*0.029)*(0.65+Math.abs(2*k/count-1))]);
      }
      ctx.lineTo(w,py); ctx.lineTo(w,h); ctx.closePath(); ctx.fill();
      ctx.beginPath();
      forest.forEach(function (tree) { pine(tree[0],tree[1],tree[2]); });
      ctx.fill();
    }
    ridge([0.52,0.39,0.56,0.48,0.57,0.44,0.31,0.45,0.58,0.56,0.42,0.28,0.44,0.5,0.39,0.48,0.41], c[3], 0);
    ridge([0.52,0.64,0.54,0.66,0.5,0.65,0.72,0.62,0.47,0.58,0.44,0.53,0.45], c[4], 1);
    ridge([0.49,0.61,0.66,0.72,0.84,0.78,0.66,0.6,0.52], c[5], 2);
    ridge([0.57,0.72,0.78,0.84,0.93,0.85,0.73,0.65,0.54], c[6], 5);
    ctx.globalCompositeOperation = "destination-out";
    grad = ctx.createLinearGradient(0,h*0.79,0,h);
    grad.addColorStop(0,"transparent"); grad.addColorStop(1,"black");
    ctx.fillStyle = grad; ctx.fillRect(0,0,w,h);
  }

  function time(minutes) {
    var m = (Math.round(minutes) + 1440) % 1440;
    return (Math.floor(m/60)%12 || 12) + ":" + ("0" + m%60).slice(-2) + (m < 720 ? " AM" : " PM");
  }
  function render(previewOnly) {
    var now = new Date(), solar = sun(now), minutes = now.getHours()*60 + now.getMinutes();
    var current = skyAt(minutes, solar, mode);
    if (!previewOnly) {
      document.body.setAttribute("data-sky", current.name);
      id("scene-name").textContent = current.name;
      id("lighting").setAttribute("aria-label", "Display lighting: " + (mode === "Auto" ? "Auto, " : "") + current.name);
      paint(id("sky"), current, moon(now));
    }
    if (dialog.hidden) return;
    var t = preview === null ? minutes : preview;
    var lunar = moon(new Date(now.getFullYear(),now.getMonth(),now.getDate(),0,t));
    range.value = String(t);
    range.setAttribute("aria-valuetext", time(t));
    id("sky-time").textContent = (preview === null ? "Now" : "Preview") + " · " + time(t);
    id("sky-status").textContent = mode === "Auto" ? "Auto · " + current.name : mode;
    id("sky-rise").textContent = "Sunrise " + (solar.polar ? "—" : time(solar.rise));
    id("sky-set").textContent = "Sunset " + (solar.polar ? "—" : time(solar.set));
    id("sky-moon").textContent = lunar.label;
    id("sky-location").textContent = place.name;
    var located = place.name === "Device location";
    id("sky-change").textContent = located ? "Reset" : "Change";
    id("sky-change").setAttribute("aria-label", located ? "Reset to estimated location" : "Use device location");
    for (var i = 0; i < scenes.length; i++) scenes[i].setAttribute("aria-pressed", String(mode === scenes[i].getAttribute("data-scene")));
    paint(id("sky-preview"), preview === null ? current : skyAt(t, solar, "Auto"), lunar);
  }
  function close() {
    dialog.hidden = true;
    id("lighting").setAttribute("aria-expanded", "false");
    id("lighting").focus();
  }
  id("lighting").addEventListener("click", function () {
    preview = null;
    dialog.hidden = false;
    this.setAttribute("aria-expanded", "true");
    render(true);
    id("sky-close").focus();
  });
  id("sky-close").addEventListener("click", close);
  dialog.addEventListener("click", function (e) { if (e.target === dialog) close(); });
  document.addEventListener("keydown", function (e) {
    if (dialog.hidden) return;
    if (e.key === "Escape") close();
    if (e.key === "Tab") {
      var controls = dialog.querySelectorAll("button:not([disabled]),input");
      var first = controls[0], last = controls[controls.length - 1];
      if (document.activeElement === (e.shiftKey ? first : last)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      }
    }
  });
  for (var i = 0; i < scenes.length; i++) scenes[i].addEventListener("click", function () {
    mode = this.getAttribute("data-scene");
    preview = null;
    save();
    render();
  });
  range.addEventListener("input", function () {
    preview = Number(range.value);
    render(true);
  });
  id("sky-change").addEventListener("click", function () {
    var button = this;
    if (place.name === "Device location") {
      place = estimate();
      save();
      render();
      return;
    }
    function unavailable() {
      button.disabled = false;
      id("sky-location").textContent = "Location unavailable · " + place.name;
    }
    if (!navigator.geolocation) return unavailable();
    button.disabled = true;
    id("sky-location").textContent = "Locating…";
    navigator.geolocation.getCurrentPosition(function (p) {
      button.disabled = false;
      // A tenth of a degree is precise enough. Never store the full coordinates.
      place = { lat: Math.round(p.coords.latitude*10)/10, lon: Math.round(p.coords.longitude*10)/10, name: "Device location" };
      save();
      render();
    }, unavailable, { timeout: 10000 });
  });
  window.addEventListener("resize", function () { render(); });
  document.addEventListener("visibilitychange", function () { if (!document.hidden) render(); });
  render();
  setInterval(function () { if (!document.hidden) render(); }, 60000);
})();
