/* The home screen (/dashboard): who is where, the lights, the garage. Needs home-common.js. */
(function () {
  "use strict";

  var api = Home.api;
  var el = Home.el;
  var setMsg = Home.setMsg;
  var POLL_MS = 4000;
  var peopleEl = document.getElementById("people");
  var lightsEl = document.getElementById("lights");
  var slatsEl = document.getElementById("garage-slats");
  var statusEl = document.getElementById("garage-status");
  var noteEl = document.getElementById("garage-note");
  var btnEl = document.getElementById("garage-btn");

  function scrollLights(direction) {
    lightsEl.scrollLeft += direction * lightsEl.clientWidth;
  }
  document.getElementById("prev").onclick = function () { scrollLights(-1); };
  document.getElementById("next").onclick = function () { scrollLights(1); };

  // ---- who is where
  var HOUSE = "M4 11l8-7 8 7M6 10v10h12V10";
  var CAR = "M5 16.5l1.6-5.5h10.8l1.6 5.5M4 16.5h16V19h-3v-1.5H7V19H4zM8 13.5h.01M16 13.5h.01";
  var PIN = "M12 21s-6-5.5-6-10a6 6 0 1 1 12 0c0 4.5-6 10-6 10zM12 8.5a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5z";
  function paintPeople(people) {
    peopleEl.innerHTML = "";
    people.forEach(function (p) {
      var home = p.where === "Home";
      var driving = p.where === "Driving";
      var tile = el("div", "person" + (home ? " home" : driving ? " driving" : ""));
      tile.appendChild(el("div", "avatar", p.name.charAt(0)));
      var text = el("div", "person-text");
      text.appendChild(el("div", "person-name", p.name));
      var where = el("div", "person-where");
      where.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + (home ? HOUSE : driving ? CAR : PIN) + '"/></svg>';
      where.appendChild(el("span", "", p.where || "Not known yet"));
      text.appendChild(where);
      tile.appendChild(text);
      peopleEl.appendChild(tile);
    });
  }

  // ---- lights
  var grid = Home.lightGrid(lightsEl, refresh);

  // ---- garage
  var garage = "unavailable";
  var sure = false; // the first tap only asks "are you sure?"
  var sureTimer = null;
  var STATUS = { open: "Open", closed: "Closed", opening: "Opening\u2026", closing: "Closing\u2026" };
  var NOTE = { open: "Left open", closed: "Secure", opening: "Please wait", closing: "Please wait" };
  var last = null; // the latest reading from the server, so a tap can repaint without asking again
  function paintGarage(info) {
    last = info;
    drawGarage();
  }
  function drawGarage() {
    var info = last;
    var sensor = (info && info.state) || "unavailable"; // the tilt sensor's reading
    var opener = !!(info && info.opener); // is the opener on Wi-Fi?
    // If either can't be read the door can't be trusted or pressed: say so and switch the button off.
    var unreadable = sensor === "unavailable" || !opener;
    garage = unreadable ? "unavailable" : sensor;
    statusEl.textContent = unreadable ? "Unreadable" : STATUS[garage];
    statusEl.className = "garage-status" + (unreadable ? " bad" : garage === "closed" ? " closed" : "");
    noteEl.textContent = unreadable ? (sensor === "unavailable" ? "The door sensor isn't answering" : "The opener isn't answering (no Wi-Fi)") : NOTE[garage];
    slatsEl.style.height = garage === "open" || garage === "opening" ? "14%" : "100%";
    var canPress = garage === "open" || garage === "closed";
    if (!canPress) sure = false;
    btnEl.disabled = !canPress;
    btnEl.className = "garage-btn" + (sure ? " sure" : "");
    btnEl.textContent = unreadable ? "Unreadable" : !canPress ? "Moving\u2026" : sure ? (garage === "closed" ? "Tap again to open" : "Tap again to close") : (garage === "closed" ? "Open door" : "Close door");
  }
  btnEl.addEventListener("click", function () {
    if (btnEl.disabled) return;
    if (!sure) {
      sure = true;
      drawGarage();
      sureTimer = setTimeout(function () { sure = false; drawGarage(); }, 4000);
      return;
    }
    clearTimeout(sureTimer);
    sure = false;
    var action = garage === "closed" ? "open" : "close";
    api("POST", "/api/garage", { action: action }).then(function (r) {
      setMsg(r.json.ok ? "" : (r.json.error || "That didn't work."), !r.json.ok);
      refresh();
    }).catch(function () { setMsg("Can't reach Jarvis.", true); });
  });

  // ---- keep it fresh
  function refresh() {
    api("GET", "/api/state").then(function (r) {
      if (r.status === 403) { setMsg("This screen isn't allowed in. Log in with an allowed email.", true); return; }
      if (r.json.people) paintPeople(r.json.people);
      if (r.json.lights) grid.paint(r.json.lights);
      paintGarage(r.json.garage);
      setMsg(r.json.error || "", !!r.json.error);
    }).catch(function () { setMsg("Can't reach Jarvis.", true); });
  }
  Home.every(POLL_MS, refresh);
})();
