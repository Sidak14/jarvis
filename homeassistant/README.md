# Home Assistant (~/homeassistant)

Home Assistant Core, installed natively (no Docker). LAN only: http://192.168.4.54:8123

## Where things live
**The config, this README, `ha.sh` and the service file are part of the Jarvis git repo, in `~/jarvis/homeassistant/`.**
`~/homeassistant/config`, `~/homeassistant/ha.sh` and `~/homeassistant/README.md` are symlinks to them, so the service and old paths keep working.
Commit and push Home Assistant changes with the normal Jarvis workflow (`cd ~/jarvis && git add homeassistant && git commit`). Ignored by git: `secrets.yaml`, `.storage/`, databases, logs.
The old config repo's 9 commits are in the Jarvis log as ancestors of the move commit (`git log --oneline`; look for "Starting point: split config"). Their file paths are relative to the config folder, so `git log -- homeassistant/config` only shows the newer commits. A backup of the old repo is in `~/homeassistant/config-git-backup` (safe to delete once you're happy).
- `venv/` Home Assistant itself. Python 3.14 is in `python/` (standalone build via uv, because Homebrew has no 3.14 for macOS 12).
- `config/` all settings, and a git repo. Edit these files:
  - `configuration.yaml` main file, includes the others
  - `automations.yaml`, `scripts.yaml`, `scenes.yaml` (the UI editor also writes to these)
  - `packages/*.yaml` one file per topic (automations, scripts, helpers together)
  - `dashboards/home.yaml` the "Home" dashboard (YAML mode)
  - `secrets.yaml` passwords and keys (not in git). Use `!secret name` in other files.
  - `.storage/` Home Assistant's own database of devices, entities, integrations. NEVER edit by hand.
- `logs/home-assistant.log` the log. `logs/stdout.log` and `stderr.log` hold launchd's output.
- `ha.sh` helper: `states`, `call-service`, `reload`, `restart`, `check-config`, `logs` (token comes from `~/jarvis/.env`).
- `com.homeassistant.core.plist` the service file. Installed copy: `/Library/LaunchDaemons/com.homeassistant.core.plist` (runs as mahendra, KeepAlive).

## Making a change
1. Edit the files in `config/`.
2. `./ha.sh check-config` (must say "config OK").
3. `./ha.sh reload` for automations, scripts and scenes, or `./ha.sh restart` for anything else.
4. `./ha.sh logs 40` and confirm there are no new errors.
5. `cd ~/jarvis && git add homeassistant && git commit -m "what and why"` (then push).

## Roll back
`cd ~/jarvis && git log --oneline -- homeassistant/config`, then `git revert <commit>` (or `git checkout <commit> -- homeassistant/config/<file>`), then check-config and reload/restart.
Note: integrations, devices and their names live in `.storage/`, which git ignores, so rolling back git does not undo them.

## Service
- Restart: `./ha.sh restart`, or kill the process listening on 8123 and launchd (Mac) or systemd (Linux) starts it again.
- Mac, stop/start for real needs sudo: `sudo launchctl bootout system/com.homeassistant.core` and `sudo launchctl bootstrap system /Library/LaunchDaemons/com.homeassistant.core.plist`.
- Ubuntu: `systemctl --user stop|start|restart homeassistant` (unit: `linux/systemd/homeassistant.service`, installed to `~/.config/systemd/user/`). Setup: `linux/README.md`.

