#!/usr/bin/env bash
# One-time setup of a fresh Ubuntu 24.04 LTS Desktop box for Jarvis. Safe to run again.
#   cd ~/jarvis && bash linux/setup-ubuntu.sh
# It installs packages and the service files, and enables them, but does NOT start Jarvis: copy .env, data/, secrets/ and the
# Home Assistant files over first (see linux/README.md), then start everything.
set -euo pipefail

if [ "$(id -u)" -eq 0 ]; then echo "Run this as your normal user (it uses sudo when it needs to)."; exit 1; fi
cd "$(dirname "$0")/.."
REPO=$(pwd)
if [ "$REPO" != "$HOME/jarvis" ]; then echo "Expected the repo at ~/jarvis (the service files assume it); it is at $REPO."; exit 1; fi

echo "== packages"
sudo apt-get update
# ghostscript + imagemagick + qpdf: printing and scanning (src/print/render-linux.ts) and gym photos.
# The lib*/ffmpeg/bluez list is what Home Assistant Core needs to build and run its Python packages.
sudo apt-get install -y curl git build-essential python3 ghostscript imagemagick qpdf openssh-server ca-certificates gnupg \
  xvfb openbox x11vnc \
  autoconf bluez ffmpeg libffi-dev libssl-dev libjpeg-dev zlib1g-dev libopenjp2-7 libtiff6 libturbojpeg0-dev liblapack3 liblapack-dev tzdata

echo "== Node.js 22"
if ! command -v node >/dev/null || ! node -v | grep -q '^v22\.'; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
  sudo apt-get install -y nodejs
fi

echo "== cloudflared"
if ! command -v cloudflared >/dev/null; then
  sudo mkdir -p --mode=0755 /usr/share/keyrings
  curl -fsSL https://pkg.cloudflare.com/cloudflare-main.gpg | sudo tee /usr/share/keyrings/cloudflare-main.gpg >/dev/null
  echo "deb [signed-by=/usr/share/keyrings/cloudflare-main.gpg] https://pkg.cloudflare.com/cloudflared any main" | sudo tee /etc/apt/sources.list.d/cloudflared.list
  sudo apt-get update && sudo apt-get install -y cloudflared
fi

echo "== Google Chrome (the browser Jarvis drives, on a virtual screen)"
if ! command -v google-chrome >/dev/null; then
  curl -fsSL -o /tmp/google-chrome.deb https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb
  sudo apt-get install -y /tmp/google-chrome.deb
fi

echo "== Claude Code (the computer agent)"
if [ ! -x "$HOME/.local/bin/claude" ]; then curl -fsSL https://claude.ai/install.sh | bash; fi

echo "== uv (Home Assistant's Python)"
if ! command -v uv >/dev/null && [ ! -x "$HOME/.local/bin/uv" ]; then curl -LsSf https://astral.sh/uv/install.sh | sh; fi

echo "== serial port access for the Zigbee dongle"
sudo usermod -aG dialout "$USER"

echo "== Jarvis build"
mkdir -p logs data
npm ci
npm run build

echo "== Home Assistant links (config, ha.sh and README live in the repo)"
mkdir -p "$HOME/homeassistant/logs"
for f in config ha.sh README.md; do
  [ -e "$HOME/homeassistant/$f" ] || ln -s "$REPO/homeassistant/$f" "$HOME/homeassistant/$f"
done

echo "== services (systemd user units, started at boot without a login)"
mkdir -p "$HOME/.config/systemd/user"
cp linux/systemd/*.service "$HOME/.config/systemd/user/"
systemctl --user daemon-reload
systemctl --user enable jarvis.service homeassistant.service beeper-server.service \
  jarvis-xvfb.service jarvis-browser.service jarvis-vscreen-vnc.service
sudo loginctl enable-linger "$USER"

echo "== cameras full screen at login"
mkdir -p "$HOME/.config/autostart"
sed "s|@HOME@|$HOME|" linux/autostart/jarvis-cameras.desktop > "$HOME/.config/autostart/jarvis-cameras.desktop"

echo "== screen always on: no blanking, lock or sleep (it shows the cameras)"
gsettings set org.gnome.desktop.session idle-delay 0
gsettings set org.gnome.desktop.screensaver lock-enabled false
gsettings set org.gnome.desktop.screensaver idle-activation-enabled false
gsettings set org.gnome.settings-daemon.plugins.power sleep-inactive-ac-type nothing
gsettings set org.gnome.settings-daemon.plugins.power idle-dim false

cat <<'NEXT'

Done. Still to do by hand (linux/README.md has the details):
  1. claude            (log in to Claude Code once)
  2. Copy .env, data/, secrets/ and the Home Assistant files from the Mac or the backup archive.
  3. Home Assistant venv:  see "Home Assistant" in linux/README.md
  4. Beeper Server linux build into ~/beeper-prod-test/app, and check ExecStart in ~/.config/systemd/user/beeper-server.service
  5. sudo cloudflared service install <token>   (or copy the tunnel's config and credentials)
  6. Log out and back in (for the dialout group), then:
       systemctl --user start homeassistant beeper-server jarvis
NEXT
