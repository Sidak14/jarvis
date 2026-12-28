#!/usr/bin/env bash
# The Chrome that Jarvis drives, on a virtual screen (Xvfb, see linux/systemd/jarvis-xvfb.service). Nothing it does shows on the
# real monitor, which stays on the cameras. To watch it or sign in to a site, see linux/README.md "The virtual desktop".
# It uses the normal Chrome profile on purpose: that is where Claude Code installs the link to the Claude extension.
set -euo pipefail
export DISPLAY="${VDISPLAY:-:99}"
unset WAYLAND_DISPLAY

for _ in $(seq 50); do [ -S "/tmp/.X11-unix/X${DISPLAY#:}" ] && break; sleep 0.2; done

# A small window manager, so windows can be maximised and focused.
if command -v openbox >/dev/null; then openbox & fi

# --password-store=basic: nobody is logged in to unlock a keyring here, and without it Chrome forgets its sign-ins.
exec google-chrome --ozone-platform=x11 --password-store=basic --no-first-run --no-default-browser-check \
  --disable-session-crashed-bubble --window-position=0,0 --window-size=1920,1080 --start-maximized "$@"
