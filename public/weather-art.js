/* Forecast artwork sits between the sun/moon and the mountain silhouettes.
   One static composition per forecast, including lightning (no flashing). */
(function () {
  "use strict";

  function draw(ctx, w, h, weather, sky, sunX, sunY, radius) {
    if (!weather || !w || !h) return;
    var code = weather.code;
    var fog = code === 45 || code === 48;
    var snow = (code >= 71 && code <= 77) || code === 85 || code === 86;
    var storm = code >= 95;
    var rain = code >= 51 && !snow;
    var cover = weather.cloud == null ? [0, 0.25, 0.6, 1][code] || 0 : weather.cloud / 100;
    if (code === 3 || storm || fog) cover = 1;
    else if (rain || snow) cover = Math.max(0.8, cover);
    var light = 1 - sky.night;
    var elevation = sky.progress > 0 && sky.progress < 1 ? Math.sin(Math.PI * sky.progress) : 0;
    var seed = 1783;
    function random() {
      seed = seed * 16807 % 2147483647;
      return seed / 2147483647;
    }
    function wash(fill, opacity) {
      ctx.globalAlpha = opacity;
      ctx.fillStyle = fill;
      ctx.fillRect(0, 0, w, h * 0.65);
    }
    ctx.save();

    // Let the UV index drive the summer glare. Fall back to sun height
    // when the forecast lacks UV, never brightening a night scene.
    if (elevation && cover < 0.8) {
      var uv = weather.uv == null ? elevation * 5 : weather.uv;
      var strength = light * Math.min(1, elevation * 2) * (1 - cover) * (0.24 + 0.76 * Math.min(1, uv / 10));
      var blue = ctx.createLinearGradient(0, 0, 0, h * 0.5);
      blue.addColorStop(0, "#1481cd");
      blue.addColorStop(1, "#9ee5ff");
      wash(blue, strength * 0.72);
      var glare = ctx.createRadialGradient(sunX, sunY, radius, sunX, sunY, radius * 7);
      glare.addColorStop(0, "#fffde5");
      glare.addColorStop(0.13, "rgba(255,246,188,.65)");
      glare.addColorStop(1, "rgba(255,252,218,0)");
      wash(glare, strength);
    }

    // Rounded, sunlit tops taper into a flat, shaded underside.
    function cloud(x, y, width, height, opacity) {
      var gradient = ctx.createLinearGradient(0, y - height, 0, y);
      gradient.addColorStop(0, storm ? "#697698" : sky.palette[2]);
      gradient.addColorStop(0.22, rain ? "#667793" : sky.palette[1]);
      gradient.addColorStop(1, storm ? "#1c2543" : sky.palette[4]);
      ctx.globalAlpha = opacity * (0.22 + light * 0.78);
      ctx.fillStyle = gradient;
      ctx.beginPath();
      // Overlap a few rounded lobes in one path, so there are no seams
      // where translucent shapes meet. Cap their height on portrait displays.
      var crest = 0.34 + random() * 0.32;
      var lobes = 5 + Math.floor(random()*3);
      height = Math.min(height, width * 0.29);
      for (var j = 0; j < lobes; j++) {
        var u = (j + 0.5) / lobes;
        var size = (1 - Math.abs(u - crest) * 1.25) * (0.82 + random() * 0.26);
        var cx = x + u * width, cy = y - height * size * 0.32;
        var rx = width * (0.10 + size * 0.08), ry = height * size * 0.62;
        ctx.moveTo(cx + rx, cy);
        ctx.bezierCurveTo(cx + rx, cy + ry, cx - rx, cy + ry, cx - rx, cy);
        ctx.bezierCurveTo(cx - rx, cy - ry * 1.4, cx + rx, cy - ry * 1.4, cx + rx, cy);
      }
      ctx.fill();
    }
    if (cover > 0 && !fog) {
      var ceiling = ctx.createLinearGradient(0, 0, 0, h * 0.56);
      ceiling.addColorStop(0, storm ? "#121a35" : "#233857");
      ceiling.addColorStop(1, storm ? "#536286" : sky.palette[1]);
      wash(ceiling, cover * cover * 0.98);
      var count = Math.ceil(cover * 13);
      for (var i = 0; i < count; i++) {
        var width = w * (0.15 + random() * 0.19 + cover * 0.13);
        var base = h * (0.43 - (i % 3) * 0.13 - random() * 0.08);
        cloud(w * ((i * 0.618 + 0.31) % 1) - width / 2, base, width, h * (0.09 + cover * 0.16), 0.35 + random() * 0.38);
      }
    }
    if (fog) {
      var mist = ctx.createLinearGradient(0, 0, 0, h * 0.42);
      mist.addColorStop(0, sky.palette[4]);
      mist.addColorStop(1, sky.palette[1]);
      wash(mist, 0.94);
      for (var band = 0; band < 5; band++) {
        cloud(w * (random() - 0.6), h * (0.13 + band * 0.07), w, h * 0.05, 0.37);
      }
    }

    if (storm) {
      var flash = ctx.createRadialGradient(w * 0.55, h * 0.2, 0, w * 0.55, h * 0.2, h * 0.35);
      flash.addColorStop(0, "rgba(189,198,255,.6)");
      flash.addColorStop(1, "rgba(160,172,255,0)");
      wash(flash, 1);
      ctx.beginPath();
      ctx.moveTo(w * 0.56, h * 0.09);
      ctx.lineTo(w * 0.52, h * 0.25);
      ctx.lineTo(w * 0.55, h * 0.23);
      ctx.lineTo(w * 0.51, h * 0.38);
      ctx.lineTo(w * 0.53, h * 0.36);
      ctx.lineTo(w * 0.48, h * 0.58);
      ctx.moveTo(w * 0.54, h * 0.17);
      ctx.lineTo(w * 0.58, h * 0.25);
      ctx.lineTo(w * 0.57, h * 0.28);
      ctx.lineTo(w * 0.605, h * 0.38);
      ctx.lineJoin = "round";
      ctx.strokeStyle = "#b2bcff";
      ctx.globalAlpha = 0.4;
      ctx.lineWidth = radius * 0.35;
      ctx.stroke();
      ctx.strokeStyle = "#fff";
      ctx.globalAlpha = 1;
      ctx.lineWidth = Math.max(1, radius * 0.08);
      ctx.stroke();
    }
    if (rain || snow) {
      var intensity = storm ? 1 : Math.min(1, 0.25 + (weather.rain || 0) / 4);
      var drops = Math.min(460, w * (0.12 + 0.32 * intensity));
      ctx.lineCap = "round";
      ctx.strokeStyle = "#eff8ff";
      for (var layer = 0; layer < 2; layer++) {
        ctx.beginPath();
        ctx.lineWidth = (snow ? 2 : 0.7) + layer * 0.65;
        ctx.globalAlpha = (snow ? 0.44 : 0.21) + layer * 0.18;
        for (var k = layer; k < drops; k += 2) {
          var x = random() * w, y = (0.1 + random() * 0.46) * h;
          var hail = code >= 96 && k % 3 === 0;
          var length = h * (0.015 + 0.06 * intensity) * (0.45 + random());
          ctx.moveTo(x, y);
          if (snow || hail) ctx.lineTo(x, y + (hail ? 2 : 0.5));
          else ctx.lineTo(x - length * 0.36, y + length);
        }
        ctx.stroke();
      }
    }
    // Keep the clock legible when the sun crosses it in the morning.
    var shade = ctx.createLinearGradient(0, 0, w * 0.46, 0);
    shade.addColorStop(0, "rgba(9,24,51,.55)");
    shade.addColorStop(1, "rgba(9,24,51,0)");
    wash(shade, light);
    ctx.restore();
  }

  window.WeatherArt = { draw: draw };
})();
