"""The real phone app on an Android emulator, and a real Mousse .387 service with a relay of its own, on one virtual Wi-Fi.
Real: the app, Android's network discovery, TCP, TLS, pairing, the relay, Wi-Fi off and on. Not real: the radio, the router."""
import json, os, re, subprocess, sys, time, urllib.request
from io import BytesIO
from PIL import Image
from playwright.sync_api import sync_playwright
APP, HOME, LAN = 'com.ryspa.mousse.client', '/tmp/peer', '192.168.77.1'
T0 = time.time()
def log(*a): print(f'{time.time() - T0:7.1f}', *a, flush=True)
def sh(*a, ok=True, t=120, **k):
    r = subprocess.run(a, capture_output=True, text=True, timeout=t, **k)
    if ok and r.returncode: raise RuntimeError(f'{a[:5]}: {r.stdout[-800:]} {r.stderr[-1500:]}')
    return r.stdout.strip()
def adb(*a, **k): return sh('adb', *a, **k)
def png(): return subprocess.run(['adb', 'exec-out', 'screencap', '-p'], capture_output=True, timeout=60).stdout
def peer(method, **params): return json.loads(sh('node', 'verifyPeer.cjs', HOME, method, json.dumps(params), cwd='desktop').splitlines()[-1])
def until(what, f, t=60, every=1.0):
    end = time.time() + t; last = None
    while time.time() < end:
        try:
            last = f()
            if last: return last
        except Exception as e: last = repr(e)[:600]
        time.sleep(every)
    raise RuntimeError(f'not in {t}s: {what}: {last}')
def ipt(on, *rule): sh('sudo', 'iptables', '-I' if on else '-D', *rule, ok=on)
ETH = re.search(r'src (\S+)', sh('ip', 'route', 'get', '1.1.1.1')).group(1)
ENV = {**os.environ, 'MOUSSE_RELAY_STATE': '/tmp/relay', 'MOUSSE_HOME': HOME, 'APPIMAGE_EXTRACT_AND_RUN': '1', 'ELECTRON_DISABLE_SANDBOX': '1',
       'MOUSSE_NET_QUIC': '0', 'MOUSSE_NET_ENGINE_INSECURE_FILE_KEY': '1'}
ADVERTS = ('OUTPUT', '-o', 'tap0', '-p', 'udp', '--dport', '5353', '-j', 'DROP')
RUNNING = {}
def service(on):
    if on:
        RUNNING['mousse'] = subprocess.Popen(['bin/mousse-cli', 'service', 'run', '--home', HOME], env=ENV, stdout=open('evidence/service.txt', 'a'), stderr=subprocess.STDOUT, start_new_session=True)
        until('the service answers', lambda: peer('netEngine.status'), 90)
    else:
        subprocess.run(['bin/mousse-cli', 'service', 'stop', '--home', HOME], env=ENV, capture_output=True, timeout=60)
        try: RUNNING['mousse'].wait(30)
        except subprocess.TimeoutExpired: os.killpg(RUNNING['mousse'].pid, 9)
def helper_log():
    out = sh('bash', '-c', f'find {HOME} -name helper.log | head -1 | xargs -r cat', ok=False); return out.splitlines()

class Phone:
    def __init__(self): self.pw = sync_playwright().start(); self.page = None; self.id = None
    def open(self, fresh=True):
        if fresh: adb('shell', 'am', 'force-stop', APP)
        adb('shell', 'am', 'start', '-W', '-n', APP + '/.MainActivity')
        def attach():
            pid = adb('shell', 'pidof', APP, ok=False).split()
            if not pid or f'webview_devtools_remote_{pid[0]}' not in adb('shell', 'cat /proc/net/unix'): return
            adb('forward', 'tcp:9222', 'localabstract:webview_devtools_remote_' + pid[0])
            urllib.request.urlopen('http://127.0.0.1:9222/json/version', timeout=5).read(); return True
        until('the app page', attach, 90, 0.3)
        self.page = self.pw.chromium.connect_over_cdp('http://127.0.0.1:9222', no_defaults=True).contexts[0].pages[0]; self.page.set_default_timeout(20000)
    def call(self, method, **p): return self.page.evaluate('([m, p]) => window.Capacitor.Plugins.MousseNet[m](p)', [method, p])
    def info(self): return self.call('connectionInfo', identity=self.id)
    def path(self):
        i = self.info(); return f"{i.get('path')}/{i.get('directKind') or i.get('relayKind') or ''}" if i.get('kind') == 'online' else i.get('kind')
    def wait(self, want, t):
        """Seconds until the path is `want`, and the paths seen on the way."""
        start = time.time(); seen = []
        while time.time() - start < t:
            try: p = self.path()
            except Exception as e: p = 'error ' + str(e)[:60]
            if not seen or seen[-1][1] != p: seen.append((round(time.time() - start, 1), p))
            if str(p).startswith(want): return round(time.time() - start, 1), seen
            time.sleep(0.2)
        return None, seen
    def text(self): return self.page.locator('body').inner_text()

