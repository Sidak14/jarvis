"""Sign in to iCloud by hand. The password is typed here, used once and never saved or logged. Only the session is kept.
Run it on this computer: ~/.local/opt/pyicloud/venv/bin/python tools/icloud/login.py"""
import getpass, json, os, sys
from pyicloud import PyiCloudService
HERE = os.environ.get("ICLOUD_DIR") or os.path.expanduser("~/.local/opt/pyicloud")
SESSION = os.path.join(HERE, "session")

def main():
    print("\n  iCloud sign-in for this server (pyicloud)\n  Your password is not saved or shown. Close the window to cancel.\n")
    while True:
        apple_id = input("  Apple Account email or phone: ").strip()
        if not apple_id: continue
        pw = getpass.getpass("  Password (nothing shows as you type): ")
        print("  Signing in...")
        try:
            api = PyiCloudService(apple_id, pw, cookie_directory=SESSION, with_family=True, refresh_interval=None)
            break
        except Exception as e:
            print(f"\n  Sign-in failed: {type(e).__name__}: {str(e)[:300]}")
            if input("  Try again? [y/N] ").strip().lower() != "y": return 1
        finally:
            pw = None
    if api.requires_2fa:
        if api.security_key_names:
            print("  This account uses a physical security key, which needs plugging in here. Tell Claude."); return 1
        try: api.request_2fa_code()
        except Exception as e: print(f"  (Could not ask for a code: {type(e).__name__}: {str(e)[:200]})")
        if api.two_factor_delivery_notice: print("  " + api.two_factor_delivery_notice)
        print("  Tap Allow on your iPhone, then type the 6-digit code.")
        for _ in range(3):
            code = input("  Code: ").strip().replace(" ", "")
            try:
                if api.validate_2fa_code(code): break
            except Exception as e: print(f"  {type(e).__name__}: {str(e)[:200]}")
            print("  That code was not accepted.")
        else: return 1
    elif api.requires_2sa:
        print("  This account uses the old two-step verification, which this window can't do. Tell Claude."); return 1
    if not api.is_trusted_session: api.trust_session()
    with open(os.path.join(HERE, "account.json"), "w") as f: json.dump({"apple_id": apple_id}, f)
    print("\n  Signed in." if api.is_trusted_session else "\n  Signed in, but Apple did not mark this session as trusted.")
    return 0

try: rc = main()
except (KeyboardInterrupt, EOFError): rc = 1
except Exception as e: print(f"\n  Something went wrong: {type(e).__name__}: {str(e)[:300]}"); rc = 1
print("  " + ("Done. Jarvis can use it now." if rc == 0 else "Not signed in.")); input("\n  Press Enter to close.")