## Zigbee dongle (ZHA)
Nabu Casa SkyConnect / "Home Assistant Connect ZBT-1" on `/dev/cu.usbserial-1420` (it was `-1460` in another port; the number comes from the USB port, so keep it in the same port). On Ubuntu use the stable path `/dev/serial/by-id/usb-Nabu_Casa_...` (see `ls /dev/serial/by-id/`), which does not change with the USB port; your user must be in the `dialout` group. ZHA radio: EZSP, 115200 baud, no flow control. Firmware: Nabu Casa Zigbee NCP **7.5.1.0** (`skyconnect_zigbee_ncp_7.5.1.0.gbl` from https://github.com/NabuCasa/silabs-firmware-builder/releases/tag/v2026.02.23), flashed on 13 Nov 2026 from a Windows PC with `universal-silabs-flasher`, because the dongle would not answer on this Mac.
ZHA formed a new Zigbee network ("recommended" setup). **No Zigbee devices are paired**; pair only when asked.
**Mac-specific fix (not in git, re-apply after upgrades):** on the old Mac the dongle only answers when DTR is low and RTS is high; serialx opens ports with DTR high by default, which keeps it silent. `homeassistant/patches/serialx_dtr_low.sh` changes serialx's default to DTR low (backs up the original to `~/homeassistant/serialx_common.py.orig`). Run it again after upgrading Home Assistant or serialx (an upgrade restores the original file), then restart Home Assistant. Symptom if forgotten: ZHA "cannot connect", flasher probe finds nothing.

## Shelly devices and the one that must never be switched on
| IP | Device | Channels |
|---|---|---|
| .155 | Shelly 2.5 | 1 Chandelier, 2 Chandelier Down Lights |
| .153 | Shelly 2.5 | 1 Side Garage, 2 Garage |
| .156 | Shelly 2.5 | 1 Khanda Light, **2 Frontyard Top Lights (LOCKED)** |
| .158 | Shelly 2.5 | 1 Side Lights, 2 Entrance Lights |
| .157 | Shelly 1PM | Driveway |
| .154 | Shelly 1PM | Frontyard Bottom Lights |
| .152 | Shelly 1PM | Butler's Pantry |

**Frontyard Top Lights (`switch.shellyswitch25_c8c9a37a653a_channel_2`) must never be turned on from Home Assistant: it trips the main circuit every time.**
Its entity is disabled in the entity registry, the dashboard shows it read-only, and `ha.sh call-service` refuses it.
Do not re-enable it, do not use it in automations or scenes. The wall switch is unaffected.

## Roborock vacuums (core integration)
Added 23 Dec 2026 with the core `roborock` integration: cloud login with the Roborock account email plus a one-time code Roborock emails (region auto, it picked EU). One login brings both robots:
- **Saros 20** (`vacuum.saros_20`, plus dock sensors, mop mode, and routine buttons `button.saros_20_vacuum_routine`, `_deep`, `_vac_followed_by_mop`).
- **S6 MaxV** (`vacuum.roborock_s6_maxv`, map `image.roborock_s6_maxv_map1`). Room ids for `vacuum.send_command` `app_segment_clean`: 16 Meditation and living room, 17 Laundry, 18 Powder room, 19 Guest room, 20 Butlers room, 21 Guest Bathroom, 22 Kitchen and dining, 23 Game room.
Both are on the Home dashboard under "Vacuums". Jarvis controls them too (src/fridge/vacuum.ts: the fridge Vacuum page, and the assistant's vacuum_* tools). Home Assistant reads a robot's rooms only while it is idle (it switches maps to read them), so a robot that is mid-clean shows no rooms until it finishes. There is no camera: Home Assistant can't play Roborock's live video. If the login expires, Home Assistant asks to re-authenticate (Settings > Devices & services > Roborock) and sends a new code to the same email.

Water per tank: Roborock reports the dock's tanks only as OK / empty / full, never a level. packages/saros_water.yaml counts the Saros 20's cleans (and m²) between each time its clean-water tank runs out and keeps the last 8 tanks in `input_text.saros_20_tank_history`; Jarvis shows the average. The first empty after 23 Dec 2026 only starts the count, because the tank was part-used then.

## Meross plugs (custom integration)
Installed by hand, not through HACS: `config/custom_components/meross_lan/`, **version 6.0.1** (from https://github.com/krahabb/meross_lan/releases/tag/v6.0.1). It is third-party code, so it is git-ignored and pinned here.
To reinstall or upgrade: download the release source zip, replace the folder, `./ha.sh check-config`, `./ha.sh restart`, and read the issue tracker first (6.0.0 broke many plugs; 6.0.1 fixed most; some models still drop offline for ~30 s every so often, issue #743).
Added through the Meross account login (profile). Plugs in Home Assistant: Water Fountain (MSS315, .20), Courtyard Lights (MSS310, .25; was "Smart Plug"), Smart Plug backyard 1 (MSS315, .28). The fourth, Smart Plug backyard 2 (MSS315, .78, C4:E7:AE:1D:CF:A0), was offline at first and was added later.
Entity ids were renamed after the devices (`switch.water_fountain`, `sensor.water_fountain_power`, ...). `light.*_dnd` is the plug's status LED, not a lamp.

## ESPHome (Athom garage door opener)
Athom garage door opener at 192.168.4.159 (MAC E0:98:06:F9:9F:26). Running **Athom's stock firmware 2026.9.1 (v1.2.7)** from https://github.com/athom-tech/athom-configs/releases/tag/esphome-2026.9.1, which has **no API encryption key**, so Home Assistant adds it without one.
How it got there (13 Nov 2026): the opener (ESP8285, ~1 MB flash) came with an old encrypted firmware (ESPHome 2023.11.6) and a key nobody had. A direct OTA of Athom's image failed with "Not Enough Space", so I pushed a small stepping-stone ESPHome build first (`~/homeassistant/esphome/minimal/minimal.yaml`, 337 KB, Wi-Fi + OTA only), re-joined Wi-Fi through the device's setup hotspot on a phone, then uploaded Athom's image with `esphome upload --file`. Wi-Fi had to be re-entered through the hotspot after each step.
ESPHome for that lives in its own venv, `~/homeassistant/esphome/venv` (ESPHome 2026.10.2, Python 3.13, toolchain in `~/homeassistant/esphome/platformio`), not in the Home Assistant venv. Not in git.
**Never operate the garage door unless asked.** The dashboard shows it read-only. In Home Assistant the Factory Reset and Safe Mode buttons are disabled on purpose (don't re-enable); the relay and contact entities are disabled by default.
If the opener loses Wi-Fi it opens a hotspot named `athom-garage-door-f99f26` (no password) with a setup page at 192.168.4.1.

**Garage door (one button + a tilt sensor):** the Athom opener has ONE signal (it tells the motor "go"). A Third Reality tilt sensor (`binary_sensor.third_reality_inc_3rdts01056z`, Zigbee; on = open, off = closed) says where the door is. `config/packages/garage.yaml` builds `sensor.garage_door_status` (open / closed, plus opening / closing for 15 seconds after a press) and `cover.garage_door`. You can Open (when closed) and Close (when open); there is no Stop. Both send the same signal, `script.garage_press` (it calls the opener's `cover.stop_cover`, because its own "open" is ignored while it believes the door is already open), then the script waits 15 seconds during which presses are ignored. After that the state is whatever the sensor says, so a remote or wall button just shows up as the sensor changing. The Home dashboard has a Garage card with the status and the one button that fits (Open or Close, each asking to confirm). The tilt sensor must be calibrated with the door closed: hold it exactly as it sits on the closed door, wake it with its button, then press "Calibrate Z axis" (it only accepts the command while awake).

**Home Assistant venv note:** `aioesphomeapi==46.25.0` and `bleak-esphome==4.0.0` were installed by hand into the Home Assistant venv without touching cryptography (on an Intel Mac `aioesphomeapi` caps `cryptography<49` but Home Assistant pins 50.0.2). `uv pip check` warns about that; it is expected. If an upgrade stops the esphome integration loading, redo it for the version in `homeassistant/components/esphome/manifest.json`.

## Dahua NVR and cameras (ONVIF)
Dahua NVR at 192.168.4.92 (web page on port 80, RTSP 554, Dahua protocol 37777), added through Home Assistant's built-in **ONVIF** integration on **port 80** with a dedicated view-only user (`homeassistant`; its password lives only in Home Assistant's `.storage`, never in git). Six cameras: `camera.dahua_mediaprofile_channel1_substream1` ... `channel6_substream1`, plus per-channel motion sensors (`binary_sensor.dahua_motion_alarm_N`, `cell_motion_detection_N`).
ONVIF in Home Assistant only accepts **H.264**, so each channel's **Sub Stream** is set to H.264 on the NVR (main streams and recordings are untouched). If a camera's sub-stream is changed back to H.265 it drops out; fix the NVR setting, then reload the ONVIF entry (Settings > Devices & Services > ONVIF > Reload).
Live video works without ffmpeg (HLS via PyAV); the HLS playlists are gzip-compressed, so test with `curl --compressed`.
Known issues: the NVR's clock/time zone was wrong (about 12 minutes slow and on a no-daylight-saving zone), set the time zone and NTP on the NVR. Entities not to touch: `button.dahua_reboot`, `button.dahua_set_system_date_and_time`, and the per-channel IR lamp / wiper / autofocus switches.

## Other integrations added from discovery (13 Nov 2026)
- **Brother MFC-L8690CDW** (`brother`, laser, SNMP port 161, community `public`): toner, drum and belt life, page counts, paper/jam/door status, e.g. `sensor.mfc_l8690cdw_black_toner`. Read-only; Home Assistant cannot print.
- **IPP** (same printer, via IPP): overlaps with the Brother integration; ink/toner levels `sensor.brother_mfc_l8690cdw_series_*`. Safe to remove one of the two if the duplicates annoy.
- **UPnP/IGD (eero)**: WAN status and external IP only. No client management.
- **Samsung The Frame 55** (QA55LS03AAWXXY): DLNA media player `media_player.samsung_the_frame_55` added. The SamsungTV (remote control) integration is paired too (accepted the Allow prompt on the TV on 13 Nov 2026). Don't send it commands unless asked. Power-on relies on Wake-on-LAN and network standby on the TV.
- **Matter**: NOT set up. Home Assistant 2026.11 needs a separate matter.js "Matter Server" (the old python-matter-server was retired June 2026) at ws://localhost:5580/ws, and the four Matter devices on the network are already paired to other ecosystems, so each would need a multi-admin share code. Not started.

## Actron air conditioner (custom integration)
Older Actron Connect unit (**ESP Plus**, Wi-Fi at **192.168.4.49**, web page "AConnect Web Server"), added on 13 Dec 2026 with the community integration https://github.com/fruffin/home-assistant-actron-connect, **pinned to commit `4d4e30b`**. It is third-party code, so `custom_components/` is git-ignored (same as Meross). It is NOT the official `actron_air` integration (that one is only for Que/Neo). Control works partly through Actron's cloud (`que.actronair.com.au`, needs the Actron login); reading state is local.
Entities (the id comes from the unit's block id, `aconnect001ec04a75db`): `climate.aconnect001ec04a75db_climate` (mode: cool / heat / fan_only / heat_cool / off, fan low / medium / high, target 16-30), `switch.aconnect001ec04a75db_power`, `switch.aconnect001ec04a75db_zone_<name>` for family, lounge, rumpus, master_bed, khushi_room, sidak_room, guest_bed, and `sensor.aconnect001ec04a75db_zone_temperature_<name>`. The Home dashboard has an "Air conditioner" section (thermostat card with mode and fan icons, a zone switch list); a zone's temperature row is hidden while its sensor is `unknown` or `unavailable`.
Our one patch: the integration crashes when it reloads its saved login (`ActronUser.from_dict` calls `fromisoformat` on a number). `actron/install.sh` applies the fix.
**Credentials:** `ACTRON_HOST`, `ACTRON_USERNAME`, `ACTRON_PASSWORD` in `~/jarvis/.env` (git-ignored; `.env.example` lists the names). The password is never in git. Home Assistant also keeps it in `.storage/`.

**Set it up again from scratch** (new machine, or the integration got wiped): with Home Assistant running and `HA_URL`, `HA_TOKEN` and the three `ACTRON_*` values in `~/jarvis/.env`:
1. `bash ~/jarvis/homeassistant/actron/install.sh` (downloads the pinned commit into `config/custom_components/actron_connect` and applies the patch)
2. `~/jarvis/homeassistant/ha.sh restart`, wait a minute
3. `python3 -I ~/jarvis/homeassistant/actron/add_entry.py` (logs in to Actron and adds the device; takes up to a minute)
4. Check: `./ha.sh states aconnect` should list a climate, a power switch and zone switches. The dashboard needs nothing extra; it is in `config/dashboards/home.yaml`.
If the unit's IP changed, update `ACTRON_HOST` (and give the unit a fixed address in the router). If login fails, check the Actron Connect web app at actronair.com.au/aconnect first.
Zone temperature sensors may stay `unknown` on some units; that is why the dashboard hides them.

**Turn-off timer (AC page, any length) and the backup on the AC itself.** `timer.ac_off` (`config/packages/ac_timer.yaml`) is started and cancelled by the AC page on the Jarvis dashboard; when it ends the AC is switched off (retried twice). Home Assistant owns the countdown and restores it across restarts.
**Backup:** when the timer starts, Home Assistant also sets the AC's *own* timer (the one in the Actron app, held by the Wi-Fi module, so it still fires if the Ubuntu machine or Home Assistant is down) to the next 30-minute step above the length (50 min gives 60, 60 gives 90, 10 gives 30). When the main timer ends or is cancelled the backup is cleared 90 seconds later (left in place if the AC is still on). The command was found by watching the Actron app: `PUT https://que.actronair.com.au/rest/v0/device/ACONNECT001EC04A75DB_0_2_4?user_access_token=<token>` with body `{"DA":{"Action-Start-Timer-Minutes":60}}`, and `null` instead of 60 cancels. The unit reports it in `http://192.168.4.49/6.json` as `"liveTimer":{"willTurnOn":false,"inMinutes":60}`. A timer set on the wall controller is separate and the module never sees it. The sign-in token comes from `POST .../api/v0/bc/signin` with Basic auth (Actron's cloud answers 503 now and then, hence the retries).
Needs `actron_username` and `actron_password` in `secrets.yaml`: run `python3 -I ~/jarvis/homeassistant/actron/secrets_from_env.py` (copies them from `~/jarvis/.env`), then `./ha.sh restart`. Add that step to the set-up-again list above, after step 1.

