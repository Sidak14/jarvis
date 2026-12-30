// This computer's screen (noVNC), with a button that opens the phone's own keyboard. A phone only shows its keyboard for a text box, so
// the button puts the cursor in an invisible one, and whatever changes in it is sent to the server as key presses.
import RFB from "/novnc/core/rfb.js";

const $ = (id) => document.getElementById(id);
const app = $("app"), typing = $("typing"), kbd = $("kbd"), zoom = $("zoom"), drag = $("drag"), msg = $("msg");
const KEYS = { Escape: 0xff1b, Tab: 0xff09, Enter: 0xff0d, Backspace: 0xff08, ArrowLeft: 0xff51, ArrowUp: 0xff52, ArrowRight: 0xff53, ArrowDown: 0xff54, Delete: 0xffff, Home: 0xff50, End: 0xff57, PageUp: 0xff55, PageDown: 0xff56 };
const HOLD = { Control: [0xffe3, "ControlLeft"], Alt: [0xffe9, "AltLeft"] };
const held = new Set();
let rfb = null;

function connect() {
  msg.hidden = false;
  msg.textContent = "Connecting…";
  $("screen").textContent = "";
  rfb = new RFB($("screen"), location.origin.replace(/^http/, "ws") + "/ws", { shared: true });
  rfb.background = "#0b0e14";
  rfb.showDotCursor = true;
  rfb.focusOnClick = false; // tapping the screen must not close the keyboard
  setZoom(false);
  rfb.addEventListener("connect", () => { msg.textContent = "Loading the screen…"; if (matchMedia("(pointer: fine)").matches) rfb.focus(); untilPicture(rfb, Date.now() + 15000); });
  rfb.addEventListener("disconnect", () => {
    rfb = null;
    const again = document.createElement("button");
    again.textContent = "Reconnect";
    again.onclick = () => location.reload(); // a reload also goes through the Cloudflare login again if it has run out
    msg.textContent = "The screen is disconnected.";
    msg.append(again);
    msg.hidden = false;
  });
}

/** Connected is not yet a picture: the first one can take a few seconds. Say so until something other than black is there. */
function untilPicture(which, giveUp) {
  if (rfb !== which) return;
  const c = $("screen").querySelector("canvas");
  if (c && c.width && c.height) {
    const ctx = c.getContext("2d");
    for (let i = 1; i < 40; i++) {
      const [r, g, b] = ctx.getImageData(Math.floor((c.width * i) / 40), Math.floor((c.height * i) / 40), 1, 1).data;
      if (r + g + b > 30) { msg.hidden = true; return; }
    }
  }
  if (Date.now() > giveUp) { msg.hidden = true; return; } // a screen that really is black
  setTimeout(() => untilPicture(which, giveUp), 200);
}

function press(sym) {
  if (!rfb) return;
  rfb.sendKey(sym, null);
  for (const name of held) { rfb.sendKey(HOLD[name][0], HOLD[name][1], false); }
  held.clear(); // Ctrl and Alt are for one key
  document.querySelectorAll("[data-hold]").forEach((b) => b.setAttribute("aria-pressed", "false"));
}
function type(char) {
  const code = char.codePointAt(0);
  press(char === "\n" ? KEYS.Enter : code < 0x100 ? code : 0x01000000 + code);
}

// ---- the invisible text box. It always starts with some spaces, so that Backspace has something to delete and can be noticed.
const PAD = " ".repeat(50);
let before = PAD;
function resetTyping() { typing.value = before = PAD; typing.setSelectionRange(PAD.length, PAD.length); }
function sendChange() {
  const now = typing.value;
  let same = 0;
  while (same < before.length && same < now.length && before[same] === now[same]) same++;
  // Swipe typing and suggestions replace whole words: delete back to where the text differs, then type the rest.
  for (let n = [...before.slice(same)].length; n > 0; n--) press(KEYS.Backspace);
  for (const char of now.slice(same)) type(char);
  before = now;
}
typing.addEventListener("input", (e) => {
  sendChange();
  if (!e.isComposing && (typing.value.length < 10 || typing.value.length > 400 || typing.value.endsWith("\n"))) resetTyping();
});
typing.addEventListener("keydown", (e) => { // keys that don't change the text (and a real keyboard's shortcuts)
  if (e.isComposing || e.key === "Backspace" || e.key === "Enter") return;
  if (KEYS[e.key]) { e.preventDefault(); press(KEYS[e.key]); }
  else if (e.ctrlKey && !e.altKey && !e.metaKey && e.key.length === 1) { e.preventDefault(); rfb?.sendKey(...HOLD.Control, true); held.add("Control"); type(e.key); }
});
typing.addEventListener("focus", () => kbd.setAttribute("aria-pressed", "true"));
typing.addEventListener("blur", () => kbd.setAttribute("aria-pressed", "false"));

