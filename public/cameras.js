/* The Cameras page: all six cameras as pictures that refresh, and a tap makes one big. Needs home-common.js.
   Pictures (not video) keep it light for the tunnel and for an old browser: each one reloads a moment after the last arrived. */
(function () {
  "use strict";

  var camsEl = document.getElementById("cams");
  var bigEl = document.getElementById("cam-big");
  var titleEl = document.getElementById("cam-title");
  var fit = document.getElementById("cam-fit");
  var count = document.getElementById("cam-count");
  fit.onclick = function () {
    var fitted = camsEl.classList.toggle("fit");
    fit.setAttribute("aria-pressed", String(fitted));
    fit.textContent = fitted ? "Fill views" : "⛶  Fit views";
  };
  var GRID_MS = 3000; // pause between pictures in the grid
  var BIG_MS = 1200; // ...and when one is big
  var RELOAD_MS = 60 * 60 * 1000; // a page left open all day starts afresh every hour, which frees whatever the browser kept
  var open = null; // the camera shown big, or null
  var cams = [];

  /** Keeps `img` showing the latest picture of camera `id`: load, wait, load the next one into the same <img>. No off-screen copy:
      Firefox held on to those, and after some hours the page had eaten all the memory. Browsers show the old picture until the new one is in. */
  function keepFresh(img, id, size, wait, paused) {
    var stopped = false;
    function next() {
      if (stopped) return;
      if (document.hidden || (paused && paused())) { setTimeout(next, 500); return; }
      img.src = "/dashboard/api/camera/" + id + "?size=" + size + "&t=" + Date.now();
    }
    img.onload = function () { if (stopped) return; img.className = img.className.replace(/ (live|dead)/g, "") + " live"; setTimeout(next, wait()); };
    img.onerror = function () { if (stopped) return; img.className = img.className.replace(/ (live|dead)/g, "") + " dead"; setTimeout(next, 5000); };
    next();
    return function () { stopped = true; img.onload = img.onerror = null; img.removeAttribute("src"); };
  }

  function showGrid(list) {
    count.textContent = list.length + " views";
    camsEl.innerHTML = "";
    list.forEach(function (cam) {
      var tile = Home.el("button", "cam");
      tile.type = "button";
      var img = Home.el("img", "cam-img");
      img.alt = "";
      tile.setAttribute("aria-label", "Enlarge " + cam.name);
      tile.appendChild(img);
      tile.appendChild(Home.el("span", "cam-name", cam.name));
      tile.addEventListener("click", function () { showBig(cam); });
      camsEl.appendChild(tile);
      keepFresh(img, cam.id, "small", function () { return GRID_MS; }, function () { return open !== null; }); // a big camera pauses the grid
    });
  }

  var stopBig = null;
  function showBig(cam) {
    open = cam;
    fit.hidden = count.hidden = camsEl.hidden = true;
    bigEl.hidden = false;
    titleEl.textContent = cam.name;
    bigEl.innerHTML = "";
    var img = Home.el("img", "cam-img big");
    img.alt = cam.name;
    var close = Home.el("button", "rk cam-close", "Back to all cameras");
    close.type = "button";
    close.addEventListener("click", closeBig);
    bigEl.appendChild(img);
    bigEl.appendChild(close);
    stopBig = keepFresh(img, cam.id, "big", function () { return BIG_MS; });
  }
  function closeBig() {
    if (stopBig) stopBig();
    open = null;
    bigEl.hidden = true;
    fit.hidden = count.hidden = camsEl.hidden = false;
    titleEl.textContent = "Cameras";
  }

  // Only when nobody is looking at one camera, and only if Jarvis answers (a reload while it restarts would leave an error page).
  function reloadLater(ms) {
    setTimeout(function () {
      if (open !== null) { reloadLater(60000); return; }
      Home.api("GET", "/api/cameras").then(function (r) { if (r.status === 200) location.reload(); else reloadLater(60000); }, function () { reloadLater(60000); });
    }, ms);
  }
  reloadLater(RELOAD_MS);

  Home.api("GET", "/api/cameras").then(function (r) {
    if (r.status === 403) { Home.setMsg("This screen isn't allowed in. Log in with an allowed email.", true); return; }
    cams = r.json.cameras || [];
    showGrid(cams);
  }).catch(function () { Home.setMsg("Can't reach Jarvis.", true); });
})();
