# Jarvis on Ubuntu (moving off the Mac mini)

Target: a Lenovo ThinkCentre Tiny (i5, 7th gen) running **Ubuntu 24.04 LTS Desktop**, user `mahendra`, repo at `~/jarvis`,
logging in automatically to the **Ubuntu on Xorg** session. Home Assistant,
Beeper Server and Jarvis run as systemd *user* units with lingering on, so they start at boot; cloudflared is a system service.

## What is different from the Mac

| Mac | Ubuntu |
|---|---|
| `launchd/com.jarvis.server.plist` | `linux/systemd/jarvis.service` |
| `homeassistant/com.homeassistant.core.plist` | `linux/systemd/homeassistant.service` |
| `~/Library/LaunchAgents/com.jarvis.beeper-server.plist` | `linux/systemd/beeper-server.service` (Jarvis restarts it with `systemctl --user restart beeper-server`) |
| `com.cloudflare.cloudflared` | `sudo cloudflared service install` (systemd `cloudflared.service`) |
| Printing: `tools/pdf2pwg.swift` (CoreGraphics) | `src/print/render-linux.ts`: Ghostscript (PDF pages), ImageMagick (pictures), qpdf (joining scans); PWG encoding in `src/print/pwg.ts` |
| Gym photos: `sips` | ImageMagick |
| Backup copy: iCloud Drive by default | **No default: set `BACKUP_DIR`** to a folder synced off the box (e.g. rclone + Google Drive) |
| Zigbee: `/dev/cu.usbserial-1420` | `/dev/serial/by-id/usb-Nabu_Casa_SkyConnect_...` (stable, whatever USB port) |
| Restart Jarvis: kill the process on 8080 | same (systemd restarts it), or `systemctl --user restart jarvis` |

Not ported: `npm run timeline:build` (the photo timeline generator) still uses Mac-only tools (`sips`, `avconvert`, `qlmanage`).
The timeline it already built is just files in `data/`, so the page keeps working; rebuilding it needs a Mac.

## Moving day

1. **Install Ubuntu** (Desktop, user `mahendra`), turn on automatic login, turn Automatic Suspend off, pick *Ubuntu on Xorg* at
   the login screen once, and in the BIOS set *After Power Loss* to *Power On*.
2. **Clone and set up:**
   ```sh
   git clone https://github.com/Sidak14/jarvis.git ~/jarvis
   cd ~/jarvis && bash linux/setup-ubuntu.sh
   claude          # log in to Claude Code once
   ```
3. **Copy what is not in git** from the Mac (or from the latest backup archive: `RESTORE.txt` inside says where each file goes):
   `~/jarvis/.env`, `~/jarvis/data/`, `~/jarvis/secrets/`, and Home Assistant's `config/secrets.yaml`, `config/.storage/` and
   `config/zigbee.db`. For example, with the Mac still on the network:
   ```sh
   rsync -a mahendra@192.168.4.54:jarvis/{.env,data,secrets} ~/jarvis/
   rsync -a mahendra@192.168.4.54:homeassistant/config/{secrets.yaml,.storage,zigbee.db} ~/jarvis/homeassistant/config/
   ```
   Then fix paths in `.env`: anything starting with `/Users/mahendra/` becomes `/home/mahendra/` (for example
   `GOOGLE_SERVICE_ACCOUNT_FILE`), and set `BACKUP_DIR`.
4. **Home Assistant:** use the same version as the Mac (`~/homeassistant/venv/bin/hass --version` there):
   ```sh
   ~/.local/bin/uv python install 3.14
   ~/.local/bin/uv venv --python 3.14 ~/homeassistant/venv
   ~/.local/bin/uv pip install --python ~/homeassistant/venv/bin/python homeassistant==<version>
   ```
   The Mac's DTR patch (`homeassistant/patches/serialx_dtr_low.sh`) is for macOS; try without it first. After the first start,
   open ZHA's settings and pick the dongle again by its `/dev/serial/by-id/...` path (`ls /dev/serial/by-id/`).
5. **Beeper Server:** unzip the official linux-x64 server build into `~/beeper-prod-test/app`, copy `~/beeper-prod-test/home`
   from the Mac (it holds the sign-in), and check `ExecStart` in `~/.config/systemd/user/beeper-server.service`.
6. **Cloudflare tunnel:** `sudo cloudflared service install <tunnel token>` (from the Cloudflare dashboard), or copy
   `~/.cloudflared/` from the Mac to `/etc/cloudflared/` and run `sudo cloudflared service install`.
