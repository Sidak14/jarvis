"""Adds the Actron Connect device to Home Assistant, using ACTRON_HOST / ACTRON_USERNAME / ACTRON_PASSWORD
from ~/jarvis/.env. Run after install.sh and a Home Assistant restart. Skips if it is already added.
Usage: python3 -I add_entry.py"""
import json, os, re, sys, urllib.request

env = open(os.path.expanduser('~/jarvis/.env')).read()
def get(k):
    m = re.search(r'^%s=(.*)$' % k, env, re.M)
    if not m:
        sys.exit('missing %s in ~/jarvis/.env' % k)
    return m.group(1).strip()

tok, base = get('HA_TOKEN'), get('HA_URL')
def call(method, path, body=None):
    r = urllib.request.Request(base + path, method=method, data=None if body is None else json.dumps(body).encode(),
                               headers={'Authorization': 'Bearer ' + tok, 'Content-Type': 'application/json'})
    with urllib.request.urlopen(r, timeout=180) as s:
        return json.load(s)

if any(e['domain'] == 'actron_connect' for e in call('GET', '/api/config/config_entries/entry')):
    sys.exit('already added')
flow = call('POST', '/api/config/config_entries/flow', {'handler': 'actron_connect'})
res = call('POST', '/api/config/config_entries/flow/' + flow['flow_id'],
           {'host': get('ACTRON_HOST'), 'username': get('ACTRON_USERNAME'), 'password': get('ACTRON_PASSWORD')})
print(res.get('type'), res.get('title'), res.get('errors') or '')
