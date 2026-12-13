#!/bin/bash
# Installs the Actron Connect custom integration (third-party code, pinned) and applies our one small patch.
# Safe to run again. Then restart Home Assistant (./ha.sh restart) and run actron/add_entry.py.
# Source: https://github.com/fruffin/home-assistant-actron-connect (not in the HA store, not in HACS).
set -euo pipefail
COMMIT=4d4e30bdcde3a2879994716e3a7cc779dfd29069     # the version that was read and installed on 13 Dec 2026
DEST="${1:-$HOME/homeassistant/config/custom_components/actron_connect}"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
git clone --quiet https://github.com/fruffin/home-assistant-actron-connect "$TMP/repo"
git -C "$TMP/repo" checkout --quiet "$COMMIT"
rm -rf "$DEST"
mkdir -p "$DEST"
cp -R "$TMP/repo/src/." "$DEST/"
# Patch: the integration crashes when it reloads its saved login (the cloud sends a timestamp as a number, it expects text).
python3 -I - "$DEST/pyactron/actron_user.py" <<'PY'
import sys
p = sys.argv[1]; s = open(p).read()
a = '''        if data.get("last_updated"):
            data["last_updated"] = datetime.fromisoformat(data["last_updated"])
        if data.get("created_at"):
            data["created_at"] = datetime.fromisoformat(data["created_at"])'''
b = '''        # local patch: the cloud can send these as numbers or text; only text is parsed
        for key in ("last_updated", "created_at"):
            if isinstance(data.get(key), str):
                try:
                    data[key] = datetime.fromisoformat(data[key])
                except ValueError:
                    pass'''
assert s.count(a) == 1, "patch no longer applies: the integration changed"
open(p, "w").write(s.replace(a, b))
PY
echo "installed $COMMIT into $DEST"
