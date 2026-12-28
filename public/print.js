/* The Print page: upload a PDF or picture to print, or scan to Telegram. Needs home-common.js. Old browsers: plain ES5. */
(function () {
  "use strict";
  var fileInput = document.getElementById("pr-file");
  var nameEl = document.getElementById("pr-name");
  var chooseLabel = nameEl.textContent;
  var countEl = document.getElementById("pr-count");
  var printBtn = document.getElementById("pr-print");
  var scanBtn = document.getElementById("pr-scan");
  var copies = 1;
  var choice = { color: "auto", sides: "double", scancolor: "color", scanduplex: "single" };
  var busy = false;

  function each(sel, fn) { Array.prototype.forEach.call(document.querySelectorAll(sel), fn); }
  function refresh() {
    countEl.textContent = String(copies);
    printBtn.disabled = busy || !fileInput.files || !fileInput.files.length;
    scanBtn.disabled = busy;
    each("[data-group]", function (b) {
      var on = choice[b.getAttribute("data-group")] === b.getAttribute("data-value");
      b.setAttribute("aria-pressed", String(on));
      b.className = b.className.replace(/ current/g, "") + (on ? " current" : "");
    });
  }
  each("[data-group]", function (b) {
    b.addEventListener("click", function () { choice[b.getAttribute("data-group")] = b.getAttribute("data-value"); refresh(); });
  });
  document.getElementById("pr-choose").addEventListener("click", function () { fileInput.click(); });
  fileInput.addEventListener("change", function () {
    var f = fileInput.files && fileInput.files[0];
    nameEl.textContent = f ? f.name + " (" + Math.max(1, Math.round(f.size / 1024)) + " KB)" : chooseLabel;
    refresh();
  });
  document.getElementById("pr-less").addEventListener("click", function () { copies = Math.max(1, copies - 1); refresh(); });
  document.getElementById("pr-more").addEventListener("click", function () { copies = Math.min(20, copies + 1); refresh(); });

  function post(path, body, isForm) {
    return fetch("/dashboard" + path, {
      method: "POST", credentials: "same-origin",
      headers: isForm ? { "X-Fridge": "1" } : { "Content-Type": "application/json", "X-Fridge": "1" },
      body: body,
    }).then(function (res) { return res.json().catch(function () { return {}; }).then(function (json) { return { status: res.status, json: json }; }); });
  }
  function done(r) {
    busy = false; refresh();
    Home.setMsg(r.json.ok ? r.json.message : (r.json.error || "That didn't work."), !r.json.ok);
  }
  function failed() { busy = false; refresh(); Home.setMsg("Can't reach Jarvis.", true); }

  printBtn.addEventListener("click", function () {
    var f = fileInput.files && fileInput.files[0];
    if (!f || busy) return;
    var color = { auto: "Auto colour", mono: "Black & white", color: "Colour" }[choice.color];
    var sides = choice.sides === "double" ? "Double-sided" : "Single-sided";
    if (!window.confirm("Print " + copies + (copies === 1 ? " copy" : " copies") + "?\n" + color + " · " + sides + "\n" + f.name)) return;
    var form = new FormData();
    form.append("file", f, f.name);
    form.append("copies", String(copies));
    form.append("color", choice.color);
    form.append("sides", choice.sides);
    busy = true; refresh(); Home.setMsg("Adding to the queue…");
    post("/api/print", form, true).then(function (r) {
      // Queued: the file is cleared, so another can be chosen while this one prints. The queue below shows how it is going.
      if (r.json.ok) { fileInput.value = ""; nameEl.textContent = chooseLabel; copies = 1; }
      done(r); loadQueue();
    }, failed);
  });
  scanBtn.addEventListener("click", function () {
    if (busy) return;
    busy = true; refresh(); Home.setMsg("Scanning… this takes up to a minute.");
    post("/api/scan", JSON.stringify({ color: choice.scancolor === "color", duplex: choice.scanduplex === "double", email: document.getElementById("pr-email").value }), false).then(done, failed);
  });

  // The queue: what is printing, what is waiting, and the last few that finished. Asked every few seconds while the page is open.
  var queueEl = document.getElementById("pr-queue");
  var jobsEl = document.getElementById("pr-jobs");
  function describe(j) {
    var n = j.copies === 1 ? "1 copy" : j.copies + " copies";
    if (j.state === "waiting") return "Waiting (" + n + ")";
    if (j.state === "preparing") return "Getting ready (" + n + ")";
    if (j.state === "printing") return "Printing copy " + Math.max(1, j.copy) + " of " + j.copies;
    if (j.state === "done") return "Done: " + n;
    return "Didn't print: " + (j.error || "something went wrong");
  }
  function drawQueue(jobs) {
    jobsEl.innerHTML = "";
    queueEl.hidden = !jobs.length;
    jobs.forEach(function (j) {
      var li = document.createElement("li");
      li.className = "pr-job pr-" + j.state;
      var name = document.createElement("span"); name.className = "pr-job-name"; name.textContent = j.name;
      var what = document.createElement("span"); what.className = "pr-job-state"; what.textContent = describe(j);
      li.appendChild(name); li.appendChild(what);
      jobsEl.appendChild(li);
    });
  }
  function loadQueue() {
    return Home.api("GET", "/api/print").then(function (r) {
      if (r.json && r.json.on === false) Home.setMsg("Printing isn't set up (PRINTER_HOST in .env).", true);
      else if (r.json && r.json.jobs) drawQueue(r.json.jobs);
    });
  }
  loadQueue();
  setInterval(loadQueue, 2500);
  refresh();
})();
