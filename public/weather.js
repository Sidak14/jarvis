/* Same-origin home forecast. The sky runs independently if the forecast is unavailable. */
(function () {
  "use strict";
  var strip = document.getElementById("forecast");
  var summary = document.getElementById("conditions");
  var nextLoad = 0, loading = false, day;
  var weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

  function condition(code) {
    if (code === null) return "Unavailable";
    if (code <= 1) return code ? "Mostly clear" : "Clear";
    if (code === 2) return "Partly cloudy";
    if (code === 3) return "Overcast";
    if (code <= 48) return "Fog";
    if (code <= 57) return "Drizzle";
    if (code <= 67) return "Rain";
    if (code <= 77 || code === 85 || code === 86) return "Snow";
    if (code <= 82) return "Showers";
    return code >= 96 ? "Thunderstorm with hail" : "Thunderstorm";
  }

  var sun = '<g stroke="#ffe394"><circle cx="12" cy="12" r="5" fill="#ffe394"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/></g>';
  var cloud = '<path fill="#e1efff" stroke="none" d="M6 16a4.5 4.5 0 0 1 0-9 6 6 0 0 1 11.8 1A4 4 0 1 1 18 16Z"/>';
  var drop = '<svg viewBox="0 0 16 20" aria-hidden="true"><path fill="currentColor" stroke="none" d="M8 1Q1 10 1 13a7 7 0 0 0 14 0Q15 10 8 1"/></svg>';
  function symbol(code) {
    var art = cloud;
    if (code === null) art = "";
    else if (code <= 1) art = sun;
    else if (code === 2) art = '<g transform="translate(8 -1) scale(.7)">' + sun + '</g><g transform="translate(0 4) scale(.9)">' + cloud + '</g>';
    else if (code >= 95) art += '<path fill="#ffdc62" stroke="#ffdc62" d="M13 12l-5 6h4l-1 5 6-7h-5z"/>';
    else if (condition(code) === "Snow") art += '<path d="M6 19v.5m6 1v.5m6-2v.5" stroke-width="3"/>';
    else if (code >= 51) art += '<path stroke="#82d4ff" d="M7 18l-1 3m6-3-1 4m6-4-1 3"/>';
    else if (code >= 45) art += '<path d="M4 19h16M7 22h10"/>';
    return '<svg viewBox="0 0 24 24" aria-hidden="true">' + art + '</svg>';
  }

  function degrees(value) { return value == null ? "—" : Math.round(value) + "°"; }
  function display(data) {
    if (strip) {
      strip.hidden = !data;
      document.getElementById("weather-credit").hidden = !data;
      if (!data) {
        summary.textContent = "Forecast unavailable";
      } else {
        var current = data.current;
        var label = condition(current.code);
        if (current.code <= 1 && current.uv > 0) label = current.code ? "Mostly sunny" : "Sunny";
        summary.textContent = document.getElementById("sky").getAttribute("data-place") + " · " + degrees(current.temp) + "C · " + label + (data.stale ? " · Last update " + data.time.slice(11) : "");
        strip.innerHTML = "";
        data.days.forEach(function (day, i) {
          var title = i ? weekdays[new Date(day.date + "T12:00:00").getDay()] : "Today";
          var item = Home.el("div", "forecast-day");
          var header = Home.el("strong", "forecast-label", title);
          var icon = Home.el("span");
          icon.innerHTML = symbol(day.code);
          header.appendChild(icon);
          item.appendChild(header);
          var high = degrees(day.high), low = degrees(day.low);
          var temps = Home.el("div", "forecast-temp", high);
          temps.appendChild(Home.el("span", "", low));
          item.appendChild(temps);
          var chance = day.chance == null ? "—" : Math.round(day.chance) + "%";
          var rain = Home.el("div", "forecast-rain");
          rain.innerHTML = drop;
          rain.appendChild(document.createTextNode(chance));
          item.appendChild(rain);
          item.setAttribute("role", "img");
          item.setAttribute("aria-label", title + ", " + condition(day.code) + ", high " + high + ", low " + low + ", rain chance " + chance);
          strip.appendChild(item);
        });
      }
    }
    window.setSkyWeather(data);
  }

  function refresh() {
    var today = new Date().toDateString();
    if (loading || document.hidden || (today === day && Date.now() < nextLoad)) return;
    day = today;
    loading = true;
    Home.api("GET", "/api/weather").then(function (r) {
      loading = false;
      var data = r.status === 200 ? r.json : null;
      nextLoad = Date.now() + (data && !data.stale ? 15 : 1) * 60000;
      display(data);
    }, function () {
      loading = false;
      nextLoad = Date.now() + 60000;
      display(null);
    });
  }
  document.addEventListener("visibilitychange", refresh);
  Home.every(60000, refresh);
})();