def pair(phone):
    made = peer('netEngine.invite', way='relay'); link = made['uri']
    log('link names', re.findall(r'(\w+)://', link)[:2], 'length', len(link))
    parsed = phone.call('parsePairingInput', raw=link); log('phone reads the link as', {k: (v if len(str(v)) < 60 else '…') for k, v in parsed.items()})
    page = phone.page
    if page.get_by_role('button', name='Paste link').count() == 0:
        log('screen:', phone.text()[:300].replace('\n', ' | '))
        for name in ('Pair a computer', 'Pair', 'Settings'):
            b = page.get_by_role('button', name=name, exact=True)
            if b.count(): b.first.click(); page.wait_for_timeout(1200)
            if page.get_by_role('button', name='Paste link').count(): break
    page.get_by_role('button', name='Paste link').click(); page.get_by_label('Pairing link').fill(link); page.get_by_role('button', name='Continue').click()
    match = page.get_by_role('button', name='The IDs match, pair'); match.wait_for(); open('evidence/pairing.png', 'wb').write(png()); match.click()
    ask = until('the computer is asked', lambda: peer('netEngine.status').get('approvals'), 60)[0]
    peer('netEngine.approve', request=ask['request'], yes=True)
    until('paired', lambda: peer('netEngine.status').get('devices'), 60)
    phone.id = until('the phone knows it', lambda: next(iter(ids(phone)), None), 30)
def ids(phone):
    got = phone.call('peers') if phone.page.evaluate("() => 'peers' in window.Capacitor.Plugins.MousseNet") else {}
    log('peers', json.dumps(got)[:300]); rows = got.get('peers') or got.get('computers') or []
    return [r.get('identity') or r.get('id') for r in rows]

def bench():
    wifi = until('a Wi-Fi address', lambda: re.search(r'inet (192\.168\.77\.\d+)', adb('shell', 'ip -4 -o addr')), 60).group(1)
    log('phone on the virtual Wi-Fi at', wifi); log(adb('shell', 'ping -c 2 -W 2 ' + LAN, ok=False).splitlines()[-2:])
    link = re.search(r'mousse-relay://\S+', sh('bin/mousse-relay', 'init', '--public', f'{ETH}:7443', env=ENV)).group(0)
    RUNNING['relay'] = subprocess.Popen(['bin/mousse-relay', 'run', '--listen', '0.0.0.0:7443'], env=ENV, stdout=open('evidence/relay.txt', 'w'), stderr=subprocess.STDOUT)
    service(True); peer('netEngine.enable'); until('networking on', lambda: peer('netEngine.status').get('on'), 60)
    peer('netEngine.routes.config', lan=True, tailnet=False); peer('netEngine.relay.enroll', link=link)
    s = until('the relay is ready', lambda: (lambda s: s if s.get('relays') or s.get('ownRelays') else None)(peer('netEngine.status')), 60)
    log('computer reachable at', s.get('routes')); log('status keys', sorted(s))
    port = int(re.search(r':(\d+)', next(r for r in s['routes'] if LAN in r)).group(1))
    # Off Wi-Fi the emulator's mobile data ends on this machine: keep it from reaching the computer without the relay.
    ipt(True, 'INPUT', '-i', 'lo', '-p', 'tcp', '-d', ETH, '--dport', str(port), '-j', 'REJECT'); ipt(True, 'INPUT', '-i', 'lo', '-p', 'tcp', '-d', LAN, '--dport', str(port), '-j', 'REJECT')
    return port

def main():
    port = bench(); name = sys.argv[1] if len(sys.argv) > 1 else 'main'
    adb('install', '-r', next(os.path.join(d, f) for d, _, fs in os.walk('apk/' + name) for f in fs)); phone = Phone(); phone.open()
    page = phone.page; page.wait_for_timeout(5000); log('plugin methods', page.evaluate('() => Object.keys(window.Capacitor.Plugins.MousseNet).join(" ")')[:900])
    log('header methods', page.evaluate("() => (window.Capacitor.PluginHeaders||[]).find(p=>p.name==='MousseNet')?.methods.map(m=>m.name).join(' ')"))
    pair(phone); log('paired; first direct path:', phone.wait('direct', 60)); log(json.dumps(phone.info())[:600])
    open('evidence/paired.png', 'wb').write(png())
try: main()
except BaseException as e:
    log('FAILED', repr(e)[:1500]); open('evidence/failed.png', 'wb').write(png()); raise
finally:
    open('evidence/helper.txt', 'w').write('\n'.join(helper_log()))
    for p in RUNNING.values():
        try: os.killpg(p.pid, 9) if p is RUNNING.get('mousse') else p.kill()
        except Exception: pass
