// Jarvis dashboard: tiny vanilla JS. Everything works without it (filters are plain GET forms, tables are plain tables);
// this only adds sorting, expandable rows, instant filters, live "x min ago" text and an optional 60s auto-refresh.
(function () {
  "use strict";

  var theme = document.querySelector(".appearance");
  function setTheme(light) {
    document.documentElement.classList.toggle("light", light);
    theme.setAttribute("aria-pressed", String(light));
  }
  try { setTheme(localStorage.getItem("jarvis-theme") === "light"); } catch (e) {}
  theme.addEventListener("click", function () {
    var light = !document.documentElement.classList.contains("light");
    setTheme(light);
    try { localStorage.setItem("jarvis-theme", light ? "light" : "dark"); } catch (e) {}
  });

  var menu = document.querySelector(".more-nav");
  var wide = window.matchMedia("(min-width:880px)");
  function fitMenu() { menu.open = wide.matches; }
  fitMenu();
  wide.addListener(fitMenu);
  document.addEventListener("click", function (e) {
    if (!wide.matches && !menu.contains(e.target)) menu.open = false;
  });
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && !wide.matches && menu.open) {
      menu.open = false;
      menu.querySelector("summary").focus();
    }
  });

  document.querySelectorAll("form[data-select-submit] select").forEach(function (select) {
    select.addEventListener("change", function () { select.form.submit(); });
  });

  var filter = document.getElementById("activity-filter");
  if (filter) {
    filter.hidden = false;
    filter.addEventListener("change", function () {
      document.querySelectorAll(".event").forEach(function (row) {
        row.classList.toggle("filtered", filter.value !== "all");
        row.hidden = filter.value !== "all" && row.dataset.kind !== filter.value;
      });
    });
  }

  var chart = document.querySelector(".chart");
  if (chart) {
    var picker = document.querySelector("[data-switch=series]");
    picker.hidden = false;
    var info = chart.querySelector("output");
    var series = chart.querySelector(".series");
    var index = series.children.length - 2;
    function selectPoint(i, show) {
      var points = series.querySelectorAll("[data-point]");
      index = Math.max(0, Math.min(i, points.length - 1));
      var point = points[index];
      points.forEach(function (p) { p.classList.toggle("selected", show && p === point); });
      chart.setAttribute("aria-valuenow", String(index + 1));
      chart.setAttribute("aria-valuetext", point.dataset.point);
      info.textContent = point.dataset.point;
      info.hidden = !show;
      var middle = Math.max(info.offsetWidth/2, Math.min(chart.clientWidth - info.offsetWidth/2, point.offsetLeft));
      info.style.left = middle + "px";
      info.style.top = point.offsetTop < 32 ? "70%" : "0";
    }
    picker.querySelectorAll("button").forEach(function (btn) {
      btn.addEventListener("click", function () {
        picker.querySelector("[aria-pressed=true]").setAttribute("aria-pressed", "false");
        btn.setAttribute("aria-pressed", "true");
        series.hidden = true;
        series = chart.querySelector("[data-series=" + btn.dataset.show + "]");
        series.classList.add("chosen");
        series.hidden = false;
        chart.setAttribute("aria-label", btn.textContent + " spending by day");
        selectPoint(index, false);
      });
    });
    function inspect(e) {
      var rect = chart.getBoundingClientRect();
      selectPoint(Math.round((e.clientX - rect.left) / rect.width * (series.children.length - 2)), true);
    }
    chart.addEventListener("pointerdown", inspect);
    chart.addEventListener("pointermove", inspect);
    chart.addEventListener("pointerleave", function (e) { if (e.pointerType === "mouse") selectPoint(index, false); });
    chart.addEventListener("blur", function () { selectPoint(index, false); });
    chart.addEventListener("keydown", function (e) {
      var keys = { ArrowLeft:index-1, ArrowDown:index-1, ArrowRight:index+1, ArrowUp:index+1, Home:0, End:Infinity };
      if (!Object.prototype.hasOwnProperty.call(keys, e.key)) return;
      e.preventDefault();
      selectPoint(keys[e.key], true);
    });
  }

  // ---- Expandable rows
  document.addEventListener("click", function (e) {
    var btn = e.target.closest && e.target.closest("button.expand");
    if (!btn) return;
    var detail = document.getElementById(btn.getAttribute("aria-controls"));
    if (!detail) return;
    var open = btn.getAttribute("aria-expanded") === "true";
    btn.setAttribute("aria-expanded", open ? "false" : "true");
    btn.setAttribute("aria-label", open ? "Show details" : "Hide details");
    detail.hidden = open;
  });

  // ---- Sorting: click a column heading. A row and its detail row move together.
  document.addEventListener("click", function (e) {
    var btn = e.target.closest && e.target.closest("button.sort");
    if (!btn) return;
    var table = btn.closest("table");
    var th = btn.closest("th");
    var col = Number(btn.getAttribute("data-col"));
    var numeric = btn.getAttribute("data-sort") === "num";
    var dir = th.getAttribute("aria-sort") === "ascending" ? "descending" : "ascending";
    table.querySelectorAll("th").forEach(function (x) { x.removeAttribute("aria-sort"); });
    th.setAttribute("aria-sort", dir);
    var body = table.tBodies[0];
    var pairs = [];
    Array.prototype.forEach.call(body.rows, function (row) {
      if (row.classList.contains("detail")) return;
      var next = row.nextElementSibling;
      pairs.push({ row: row, detail: next && next.classList.contains("detail") ? next : null });
    });
    function key(p) {
      var cell = p.row.cells[col];
      var v = cell.getAttribute("data-sort");
      if (v === null) v = cell.textContent.trim();
      return numeric ? Number(v) : String(v).toLowerCase();
    }
    pairs.sort(function (a, b) {
      var x = key(a), y = key(b);
      var c = x < y ? -1 : x > y ? 1 : 0;
      return dir === "ascending" ? c : -c;
    });
    pairs.forEach(function (p) { body.appendChild(p.row); if (p.detail) body.appendChild(p.detail); });
  });

  // ---- Filters: submit the form when a choice changes (search waits for a pause in typing).
  document.querySelectorAll("form[data-autosubmit]").forEach(function (form) {
    var timer;
    form.addEventListener("change", function () { form.submit(); });
    form.addEventListener("input", function (e) {
      if (e.target.type !== "search") return;
      clearTimeout(timer);
      timer = setTimeout(function () { form.submit(); }, 500);
    });
    var go = form.querySelector("button[type=submit]");
    if (go) go.hidden = true; // not needed once the form submits itself (still there without JS)
  });

  // ---- "5 min ago" text stays fresh
  function rel(ms) {
    var s = Math.round(ms / 1000), a = Math.abs(s);
    if (a < 45) return s > 0 ? "in under a minute" : "just now";
    var t = a < 5400 ? Math.max(1, Math.round(a / 60)) + " min" : a < 129600 ? Math.round(a / 3600) + " h" : Math.round(a / 86400) + " days";
    return s > 0 ? "in " + t : t + " ago";
  }
  function tick() {
    document.querySelectorAll("time.rel").forEach(function (el) {
      var t = Date.parse(el.getAttribute("datetime"));
      if (!isNaN(t)) el.textContent = rel(t - Date.now());
    });
  }
  tick();
  setInterval(tick, 30000);

  // ---- Optional auto-refresh every 60 seconds (remembered in this browser)
  var box = document.getElementById("auto-refresh");
  if (box) {
    var KEY = "jarvis-auto-refresh";
    try { box.checked = localStorage.getItem(KEY) === "1"; } catch (e) { /* storage blocked: fine */ }
    var timer = null;
    function apply() {
      clearInterval(timer);
      if (box.checked) {
        timer = setInterval(function () {
          var typing = document.activeElement && /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement.tagName);
          if (!document.hidden && !typing) location.reload();
        }, 60000);
      }
    }
    box.addEventListener("change", function () {
      try { localStorage.setItem(KEY, box.checked ? "1" : "0"); } catch (e) { /* ignore */ }
      apply();
    });
    apply();
  }
})();
