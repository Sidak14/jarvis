/* The Vacuum page: both Roborocks (state, map, rooms, settings, routines) and a joystick. Needs home-common.js.
   The page sends names and room numbers; the server checks them against vacuum.ts and the robot's own map. */
(function () {
  "use strict";

  var listEl = document.getElementById("vacs");
  var driveStatus = document.getElementById("drive-status");
  var driveRobots = document.getElementById("drive-robots");
  var cards = {}; // id -> { el, parts..., picked: {roomId: true}, key }
  var driveId = null;
  var driving = false;
  var STATE = { docked: "Docked", cleaning: "Cleaning", returning: "Going home", paused: "Paused", idle: "Idle", error: "Error", unavailable: "Not reachable" };
  var NICE = { vac_and_mop: "Vacuum + mop", max_plus: "Max+", smart_mode: "Smart", deep_plus: "Deep+", custom_water_flow: "Custom" };
  function nice(s) {
    if (NICE[s]) return NICE[s];
    s = String(s).replace(/_/g, " ");
    return s.charAt(0).toUpperCase() + s.slice(1);
  }

  function send(id, body, after) {
    return Home.api("POST", "/api/vacuum/" + id, body).then(function (r) {
      Home.setMsg(r.json.ok ? "" : (r.json.error || "That didn't work."), !r.json.ok);
      if (after !== false) setTimeout(load, 1200);
      return r.json.ok;
    }).catch(function () { Home.setMsg("Can't reach Jarvis.", true); return false; });
  }

  function button(label, cls, onTap) {
    var b = Home.el("button", "rk " + (cls || ""), label);
    b.type = "button";
    b.addEventListener("click", onTap);
    return b;
  }
  function row(cls) { return Home.el("div", "ac-row " + (cls || "")); }
  function label(text) { return Home.el("h3", "ac-label", text); }

  function build(v) {
    var c = { picked: {}, key: "" };
    var el = Home.el("section", "vac");
    var head = Home.el("div", "tv-head");
    head.appendChild(Home.el("h3", "vac-name", v.name));
    c.status = Home.el("span", "tv-status", " ");
    head.appendChild(c.status);
    el.appendChild(head);
    c.map = Home.el("img", "vac-map");
    c.map.alt = v.name + " map";
    c.map.hidden = true;
    el.appendChild(c.map);
    c.line = Home.el("p", "vac-line", " ");
    el.appendChild(c.line);
    c.tanks = Home.el("p", "vac-line vac-tanks", " ");
    el.appendChild(c.tanks);

    var main = row();
    main.appendChild(button("Start", "vac-go", function () { send(v.id, { action: "start" }); }));
    main.appendChild(button("Pause", "", function () { send(v.id, { action: "pause" }); }));
    main.appendChild(button("Dock", "", function () { send(v.id, { action: "dock" }); }));
    main.appendChild(button("Find", "", function () { send(v.id, { action: "locate" }); }));
    el.appendChild(main);
    c.dockRow = row();
    c.dockRow.appendChild(button("Empty bin", "", function () { send(v.id, { action: "empty_bin" }); }));
    c.dockRow.appendChild(button("Wash mop", "", function () { send(v.id, { action: "wash_mop" }); }));
    c.dockRow.appendChild(button("Spot clean", "", function () { send(v.id, { action: "spot" }); }));
    el.appendChild(c.dockRow);

    el.appendChild(label("Rooms"));
    c.rooms = Home.el("div", "vac-rooms");
    el.appendChild(c.rooms);
    c.cleanBtn = button("Pick rooms to clean", "primary vac-clean", function () {
      var ids = Object.keys(c.picked).map(Number);
      if (!ids.length) return;
      send(v.id, { rooms: ids, repeat: 1 }).then(function (ok) { if (ok) { c.picked = {}; c.key = ""; } });
    });
    c.cleanBtn.disabled = true;
    el.appendChild(c.cleanBtn);

    c.extra = Home.el("div", "vac-extra");
    el.appendChild(c.extra);
    c.el = el;
    listEl.appendChild(el);
    cards[v.id] = c;
    return c;
  }

  function paintRooms(v, c) {
    var key = v.rooms.map(function (r) { return r.id + r.name; }).join("|") + "|" + Object.keys(c.picked).join(",");
    if (key === c.key) return;
    c.key = key;
    c.rooms.innerHTML = "";
    if (!v.rooms.length) c.rooms.appendChild(Home.el("p", "vac-wait", "Rooms show up once Home Assistant has read this robot's map (it can't while the robot is busy)."));
    v.rooms.forEach(function (r) {
      var b = button(r.name, "vac-room" + (c.picked[r.id] ? " current" : ""), function () {
        if (c.picked[r.id]) delete c.picked[r.id]; else c.picked[r.id] = true;
        c.key = "";
        paintRooms(v, c);
      });
      c.rooms.appendChild(b);
    });
    var n = Object.keys(c.picked).length;
    c.cleanBtn.disabled = n === 0;
    c.cleanBtn.textContent = n === 0 ? "Pick rooms to clean" : "Clean " + n + (n === 1 ? " room" : " rooms");
  }

  function paintExtra(v, c) {
    // Suction, the settings, routines and do-not-disturb: rebuilt only when something changes.
    var key = JSON.stringify([v.fanSpeed, v.fanSpeeds, v.settings, v.routines, v.doNotDisturb]);
    if (key === c.extraKey) return;
    c.extraKey = key;
    c.extra.innerHTML = "";
    function options(title, list, current, body) {
      if (!list.length) return;
      c.extra.appendChild(label(title));
      var r = row("vac-opts");
      list.forEach(function (o) {
        r.appendChild(button(nice(o), "ac-opt" + (o === current ? " current" : ""), function () { send(v.id, body(o)); }));
      });
      c.extra.appendChild(r);
    }
    options("Suction", v.fanSpeeds.filter(function (s) { return s !== "off"; }), v.fanSpeed, function (o) { return { fan: o }; });
    v.settings.forEach(function (s) {
      options(s.label, s.options, s.value, function (o) { return { setting: s.key, value: o }; });
    });
    if (v.routines.length) {
      c.extra.appendChild(label("Routines"));
      var r = row("vac-opts");
      v.routines.forEach(function (rt) {
        r.appendChild(button(rt.name, "", function () { send(v.id, { routine: rt.id }); }));
      });
      c.extra.appendChild(r);
    }
    if (v.doNotDisturb !== null) {
      c.extra.appendChild(label("Do not disturb"));
      var d = row();
      d.appendChild(button("On", "ac-opt" + (v.doNotDisturb ? " current" : ""), function () { send(v.id, { dnd: true }); }));
      d.appendChild(button("Off", "ac-opt" + (v.doNotDisturb ? "" : " current"), function () { send(v.id, { dnd: false }); }));
      c.extra.appendChild(d);
    }
    var due = v.consumables.filter(function (x) { return x.left.charAt(0) === "-"; });
    if (due.length) c.extra.appendChild(Home.el("p", "pr-note", "Overdue for replacing: " + due.map(function (x) { return x.name; }).join(", ") + "."));
  }

  function paint(list) {
    if (listEl.querySelector(".vac-wait") && !Object.keys(cards).length) listEl.innerHTML = "";
    list.forEach(function (v) {
      var c = cards[v.id] || build(v);
      var bits = [STATE[v.state] || nice(v.state)];
      if (v.status && nice(v.status) !== bits[0]) bits.push(nice(v.status));
      if (v.battery !== null) bits.push(v.battery + "%");
      c.status.textContent = bits.join(" · ");
      c.status.className = "tv-status" + (v.state === "cleaning" ? " on" : v.state === "error" ? " bad" : "");
      var line = [];
      if (v.floor || v.room) line.push((v.floor || "") + (v.floor && v.room ? ", " : "") + (v.room ? "in the " + v.room : ""));
      if (v.progress !== null && v.state === "cleaning") line.push(v.progress + "% done");
      if (v.area && v.state === "cleaning") line.push(v.area);
      if (v.error) line.push("Problem: " + v.error);
      if (v.dockError) line.push("Dock: " + v.dockError);
      if (v.waterShortage) line.push("Water tank is empty");
      c.line.textContent = line.join(" · ") || " ";
      c.line.className = "vac-line" + (v.error || v.dockError || v.waterShortage ? " bad" : "");
      // The dock's tanks: Roborock only says OK or not, never how full.
      var w = v.water || {}, tanks = [], tankBad = false;
      if (w.cleanTank) { tanks.push(w.cleanTank === "empty" ? "Clean water: EMPTY, refill it" : "Clean water: OK"); tankBad = tankBad || w.cleanTank === "empty"; }
      if (w.dirtyTank) { tanks.push(w.dirtyTank === "full" ? "Dirty water: FULL, empty it" : "Dirty water: OK"); tankBad = tankBad || w.dirtyTank === "full"; }
      if (w.fluid) { tanks.push(w.fluid === "low" ? "Cleaning fluid: low" : "Cleaning fluid: OK"); tankBad = tankBad || w.fluid === "low"; }
      if (w.mopAttached === false) tanks.push("Mop off");
      if (w.refill) {
        var r = w.refill, n = r.cleansSince;
        if (r.measuring) tanks.push(n + (n === 1 ? " clean" : " cleans") + " since refill");
        tanks.push(r.perTank !== null ? "about " + r.perTank + " cleans per tank (" + r.tanks.length + (r.tanks.length === 1 ? " tank" : " tanks") + " measured)" : "cleans per tank: measuring");
      }
      c.tanks.hidden = !tanks.length;
      c.tanks.textContent = tanks.join(" · ") || " ";
      c.tanks.className = "vac-line vac-tanks" + (tankBad ? " bad" : "");
      // A new floor means a new map picture: fetch it now, not in 15 s.
      if (c.floor !== v.floor) { c.floor = v.floor; c.mapAt = 0; }
      c.dockRow.hidden = !v.settings.some(function (s) { return s.key === "dock_empty_mode"; });
      if (v.hasMap && (!c.mapAt || Date.now() - c.mapAt > 15000)) {
        c.mapAt = Date.now();
        c.map.hidden = false;
        c.map.src = "/dashboard/api/vacuum/" + v.id + "/map?t=" + c.mapAt;
      }
      paintRooms(v, c);
      paintExtra(v, c);
    });
    // Keep the map and joystick on the same robot, without repainting stale polled data on a switch.
    var dk = list.map(function (v) { return v.id; }).join("|");
    if (driveRobots.getAttribute("data-k") !== dk) {
      driveRobots.setAttribute("data-k", dk);
      driveRobots.innerHTML = "";
      list.forEach(function (v) {
        var b = button(v.name, "ac-opt", function () { selectRobot(v.id); });
        b.setAttribute("data-robot", v.id);
        driveRobots.appendChild(b);
      });
      selectRobot(list.some(function (v) { return v.id === driveId; }) ? driveId : list.length ? list[0].id : null);
    }
  }

  function selectRobot(id) {
    if (driveId !== id) {
      release();
      if (driving) send(driveId, { drive: "end" }, false);
      driving = false;
      driveId = id;
      paintDrive();
    }
    Object.keys(cards).forEach(function (key) { cards[key].el.hidden = key !== id; });
    var name = document.getElementById("drive-name");
    name.textContent = "";
    Array.prototype.forEach.call(driveRobots.children, function (b) {
      var selected = b.getAttribute("data-robot") === id;
      b.classList.toggle("current", selected);
      b.setAttribute("aria-pressed", String(selected));
      if (selected) name.textContent = b.textContent;
    });
  }

  function paintDrive() {
    driveStatus.textContent = driving ? "Driving" : "Off";
    driveStatus.className = "tv-status" + (driving ? " on" : "");
  }

  function load() {
    Home.api("GET", "/api/vacuums").then(function (r) {
      if (r.status === 403) { Home.setMsg("This screen isn't allowed in. Log in with an allowed email.", true); return; }
      if (!r.json.vacuums) { Home.setMsg(r.json.error || "Can't read the vacuums.", true); return; }
      paint(r.json.vacuums);
    }).catch(function () { Home.setMsg("Can't reach Jarvis.", true); });
  }

  // ---- the joystick: hold an arrow, a short move is sent every half second while it is held.
  var timer = null;
  function move(dir) {
    if (!driveId) return;
    driving = true;
    paintDrive();
    send(driveId, { drive: dir, ms: 700 }, false);
  }
  function release() {
    if (timer) { clearInterval(timer); timer = null; }
  }
  Array.prototype.forEach.call(document.querySelectorAll("[data-drive]"), function (b) {
    var dir = b.getAttribute("data-drive");
    if (dir === "end") {
      b.addEventListener("click", function () {
        release();
        if (!driveId) return;
        send(driveId, { drive: "end" });
        driving = false;
        paintDrive();
      });
      return;
    }
    function down(e) {
      if (e) e.preventDefault();
      release();
      move(dir);
      timer = setInterval(function () { move(dir); }, 500);
    }
    b.addEventListener("touchstart", down);
    b.addEventListener("mousedown", down);
    b.addEventListener("touchend", release);
    b.addEventListener("touchcancel", release);
    b.addEventListener("mouseup", release);
    b.addEventListener("mouseleave", release);
  });

  Home.every(5000, load);
})();
