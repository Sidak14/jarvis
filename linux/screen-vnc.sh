#!/usr/bin/env bash
# Shares this computer's real screen over VNC, to itself only (127.0.0.1:5900). The only way in from outside is the
# Cloudflare tunnel, behind Cloudflare Access (linux/README.md, "Screen from anywhere"). There is NO VNC password: Access is the only
# lock, so never bind this to the network and never open that hostname without its Access application.
set -euo pipefail
LOCAL="$HOME/.local/opt/x11vnc"
if [ -x /usr/bin/x11vnc ]; then
  BIN=/usr/bin/x11vnc
else # unpacked into the home folder, for when there was nobody to type the sudo password
  BIN="$LOCAL/usr/bin/x11vnc"
  export LD_LIBRARY_PATH="$LOCAL/usr/lib/x86_64-linux-gnu"
fi
exec "$BIN" -display "${DISPLAY:-:0}" -localhost -no6 -rfbport 5900 -nopw \
  -forever -shared -xkb -repeat -noxrecord
