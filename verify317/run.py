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
def png(): return b'' if HOST_ONLY else subprocess.run(['adb', 'exec-out', 'screencap', '-p'], capture_output=True, timeout=60).stdout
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
RELAY = '100.100.0.1'  # The phone takes no relay on a private network from another computer.
RELAY_ENV = {**os.environ, 'MOUSSE_RELAY_STATE': '/tmp/relay'}
ENV = {**os.environ, 'MOUSSE_HOME': HOME, 'APPIMAGE_EXTRACT_AND_RUN': '1', 'ELECTRON_DISABLE_SANDBOX': '1',
       'MOUSSE_NET_QUIC': '0'}
ADVERTS = ('OUTPUT', '-o', 'wifi0', '-p', 'udp', '--dport', '5353', '-j', 'DROP')
SCREENLESS = ['--ozone-platform=headless', '--disable-gpu', '--password-store=gnome-libsecret']
RUNNING = {}
HOST_ONLY = os.environ.get('MODE') == 'host'
def service(on):
    if on:
        RUNNING['mousse'] = subprocess.Popen(['bin/squashfs-root/AppRun', '--no-sandbox', '--cli', *SCREENLESS, 'service', 'run', '--home', HOME], env=ENV, stdout=open('evidence/service.txt', 'a'), stderr=subprocess.STDOUT, start_new_session=True)
        until('the service answers', lambda: peer('netEngine.status'), 90)
    else:
        subprocess.run(['bin/squashfs-root/AppRun', '--no-sandbox', '--cli', *SCREENLESS, 'service', 'stop', '--home', HOME], env=ENV, capture_output=True, timeout=60)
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
        i = self.info(); return f"{i.get('path')}/{i.get('directKind') or i.get('relayKind') or ''}" if i.get('kind') == 'connected' and i.get('path') else i.get('kind')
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
        for name in ('Pair with a code instead', 'Pair a computer'):
            b = page.get_by_text(name, exact=True)
            if b.count(): b.first.click(); page.wait_for_timeout(1500)
            if page.get_by_role('button', name='Paste link').count(): break
    page.get_by_role('button', name='Paste link').click(); page.get_by_label('Pairing link').fill(link); page.get_by_role('button', name='Continue').click()
    match = page.get_by_role('button', name='The IDs match, pair'); match.wait_for(); open('evidence/pairing.png', 'wb').write(png()); match.click()
    ask = until('the computer is asked', lambda: peer('netEngine.status').get('approvals'), 60)[0]
    peer('netEngine.approve', request=ask['request'], yes=True)
    until('paired', lambda: peer('netEngine.status').get('devices'), 60)
    phone.id = until('the phone knows it', lambda: next(iter(ids(phone)), None), 30)
def settle(phone):
    for n in range(3):
        try: phone.page.wait_for_timeout(5000); return pair(phone)
        except Exception as e:
            if n == 2: raise
            log('again:', repr(e)[:200]); log('screen:', phone.text()[:200].replace('\n', ' | ') if 'closed' not in repr(e) else 'the page went'); time.sleep(5); phone.open()
def ids(phone):
    got = phone.call('listComputers'); rows = got.get('computers') or got.get('peers') or []
    if not rows: log('computers', json.dumps(got)[:300])
    return [r.get('identity') or r.get('id') for r in rows]

def bench():
    if not HOST_ONLY:
        wifi = until('a Wi-Fi address', lambda: re.search(r'inet (192\.168\.77\.\d+)', adb('shell', 'ip -4 -o addr')), 60).group(1)
        log('phone on the virtual Wi-Fi at', wifi); log(adb('shell', 'ping -c 2 -W 2 ' + LAN, ok=False).splitlines()[-2:])
    link = re.search(r'mousse-relay://\S+', sh('bin/mousse-relay', 'init', '--public', f'{RELAY}:7443', env=RELAY_ENV)).group(0)
    RUNNING['relay'] = subprocess.Popen(['bin/mousse-relay', 'run', '--listen', '0.0.0.0:7443'], env=RELAY_ENV, stdout=open('evidence/relay.txt', 'w'), stderr=subprocess.STDOUT)
    service(True); peer('netEngine.enable'); until('networking on', lambda: peer('netEngine.status').get('on'), 60)
    s = peer('netEngine.status'); log({k: s.get(k) for k in ('on', 'enabled', 'helper', 'paused', 'routes')})
    until('the routes are set', lambda: peer('netEngine.routes.config', lan=True, tailnet=False), 45); until('the relay is added', lambda: peer('netEngine.relay.enroll', link=link), 45)
    s = until('a LAN route', lambda: (lambda s: s if any(LAN in r for r in s.get('routes') or []) else None)(peer('netEngine.status')), 60)
    log('ways:', json.dumps(peer('netEngine.routes.available'))[:300]); time.sleep(3)
    log('computer reachable at', s.get('routes')); log('status keys', sorted(s))
    port = int(re.search(r':(\d+)', next(r for r in s['routes'] if LAN in r)).group(1))
    # Off Wi-Fi the emulator's mobile data ends on this machine: keep it from reaching the computer without the relay.
    ipt(True, 'INPUT', '-i', 'lo', '-p', 'tcp', '-d', ETH, '--dport', str(port), '-j', 'REJECT'); ipt(True, 'INPUT', '-i', 'lo', '-p', 'tcp', '-d', '172.17.0.1', '--dport', str(port), '-j', 'REJECT'); ipt(True, 'INPUT', '-i', 'lo', '-p', 'tcp', '-d', LAN, '--dport', str(port), '-j', 'REJECT')
    return port

