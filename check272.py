import time, socket, threading, subprocess, secrets, base64, cbor2
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from playwright.sync_api import sync_playwright
from PIL import Image
from io import BytesIO
frames=[]
def screenshot():
    return subprocess.check_output(['adb','exec-out','screencap','-p'],timeout=20)
def capture(page):
    image=Image.open(BytesIO(screenshot()))
    image.thumbnail((420,800))
    frames.append(image.convert("RGB"))
events=[]
def listen(port):
    s=socket.create_server(('127.0.0.1',port))
    def run():
        with s.accept()[0] as conn:
            conn.settimeout(5)
            data=conn.recv(4096)
            events.append((port,data[:3].hex()))
            print(events,flush=True)
    threading.Thread(target=run,daemon=True).start()
listen(19301)
listen(19302)
key=ec.generate_private_key(ec.SECP256R1()).public_key().public_bytes(Encoding.X962,PublicFormat.UncompressedPoint)
suffix=('/'+'A'*43)*2
routes=['relay://127.0.0.1:19301'+suffix,'relay+wss://localhost:19302/relay-a'+suffix]
ticket=cbor2.dumps({1:1,2:2,3:key,4:secrets.token_bytes(16),5:secrets.token_bytes(16),6:int(time.time())+300,7:routes},canonical=True)
link='mousse://pair#'+base64.urlsafe_b64encode(ticket).decode().rstrip('=')
pid=subprocess.check_output(['adb','shell','pidof','com.ryspa.mousse.client'],text=True).strip()
subprocess.check_call(['adb','forward','tcp:9222','localabstract:webview_devtools_remote_'+pid])
with sync_playwright() as pw:
    browser=pw.chromium.connect_over_cdp('http://127.0.0.1:9222',timeout=10000,no_defaults=True)
    page=browser.contexts[0].pages[0]
    page.set_default_timeout(30000)
    def tap(label):
        page.get_by_text(label,exact=True).first.click()
        page.wait_for_timeout(1000)
        capture(page)
        print(label,events,flush=True)
        print(page.locator('body').inner_text()[:300],flush=True)
    print(page.locator('body').inner_text()[:400])
    capture(page)
    tap('Pair with a code instead')
    tap('Paste link')
    page.get_by_label('Pairing link').fill(link)
    tap('Continue')
    page.get_by_label('Pairing code').fill('123456')
    open('evidence/before.png','wb').write(screenshot())
    page.get_by_role('button',name='Pair',exact=True).click()
    for _ in range(5):
        page.wait_for_timeout(1000)
        capture(page)
    frames[0].save("evidence/flow.gif",save_all=True,append_images=frames[1:],duration=1000,loop=0)
    print(page.locator('body').inner_text()[:400])
    open('evidence/after.png','wb').write(screenshot())
    assert [p for p,d in events]==[19301,19302] and events[1][1].startswith('1603')
