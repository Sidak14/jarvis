"""Where my iPhone is now, from Find My, as one line of JSON: {"lat", "lng", "accuracy", "at"} (at = ms) or {"error"}.
Read-only: it asks the phone for a fresh fix and never plays a sound, locks or erases anything. Run by src/location/findmy.ts with the
Python in ICLOUD_DIR/venv; the login it uses is made by login.py. It waits up to DEADLINE seconds for a fix under a minute old."""
import fcntl, json, os, sys, time

os.environ["PYTHON_KEYRING_BACKEND"] = "keyring.backends.null.Keyring"  # else it can wait for ever on the desktop's "unlock keyring" box
DEADLINE, FRESH = 10, 60
HOME = os.environ.get("ICLOUD_DIR") or os.path.expanduser("~/.local/opt/pyicloud")
start = time.time()

def main():
    from pyicloud import PyiCloudService
    from pyicloud.exceptions import PyiCloudFailedLoginException, PyiCloud2FARequiredException
    with open(os.path.join(HOME, "account.json")) as f:
        apple_id = json.load(f)["apple_id"]
    lock = open(os.path.join(HOME, "session.lock"), "w")
    fcntl.flock(lock, fcntl.LOCK_EX)  # one user of the saved session at a time
    try:
        api = PyiCloudService(apple_id, None, cookie_directory=os.path.join(HOME, "session"), with_family=False, refresh_interval=None, locate=False)
        if api.requires_2fa or api.requires_2sa or not api.is_trusted_session:
            return {"error": "signin"}
    except (PyiCloudFailedLoginException, PyiCloud2FARequiredException):
        return {"error": "signin"}
    best = None
    while True:
        api.devices.refresh(locate=True)
        phone = next((d for d in api.devices.devices.values() if "iPhone" in d.model_name and not d.data.get("fmlyShare")), None)
        if phone is None:
            return {"error": "no iPhone in Find My"}
        fix = phone.location
        if fix and fix.get("latitude") is not None and fix.get("timeStamp"):
            best = {"lat": fix["latitude"], "lng": fix["longitude"], "accuracy": fix.get("horizontalAccuracy"), "at": fix["timeStamp"]}
            if time.time() - best["at"] / 1000 < FRESH:
                return best
        if time.time() - start > DEADLINE - 2:
            return best or {"error": "no location"}
        time.sleep(2)

try:
    out = main()
except Exception as e:
    out = {"error": type(e).__name__}
print(json.dumps(out))