def dials(port):
    """Tries at the computer's LAN address that came over mobile data."""
    out = sh('sudo', 'iptables', '-nvxL', 'INPUT'); return sum(int(l.split()[0]) for l in out.splitlines() if LAN in l and str(port) in l)
def answers(on, port):
    for rule in (('INPUT', '-i', 'wifi0', '-p', 'tcp', '--dport', str(port), '-j', 'REJECT', '--reject-with', 'tcp-reset'),): ipt(not on, *rule)
def shot(name): open(f'evidence/{BUILD}-{name}.png', 'wb').write(png())
def speed(phone, name):
    """What Connection and speed says, read by a person's taps, once per build."""
    page = phone.page
    try:
        for label in ('Settings', 'Devices'):
            b = page.get_by_role('button', name=label, exact=True)
            if b.count(): b.first.click(); page.wait_for_timeout(1200)
        for t in ('Online ·', 'Connection and speed'):
            b = page.get_by_text(t)
            if b.count(): b.first.click(); page.wait_for_timeout(2500)
        log('screen says:', phone.text()[:500].replace('\n', ' | '))
    except Exception as e: log('screen', repr(e)[:200])
    shot(name)
def result(name, got, **more): RESULTS.append({'build': BUILD, 'case': name, 'seconds': got[0], 'paths': got[1], **more}); log('RESULT', json.dumps(RESULTS[-1]))
RESULTS = []; BUILD = ''

def cases(phone, port):
    # 1. The advert is missed at first: how long until the phone finds the computer beside it?
    for n in range(3):
        ipt(True, *ADVERTS)
        try:
            phone.open(); relay = phone.wait('relay', 60); time.sleep(8); held = phone.path()
        finally: ipt(False, *ADVERTS)
        result('found after a missed advert', phone.wait('direct', 100), startedOn=held, relayAfter=relay[0], n=n)
    speed(phone, 'direct')
    # 2. The link drops and no advert is heard: does the phone go back to the address that worked?
    phone.open(); phone.wait('direct', 100); time.sleep(70); before = phone.path(); ipt(True, *ADVERTS)
    try:
        answers(False, port); gone = phone.wait('relay', 90); answers(True, port)
        result('back on the Wi-Fi after a drop, adverts unheard', phone.wait('direct', 55), before=before, relayAfter=gone[0], relay=gone[1])
    finally: ipt(False, *ADVERTS)
    # 3. Wi-Fi off and on.
    log('on', phone.wait('direct', 100)); tries = dials(port); adb('shell', 'svc wifi disable')
    off = phone.wait('relay', 90); time.sleep(20); still = phone.path(); shot('wifi-off')
    result('relay after Wi-Fi off', off, twentySecondsLater=still, triesAtTheOldAddress=dials(port) - tries)
    adb('shell', 'svc wifi enable'); result('direct after Wi-Fi on', phone.wait('direct', 100))

def main():
    global BUILD
    port = bench()
    if HOST_ONLY:
        log(sh('bash', '-c', 'for i in /sys/class/net/*; do echo $(basename $i) $(cat $i/operstate) $(cat $i/flags); done; ip -br addr; sudo ss -lunp | grep 5353; sudo iptables -S INPUT; ls /tmp/peer; env | grep -i mdns', ok=False))
        time.sleep(5); log('a client on the Wi-Fi asks:', sh('sudo', 'ip', 'netns', 'exec', 'phone', 'python3', 'verify317/ask.py', ok=False))
        log(sh('bash', '-c', 'sudo tcpdump -nn -e -r /tmp/any.pcap 2>/dev/null | cut -c1-230 | grep -v "10.1.0.*mdns.*_microsoft" | head -40', ok=False))
        made = peer('netEngine.invite', way='relay'); log('invite', {k: str(v)[:60] for k, v in made.items()})
        s = peer('netEngine.status'); log(json.dumps({k: s[k] for k in s if k not in ('identity',)})[:3000]); return
    adb('shell', 'svc data enable')
    for BUILD in [l.split()[0] for l in open('verify317/apps.txt') if l.split()[0] == os.environ['MODE']]:
        log('=====', BUILD); apk = next(os.path.join(d, f) for d, _, fs in os.walk('apk/' + BUILD) for f in fs)
        time.sleep(45)  # Android's own first-start work: it restarts the web page's engine once.
        adb('uninstall', APP, ok=False); adb('install', apk); phone = Phone(); phone.open()
        page = phone.page; settle(phone); result('first direct path after pairing over the relay', phone.wait('direct', 90)); log(json.dumps(phone.info())[:500])
        log('ways saved on the phone:', json.dumps(phone.call('reaches', identity=phone.id))[:400]); cases(phone, port); phone.pw.stop()
    json.dump(RESULTS, open('evidence/results.json', 'w'), indent=1)
try: main()
except BaseException as e:
    log('FAILED', repr(e)[:1500]); open('evidence/failed.png', 'wb').write(png()); raise
finally:
    open('evidence/helper.txt', 'w').write('\n'.join(helper_log()))
    for p in RUNNING.values():
        try: os.killpg(p.pid, 9) if p is RUNNING.get('mousse') else p.kill()
        except Exception: pass
