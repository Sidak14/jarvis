// The journal page. One big button. In the browser: the microphone goes straight to ElevenLabs' realtime speech-to-text (with a one-time
// token from this server), what is heard goes to THIS server (Haiku answers), and each sentence of the answer is spoken by ElevenLabs
// through this server. Vapi is not involved. Speaking over Jarvis stops it. Inline styles and script, no other files.

const SCRIPT = `
var T = location.pathname;
if (T.charAt(T.length - 1) === "/") T = T.slice(0, -1);
var $ = function (s) { return document.querySelector(s); };
var orb = $("#orb"), stateEl = $("#state"), caps = $("#caps"), muteBtn = $("#mute"), gateSel = $("#gate"), meterEl = $("#meter i");
var LEVELS = { off: 0, low: 0.012, med: 0.03, high: 0.06 };
var gateLevel = LEVELS.low, gateHold = 0, batch = [];
try { var savedGate = localStorage.getItem("journalGate"); if (savedGate && LEVELS[savedGate] !== undefined) { gateSel.value = savedGate; gateLevel = LEVELS[savedGate]; } } catch (e) {}
gateSel.addEventListener("change", function () { gateLevel = LEVELS[gateSel.value]; try { localStorage.setItem("journalGate", gateSel.value); } catch (e) {} });
var heard = [], playing = null, cutInfo = null;

var live = false, muted = false, wake = null;
var session = null, ws = null, ctx = null, stream = null, node = null;
var epoch = 0, speakAbort = new AbortController(), queue = [], runner = false, current = null, speakingText = "";
var inflight = false, stale = false, pending = "", sent = "", mergeTimer = null, endAfter = false, lastReply = "", streamBuf = "", shown = "";

function say(t) { stateEl.textContent = t; }
function setUi(mode) {
  orb.className = mode === "idle" ? "" : mode === "speaking" ? "speaking" : mode === "connecting" ? "busy" : "live";
  orb.textContent = mode === "idle" ? "Start" : mode === "connecting" ? "..." : "End";
  muteBtn.hidden = mode === "idle" || mode === "connecting";
}
function show(who, text) {
  caps.textContent = "";
  var b = document.createElement("b"); b.textContent = who;
  var p = document.createElement("span"); p.textContent = text;
  caps.appendChild(b); caps.appendChild(p);
}
function post(path, body, signal) {
  return fetch(T + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: signal });
}
function words(text) {
  var out = [], w = "";
  var s = String(text).toLowerCase();
  for (var i = 0; i < s.length; i++) {
    var c = s.charAt(i);
    if ((c >= "a" && c <= "z") || (c >= "0" && c <= "9") || c === "'") w += c;
    else { if (w) out.push(w); w = ""; }
  }
  if (w) out.push(w);
  return out;
}
// Jarvis's own voice can leak back into the microphone: ignore speech that is mostly what Jarvis is saying.
function isEcho(text) {
  var heard = words(text);
  if (!heard.length) return true;
  var known = {}; words(speakingText).forEach(function (w) { known[w] = true; });
  var hits = 0; heard.forEach(function (w) { if (known[w]) hits++; });
  return hits / heard.length >= 0.6;
}

// ---------- speaking ----------
function sentences(text) {
  var flat = String(text).split("\\n").join(" ");
  var out = [], cur = "";
  for (var i = 0; i < flat.length; i++) {
    cur += flat.charAt(i);
    var c = flat.charAt(i);
    if ((c === "." || c === "!" || c === "?") && (i + 1 >= flat.length || flat.charAt(i + 1) === " ") && cur.length >= 25) { out.push(cur.trim()); cur = ""; }
  }
  if (cur.trim()) { if (out.length && cur.trim().length < 25) out[out.length - 1] += " " + cur.trim(); else out.push(cur.trim()); }
  return out;
}
// While the answer is still being written: speak each full sentence the moment it is complete.
function flushSentences(final) {
  for (;;) {
    var cut = -1;
    for (var i = 19; i < streamBuf.length - 1; i++) {
      var c = streamBuf.charAt(i), n = streamBuf.charAt(i + 1);
      if ((c === "." || c === "!" || c === "?") && (n === " " || n === "\\n")) { cut = i + 1; break; }
    }
    if (cut < 0) break;
    var part = streamBuf.slice(0, cut).trim();
    streamBuf = streamBuf.slice(cut);
    if (part) speak(part);
  }
  if (final) { var rest = streamBuf.trim(); streamBuf = ""; if (rest) speak(rest); }
}
function speak(text, isNote) {
  var mine = epoch;
  var parts = sentences(text);
  speakingText = (speakingText + " " + text).slice(-1500);
  parts.forEach(function (part) {
    // every sentence is requested at once, and played in order, so the second is ready by the time the first ends
    var p = post("/speak", { session: session, text: part }, speakAbort.signal)
      .then(function (r) { if (!r.ok) throw new Error("speech"); return r.arrayBuffer(); })
      .then(function (b) { return ctx.decodeAudioData(b); })
      .catch(function () { return null; });
    queue.push({ p: p, epoch: mine, text: part, note: !!isNote });
  });
  if (!runner) run();
}
function run() {
  runner = true;
  var mine = epoch;
  (function next() {
    if (mine !== epoch) return;
    var job = queue.shift();
    if (!job) { runner = false; setUi(live ? "live" : "idle"); if (live) say(muted ? "Muted." : "Listening..."); if (endAfter) end(); return; }
    job.p.then(function (buf) {
      if (mine !== epoch) return;
      if (!buf) return next();
      setUi("speaking"); say("Jarvis is talking. Speak to interrupt.");
      var src = ctx.createBufferSource();
      src.buffer = buf; src.connect(ctx.destination);
      current = src;
      playing = { text: job.text, note: job.note, start: ctx.currentTime, dur: buf.duration };
      src.onended = function () { if (current === src) current = null; if (!job.note) heard.push(job.text); playing = null; next(); };
      src.start();
    });
  })();
}
// What he actually heard so far: the sentences that finished, plus the part of the current one that had played.
function heardText() {
  var out = heard.join(" ");
  if (playing && !playing.note) {
    var frac = 0; try { frac = Math.min(1, Math.max(0, (ctx.currentTime - playing.start) / playing.dur)); } catch (e) {}
    var w = playing.text.split(" "), n = Math.floor(w.length * frac);
    if (n > 0) out += (out ? " " : "") + w.slice(0, n).join(" ");
  }
  return out;
}
function interrupt() {
  if (live && (runner || queue.length) && !cutInfo) cutInfo = { heard: heardText() };
  epoch++;
  speakAbort.abort(); speakAbort = new AbortController();
  queue = []; runner = false; speakingText = ""; playing = null;
  if (current) { try { current.onended = null; current.stop(); } catch (e) {} current = null; }
  if (live) { setUi("live"); say("Listening..."); }
}

// ---------- what he says ----------
function onSaid(text) {
  if (endAfter) return;
  if (runner || queue.length) interrupt();
  pending = pending ? pending + " " + text : text;
  if (inflight) { stale = true; if (!cutInfo) cutInfo = { heard: heardText() }; return; }
  clearTimeout(mergeTimer);
  mergeTimer = setTimeout(sendTurn, 500);
}
function sendTurn() {
  if (!pending || inflight || !live) return;
  var text = pending; pending = ""; sent = text; stale = false; inflight = true; streamBuf = ""; shown = "";
  say("Thinking...");
  var cut = cutInfo; cutInfo = null; heard = []; playing = null;
  post("/turn", { session: session, text: text, cut: cut }).then(function (r) {
    if (!r.ok || !r.body) throw new Error("turn");
    var reader = r.body.getReader(), dec = new TextDecoder(), buf = "";
    function pump() {
      return reader.read().then(function (x) {
        if (x.value) buf += dec.decode(x.value, { stream: true });
        var lines = buf.split("\\n"); buf = lines.pop();
        lines.forEach(function (l) {
          if (!l) return;
          var m; try { m = JSON.parse(l); } catch (e) { return; }
          if (stale) return;
          if (m.type === "note") speak(m.text, true);
          else if (m.type === "delta") { shown += m.text; streamBuf += m.text; show("Jarvis", shown); flushSentences(false); }
          else if (m.type === "reply") {
            lastReply = m.text; show("Jarvis", m.text);
            if (m.text.indexOf("Talk soon.") >= 0) endAfter = true;
            if (m.streamed) flushSentences(true); else speak(m.text);
          }
        });
        if (!x.done) return pump();
      });
    }
    return pump();
  }).catch(function () { say("Something went wrong. Say that again?"); })
    .then(function () { inflight = false; if (pending) { clearTimeout(mergeTimer); mergeTimer = setTimeout(sendTurn, 300); } });
}

// ---------- hearing ----------
function openSocket(token) {
  return new Promise(function (resolve, reject) {
    var url = "wss://api.elevenlabs.io/v1/speech-to-text/realtime?model_id=scribe_v2_realtime&audio_format=pcm_16000&language_code=en&commit_strategy=vad&vad_silence_threshold_secs=1.2&token=" + encodeURIComponent(token);
    ws = new WebSocket(url);
    ws.onopen = function () { resolve(); };
    ws.onerror = function () { reject(new Error("socket")); };
    ws.onclose = function () { if (live) { say("Lost the connection. Tap to start again."); finish(false); } };
    ws.onmessage = function (e) {
      var m; try { m = JSON.parse(e.data); } catch (x) { return; }
      var type = m.message_type || "";
      if (type === "partial_transcript") {
        var t = (m.text || "").trim();
        if (!t) return;
        if ((runner || queue.length) && !isEcho(t) && (words(t).length >= 2 || t.length >= 6)) interrupt();
        if (!(runner || queue.length)) show("You", t);
      } else if (type === "committed_transcript") {
        var c = (m.text || "").trim();
        if (c.length > 1 && !((runner || queue.length) && isEcho(c))) { show("You", c); onSaid(c); }
      } else if (type.indexOf("error") >= 0 || type === "quota_exceeded" || type === "rate_limited") {
        if (type !== "insufficient_audio_activity" && type !== "commit_throttled") say("Hearing problem: " + (m.error || type));
      }
    };
  });
}
var WORKLET = "class P extends AudioWorkletProcessor { process(i) { var c = i[0][0]; if (c) this.port.postMessage(c.slice(0)); return true; } } registerProcessor('pcm', P);";
function startMic() {
  var url = URL.createObjectURL(new Blob([WORKLET], { type: "application/javascript" }));
  return ctx.audioWorklet.addModule(url).then(function () {
    var src = ctx.createMediaStreamSource(stream);
    node = new AudioWorkletNode(ctx, "pcm");
    var ratio = ctx.sampleRate / 16000, acc = [], pos = 0;
    node.port.onmessage = function (e) {
      if (!ws || ws.readyState !== 1 || muted) return;
      var f = e.data;
      for (var i = 0; i < f.length; i++) acc.push(f[i]);
      var out = [];
      while (pos + 1 < acc.length) {
        var i0 = Math.floor(pos), frac = pos - i0;
        out.push(acc[i0] * (1 - frac) + acc[i0 + 1] * frac);
        pos += ratio;
      }
      var drop = Math.floor(pos); acc = acc.slice(drop); pos -= drop;
      for (var b = 0; b < out.length; b++) batch.push(out[b]);
      if (batch.length < 1600) return; // send about a tenth of a second at a time
      // Only my voice: quieter speech (people further away) is replaced by silence before it leaves the browser.
      var peak = 0;
      for (var s0 = 0; s0 < batch.length; s0 += 320) {
        var sum = 0, cnt = Math.min(320, batch.length - s0);
        for (var q = 0; q < cnt; q++) sum += batch[s0 + q] * batch[s0 + q];
        var rms = Math.sqrt(sum / cnt); if (rms > peak) peak = rms;
      }
      meterEl.style.width = Math.min(100, peak * 400) + "%";
      var open = gateLevel === 0 || peak >= gateLevel;
      if (open) gateHold = 4; else if (gateHold > 0) { gateHold--; open = true; }
      var pcm = new Int16Array(batch.length);
      if (open) for (var k = 0; k < batch.length; k++) { var v = Math.max(-1, Math.min(1, batch[k])); pcm[k] = v < 0 ? v * 32768 : v * 32767; }
      batch = [];
      var bytes = new Uint8Array(pcm.buffer), bin = "";
      for (var j = 0; j < bytes.length; j++) bin += String.fromCharCode(bytes[j]);
      ws.send(JSON.stringify({ message_type: "input_audio_chunk", audio_base_64: btoa(bin), commit: false, sample_rate: 16000 }));
    };
    src.connect(node);
  });
}

// ---------- start and end ----------
function start() {
  setUi("connecting"); say("Starting...");
  endAfter = false; pending = ""; inflight = false; stale = false;
  ctx = new (window.AudioContext || window.webkitAudioContext)();
  ctx.resume();
  navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: false, channelCount: 1 } })
    .then(function (s) { stream = s; return post("/session", {}); })
    .then(function (r) { return r.json(); })
    .then(function (cfg) {
      if (!cfg.ok) throw new Error(cfg.error || "Could not start.");
      session = cfg.session;
      return openSocket(cfg.sttToken).then(function () { return startMic(); }).then(function () {
        live = true; setUi("live"); say("Listening...");
        try { navigator.wakeLock.request("screen").then(function (w) { wake = w; }); } catch (e) {}
        speak(cfg.opener);
      });
    })
    .catch(function (e) { finish(false); say(e && e.name === "NotAllowedError" ? "Microphone not allowed." : (e && e.message) || "Could not start."); });
}
function finish(save) {
  var s = session;
  live = false; interrupt();
  clearTimeout(mergeTimer);
  if (ws) { try { ws.onclose = null; ws.close(); } catch (e) {} ws = null; }
  if (node) { try { node.disconnect(); } catch (e) {} node = null; }
  if (stream) { stream.getTracks().forEach(function (t) { t.stop(); }); stream = null; }
  if (ctx) { try { ctx.close(); } catch (e) {} ctx = null; }
  if (wake) { wake.release().catch(function () {}); wake = null; }
  if (save && s) { fetch(T + "/end", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ session: s }), keepalive: true }).catch(function () {}); }
  session = null; setUi("idle");
  if (save) { say("Saved. Tap to talk again."); caps.textContent = ""; }
}
function end() { if (live) finish(true); }

orb.addEventListener("click", function () { if (live) end(); else if (orb.className.indexOf("busy") < 0) start(); });
muteBtn.addEventListener("click", function () {
  muted = !muted;
  if (stream) stream.getAudioTracks().forEach(function (t) { t.enabled = !muted; });
  muteBtn.textContent = muted ? "Unmute" : "Mute";
  say(muted ? "Muted." : "Listening...");
});
document.addEventListener("visibilitychange", function () { if (live && document.visibilityState === "visible") { try { navigator.wakeLock.request("screen").then(function (w) { wake = w; }); } catch (e) {} } });
`;

