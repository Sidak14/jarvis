"""Copies ACTRON_USERNAME and ACTRON_PASSWORD from ~/jarvis/.env into Home Assistant's secrets.yaml (git-ignored) as
actron_username / actron_password, which packages/ac_timer.yaml uses to sign in to Actron's cloud for the backup timer.
Run it, then ./ha.sh restart. Safe to run again."""
import json, os, re
env = open(os.path.expanduser('~/jarvis/.env')).read()
get = lambda k: re.search(r'^%s=(.*)$' % k, env, re.M).group(1).strip()
path = os.path.expanduser('~/jarvis/homeassistant/config/secrets.yaml')
lines = [l for l in open(path).read().splitlines() if not l.startswith(('actron_username:', 'actron_password:'))]
lines += ['actron_username: ' + json.dumps(get('ACTRON_USERNAME')), 'actron_password: ' + json.dumps(get('ACTRON_PASSWORD'))]
open(path, 'w').write('\n'.join(lines) + '\n')
print('secrets.yaml updated (actron_username, actron_password)')