// ---- the bar. Pressing a button must not take the cursor out of the text box, or the keyboard would close.
$("bar").addEventListener("mousedown", (e) => e.preventDefault());
kbd.addEventListener("click", () => {
  if (document.activeElement === typing) { typing.blur(); return; }
  resetTyping();
  typing.focus({ preventScroll: true });
});
document.querySelectorAll("[data-key]").forEach((b) => b.addEventListener("click", () => press(KEYS[b.dataset.key])));
document.querySelectorAll("[data-hold]").forEach((b) =>
  b.addEventListener("click", () => {
    const name = b.dataset.hold, down = !held.has(name);
    if (down) held.add(name); else held.delete(name);
    rfb?.sendKey(HOLD[name][0], HOLD[name][1], down);
    b.setAttribute("aria-pressed", String(down));
  }),
);

// The cameras run in Firefox's kiosk mode, which ignores Esc and has no way out. Super+D is GNOME's own "show the desktop": it hides
// every window, full screen or not (they keep running), and the second time brings them back.
$("desktop").addEventListener("click", () => {
  if (!rfb) return;
  rfb.sendKey(0xffeb, "MetaLeft", true);
  rfb.sendKey(0x64, "KeyD");
  rfb.sendKey(0xffeb, "MetaLeft", false);
});

// A real keyboard when neither the picture nor the text box has the cursor (a tablet's, or a computer before the first click).
document.addEventListener("keydown", (e) => {
  if (e.isComposing || e.metaKey || e.ctrlKey || e.altKey || (e.target !== document.body && !(e.key === "Escape" && e.target.tagName === "BUTTON"))) return;
  if (!KEYS[e.key] && [...e.key].length !== 1) return;
  e.preventDefault();
  if (KEYS[e.key]) press(KEYS[e.key]); else type(e.key);
});

// ---- what one finger does: scroll. With Zoom on, it moves the view around (two fingers scroll). With Drag on, it holds the mouse
// button down, to move a window or select text.
const isOn = (b) => b.getAttribute("aria-pressed") === "true";
function setZoom(on) {
  zoom.setAttribute("aria-pressed", String(on));
  if (!rfb) return;
  rfb.scaleViewport = !on;
  rfb.clipViewport = on;
  rfb.dragViewport = on && !isOn(drag);
}
zoom.addEventListener("click", () => setZoom(!isOn(zoom)));
drag.addEventListener("click", () => {
  drag.setAttribute("aria-pressed", String(!isOn(drag)));
  if (rfb) rfb.dragViewport = isOn(zoom) && !isOn(drag);
});

// noVNC scrolls for two fingers only. A one-finger swipe is caught on its way in and handed on as a two-finger one.
const SCROLL_SPEED = 3; // the screen is shown small, so a swipe has to count for more
let swipe = null;
for (const name of ["gesturestart", "gesturemove", "gestureend"]) {
  $("screen").addEventListener(name, (e) => {
    if (e.detail?.type !== "drag") return;
    if (name === "gesturestart") swipe = isOn(drag) || isOn(zoom) ? null : { x: e.detail.clientX, y: e.detail.clientY };
    if (!swipe) return;
    e.stopImmediatePropagation();
    const { x, y } = swipe;
    const detail = { type: "twodrag", clientX: x, clientY: y, magnitudeX: (e.detail.clientX - x) * SCROLL_SPEED, magnitudeY: (e.detail.clientY - y) * SCROLL_SPEED };
    if (name === "gestureend") swipe = null;
    e.target.dispatchEvent(new CustomEvent(name, { detail, bubbles: e.bubbles, cancelable: e.cancelable }));
  }, true);
}

// The phone's keyboard covers the page instead of shrinking it: keep everything in the part that can still be seen.
const view = window.visualViewport;
function fit() { app.style.height = view.height + "px"; app.style.transform = `translateY(${view.offsetTop}px)`; }
if (view) { view.addEventListener("resize", fit); view.addEventListener("scroll", fit); fit(); }

// On a computer the picture has the cursor from the start (see connect); clicking the picture gives it back.
if (matchMedia("(pointer: fine)").matches) $("screen").addEventListener("mousedown", () => rfb?.focus());
connect();
