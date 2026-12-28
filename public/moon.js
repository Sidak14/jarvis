/* Local lunar ephemeris shared by the dashboard and its sky preview. */
(function () {
  "use strict";
  var rad = Math.PI / 180, sin = Math.sin, cos = Math.cos;
  var names = ["New moon", "Waxing crescent", "First quarter", "Waxing gibbous", "Full moon", "Waning gibbous", "Last quarter", "Waning crescent"];

  function position(date, place) {
    // Leading periodic terms from Meeus, Astronomical Algorithms, ch. 47.
    // D = mean elongation, M and m = solar and lunar anomalies, F = argument of latitude.
    var d = (date.getTime() - Date.UTC(2000, 0, 1, 12)) / 86400000;
    var D = rad * (297.8502 + 12.19074912*d);
    var M = rad * (357.5291 + 0.98560028*d);
    var m = rad * (134.9634 + 13.06499295*d);
    var F = rad * (93.2721 + 13.22935024*d);
    var lon = rad * (218.3164 + 13.17639648*d + 6.289*sin(m) + 1.274*sin(2*D-m) +
      0.658*sin(2*D) + 0.214*sin(2*m) - 0.185*sin(M) - 0.114*sin(2*F) +
      0.059*sin(2*D-2*m) + 0.057*sin(2*D-M-m) + 0.053*sin(2*D+m) + 0.046*sin(2*D-M));
    var lat = rad * (5.128*sin(F) + 0.280*sin(m+F) + 0.277*sin(m-F) +
      0.173*sin(2*D-F) + 0.055*sin(2*D-m+F) + 0.046*sin(2*D-m-F) + 0.033*sin(2*D+F));
    var distance = 385001 - 20905*cos(m) - 3699*cos(2*D-m) - 2956*cos(2*D) - 570*cos(2*m);
    var tilt = 23.44*rad;
    var ra = Math.atan2(sin(lon)*cos(tilt) - Math.tan(lat)*sin(tilt), cos(lon));
    var dec = Math.asin(sin(lat)*cos(tilt) + cos(lat)*sin(tilt)*sin(lon));
    var hour = rad*(280.4606 + 360.98564737*d + place.lon) - ra;
    var phi = place.lat*rad;
    var altitude = sin(phi)*sin(dec) + cos(phi)*cos(dec)*cos(hour);
    // Upper limb at the horizon, accounting for parallax, angular radius and refraction.
    // https://aa.usno.navy.mil/faq/RST_defs
    var horizon = Math.asin(6378/distance) - Math.asin(1737/distance) - 0.5666*rad;
    var up = altitude >= sin(horizon);
    var sun = rad*(280.4665 + 0.98564736*d + 1.915*sin(M) + 0.020*sin(2*M));
    var phase = (lon - sun) % (2*Math.PI);
    if (phase < 0) phase += 2*Math.PI;
    var index = Math.round(phase / (45*rad)) % 8;
    // Preserve thin crescents on either side of conjunction.
    var lit = Math.round(50*(1-cos(phase)));
    if (index === 0 && lit > 0) index = phase < Math.PI ? 1 : 7;
    return {
      altitude: altitude, eastWest: sin(hour), phase: phase, up: up,
      visible: up && index !== 0,
      label: names[index] + " · " + lit + "% lit · " + (up ? "Above" : "Below") + " horizon"
    };
  }

  function events(date, place) {
    // Use successive local midnights so clock changes produce 23- or 25-hour days.
    var start = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    var end = new Date(start);
    end.setDate(end.getDate() + 1);
    var result = { rise: null, set: null };
    var left = start.getTime(), up = position(start, place).up;
    while (left < end.getTime()) {
      var right = Math.min(left + 1800000, end.getTime());
      var next = position(new Date(right), place).up;
      if (up !== next) {
        var lo = left, hi = right;
        while (hi - lo > 1000) {
          var mid = Math.floor((lo + hi) / 2);
          if (position(new Date(mid), place).up === up) lo = mid;
          else hi = mid;
        }
        var key = next ? "rise" : "set";
        if (!result[key] && hi < end.getTime()) result[key] = new Date(hi);
      }
      left = right;
      up = next;
    }
    return result;
  }

  var api = { position: position, events: events };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else window.MoonSky = api;
})();
