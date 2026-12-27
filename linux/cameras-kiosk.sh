#!/usr/bin/env bash
# Shows the Cameras page full screen on this computer's own display. Started at login by ~/.config/autostart/jarvis-cameras.desktop
# (installed by linux/setup-ubuntu.sh). Alt+F4 closes it; run this file to open it again.
# If Firefox dies by itself it is opened again.
set -euo pipefail

URL=http://localhost:8080/dashboard/cameras
# Its own Firefox profile, so it opens full screen even when a normal Firefox window is open. The Firefox snap can write here.
PROFILE="$HOME/snap/firefox/common/jarvis-cameras"

exec 9>"${XDG_RUNTIME_DIR:-/tmp}/jarvis-cameras.lock"
flock -n 9 || { echo "The cameras screen is already open."; exit 0; }

mkdir -p "$PROFILE"
cat > "$PROFILE/user.js" <<'PREFS'
// Written by linux/cameras-kiosk.sh: no welcome pages, and no "restore session" page after a power cut.
user_pref("browser.aboutwelcome.enabled", false);
user_pref("browser.startup.homepage_override.mstone", "ignore");
user_pref("datareporting.policy.dataSubmissionEnabled", false);
user_pref("termsofuse.bypassNotification", true);
user_pref("browser.shell.checkDefaultBrowser", false);
user_pref("browser.sessionstore.resume_from_crash", false);
user_pref("toolkit.startup.max_resumed_crashes", -1);
PREFS

# Keep the display on: X's own blanking and power saving reset at every login (GNOME's settings are saved, see setup-ubuntu.sh).
xset s off -dpms || true

# If Firefox crashes or is killed (it was, twice, for using too much memory), open it again. Closed by hand (Alt+F4): stay closed.
while true; do
  # After a restart the desktop is up before Jarvis (which waits for Wi-Fi), so wait for the page.
  until curl -fs -m 5 -o /dev/null "$URL"; do sleep 2; done

  code=0
  firefox --new-instance --profile "$PROFILE" --kiosk "$URL" || code=$?
  if [ "$code" -eq 0 ]; then
    echo "The cameras screen was closed."
    exit 0
  fi
  echo "Firefox stopped by itself (exit code $code): opening the cameras again."
  sleep 5
done
