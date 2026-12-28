/* The Lights page: every light, including the ones that aren't on the home screen. Needs home-common.js. */
(function () {
  "use strict";

  var grid = Home.lightGrid(document.getElementById("lights"), load);

  var inside = ["chandelier", "chandelier-down", "khanda", "butlers-pantry", "garage"];
  var area = "All";
  var filters = document.querySelectorAll("[data-area]");
  function filter() {
    Array.prototype.forEach.call(filters, function (btn) {
      btn.setAttribute("aria-pressed", String(btn.getAttribute("data-area") === area));
    });
    Array.prototype.forEach.call(document.querySelectorAll(".light"), function (btn) {
      var indoor = inside.indexOf(btn.getAttribute("data-id")) !== -1;
      btn.hidden = area !== "All" && indoor !== (area === "Inside");
    });
  }
  Array.prototype.forEach.call(filters, function (btn) {
    btn.onclick = function () { area = btn.getAttribute("data-area"); filter(); };
  });
  document.getElementById("all-off").onclick = grid.allOff;

  function load() {
    Home.api("GET", "/api/lights").then(function (r) {
      if (r.status === 403) { Home.setMsg("This screen isn't allowed in. Log in with an allowed email.", true); return; }
      if (!r.json.lights) { Home.setMsg(r.json.error || "Can't read the lights.", true); return; }
      Home.setMsg("");
      grid.paint(r.json.lights);
      filter();
    }).catch(function () { Home.setMsg("Can't reach Jarvis.", true); });
  }
  Home.every(4000, load);
})();