7. **Switch over:** turn the Mac's services off (`sudo launchctl bootout system/com.jarvis.server`,
   `sudo launchctl bootout system/com.homeassistant.core`, the Beeper agent and cloudflared), then in the router give the Lenovo
   the Mac's reserved address **192.168.4.54**. Log out and in once (for the dialout group), then:
   ```sh
   systemctl --user start homeassistant beeper-server jarvis
   curl -s http://127.0.0.1:8080/bypass/health
   ```
8. **Check:** a test print from Telegram (a PDF, a photo, double-sided), a scan, the fridge dashboard, a Beeper plan poll, and
   `npm test`.

## Day to day

- Logs: `~/jarvis/logs/`, `~/homeassistant/logs/`, `journalctl --user -u beeper-server -f`, `journalctl -u cloudflared -f`.
- Restart: `systemctl --user restart jarvis` (or `homeassistant`, `beeper-server`).
- After `git pull`: `npm ci && npm run build && systemctl --user restart jarvis`.
- Cameras screen: at login `linux/cameras-kiosk.sh` opens the Cameras page full screen on the Lenovo's display. Alt+F4 closes it,
  running the script opens it again (if Firefox crashes or is killed, the script reopens it by itself), and deleting `~/.config/autostart/jarvis-cameras.desktop` stops it opening at login.

## The virtual desktop

The browser Jarvis drives runs on a screen that exists only in memory (`:99`), so the monitor keeps showing the cameras and
nobody at home sees it work. Three user units: `jarvis-xvfb` (the screen), `jarvis-browser` (Chrome, `linux/virtual-browser.sh`)
and `jarvis-vscreen-vnc` (that screen over VNC on `127.0.0.1:5901`).

One-time sign-in:

1. `claude`, then `/login` with the Claude account. A `claude setup-token` token or an API key does **not** work with Chrome.
2. `systemctl --user start jarvis-xvfb jarvis-browser jarvis-vscreen-vnc`
3. From a laptop: `ssh -L 5901:localhost:5901 mahendra@<this computer>`, then point a VNC viewer at `localhost:5901`.
4. In that Chrome: install the Claude extension, sign in to it with the same account, and sign in to the sites you want it to use.
5. Run `claude --chrome` once, ask it to list the connected browsers, and put this one's deviceId in `.env` as `BROWSER_DEVICE_ID`.
6. `systemctl --user restart jarvis`.

Chrome on the real monitor would share the same profile, so while `jarvis-browser` runs, opening Chrome there opens its window on
the virtual screen instead. Use Firefox on the monitor, or stop `jarvis-browser` first.

## Screen from anywhere

The Lenovo's real screen, in any browser, with no app: phone → Cloudflare Access login → desktop.

- `screen-vnc.service` (user unit, `linux/screen-vnc.sh`) runs x11vnc on `127.0.0.1:5900` only, with **no password**: Cloudflare
  Access is the only lock, so removing that application (or widening its emails) opens the desktop. It starts with the desktop session, so after a reboot
  someone has to log in at the machine unless automatic login is on.
- x11vnc: `sudo apt install x11vnc`. Without it the script uses a copy unpacked in `~/.local/opt/x11vnc`, which apt does **not** update.
- Cloudflare Zero Trust, in this order: (1) a self-hosted Access application for the hostname, allowing **only the owner's email**, browser
  rendering **off**; (2) the tunnel's public hostname: type **HTTP**, URL `127.0.0.1:6080`.
- `screen-web.service` (`src/screen/`, noVNC) is the page: the screen, a **Keyboard** button for phones, **Desktop** (hides the full-screen cameras, and brings them back), Esc/Tab/Ctrl/Alt/arrows, Zoom and Drag.
  On a phone one finger scrolls (with Zoom on it moves the view, and two fingers scroll), Drag makes one finger hold the mouse button, a two-finger tap is a right click. It checks the
  signature of the Access login itself (`SCREEN_ACCESS_TEAM`, `SCREEN_ACCESS_AUD` in `.env`) and refuses everything else.
- To go back to Cloudflare's own viewer (no phone keyboard): browser rendering **VNC**, tunnel type **TCP**, URL `127.0.0.1:5900`.
- `SCREEN_URL=https://<hostname>` in `.env` adds the "Server screen" link to the nav (not to the fridge's `/dashboard`).