export function journalPage(): string {
  return `<!doctype html>
<html lang="en-AU"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex, nofollow"><meta name="color-scheme" content="dark">
<title>Journal</title>
<style>
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
body{margin:0;min-height:100dvh;background:#211f1c;color:#fbf9f3;font:16px/1.5 -apple-system,system-ui,"Segoe UI",Roboto,sans-serif;display:flex;flex-direction:column;align-items:center;justify-content:space-between;padding:max(28px,env(safe-area-inset-top)) 22px max(28px,env(safe-area-inset-bottom))}
header{text-align:center}
.kicker{margin:0;font:700 .8rem ui-monospace,Menlo,monospace;letter-spacing:.2em;text-transform:uppercase;color:#f08a6e}
h1{margin:6px 0 0;font:800 2.6rem/1.1 "Iowan Old Style",Charter,Georgia,serif;letter-spacing:-.02em}
h1 i{font-style:normal;color:#f2724f}
#state{margin:10px 0 0;color:#c4beaf;min-height:1.5em}
main{flex:1;display:flex;align-items:center;justify-content:center;width:100%}
#orb{position:relative;width:min(62vw,260px);aspect-ratio:1;border-radius:50%;border:0;background:#b03325;color:#fff;font:700 1.25rem -apple-system,system-ui,sans-serif;cursor:pointer;transition:transform .15s,background .3s}
#orb:active{transform:scale(.97)}
#orb.live{background:#2f6b4f}
#orb.speaking{background:#3b5ea8}
#orb.busy{opacity:.6;pointer-events:none}
#orb.live::after,#orb.speaking::after{content:"";position:absolute;inset:-14px;border-radius:50%;border:2px solid currentColor;opacity:.35;animation:pulse 2.2s ease-out infinite}
@keyframes pulse{0%{transform:scale(.92);opacity:.5}100%{transform:scale(1.15);opacity:0}}
footer{width:100%;display:flex;flex-direction:column;align-items:center}
#caps{width:100%;max-width:560px;min-height:5.5em;text-align:center;color:#d8d3c6;font-size:1.05rem}
#caps b{display:block;color:#fff;font-weight:600}
.row{display:flex;gap:12px;margin-top:14px;justify-content:center}
.row button{border:1px solid rgba(255,255,255,.25);background:transparent;color:#fbf9f3;border-radius:3px;padding:12px 22px;font:600 1rem -apple-system,system-ui,sans-serif;cursor:pointer}
.row button[hidden]{display:none}
.gate{display:flex;align-items:center;gap:10px;margin-top:14px;color:#8f897c;font-size:.85rem}
.gate select{background:transparent;color:#fbf9f3;border:1px solid rgba(255,255,255,.25);border-radius:3px;padding:4px 6px}
#meter{width:70px;height:6px;background:rgba(255,255,255,.12);border-radius:3px;overflow:hidden}
#meter i{display:block;height:100%;width:0;background:#2f6b4f}
.note{margin:14px 0 0;color:#8f897c;font-size:.85rem;text-align:center;max-width:420px}
</style></head><body>
<header><p class="kicker">Voice journal</p><h1>Talk to Jarvis<i>.</i></h1><p id="state">Tap to start. Speak over Jarvis to interrupt.</p></header>
<main><button id="orb" type="button" aria-label="Start or stop">Start</button></main>
<footer>
<div id="caps" aria-live="polite"></div>
<div class="row"><button id="mute" type="button" hidden>Mute</button></div>
<div class="gate"><label for="gate">Ignore quieter voices</label><select id="gate"><option value="off">Off</option><option value="low" selected>Low</option><option value="med">Medium</option><option value="high">High</option></select><div id="meter" title="Your mic level"><i></i></div></div>
<p class="note">Earbuds work best. What you say is saved on your Ubuntu machine as today's entry. No audio is recorded.</p>
</footer>
<script>${SCRIPT}</script></body></html>`;
}
