// TEST ONLY (ci/waiting-sound-check): copied unchanged from ci/chat-scroll-check scripts/groups-fresh-live/phone.mjs.
// The Android emulator as the fresh-install check drives it: adb for real taps, typing, pictures and logs, and
// `uiautomator` for what is on screen (Android's accessibility tree). Nothing taps by calling the app's code.
//
// From mousse-client ci/groups-report 621f4a60 (scripts/groups-report/phone.mjs): nodesOf, Phone.run/shell/pid/look/
// screen/picture/find/tap/start/close/crashes, page and Devtools. Added:
// typing into a named field, the app's own files read with run-as (a debug build's), and a clean install. The WebView's
// debug socket (page and Devtools, also from 621f4a60) is used only to put a link in as a paste would and read the field's
// value back: a debug build has it, a release build does not.
import { execFile } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)
export const APP = 'com.ryspa.mousse.client'
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
/** The emulator itself is gone, not just a screen that can't be read now. */
export const gone = (error) => /no devices\/emulators found|device offline|error: closed|device '.*' not found/.test(String(error?.message ?? error))

/** The nodes of a `uiautomator dump`: what each says, its kind, whether it is enabled, and its centre on screen. */
export function nodesOf(xml) {
  const nodes = []
  const attr = (tag, name) => tag.match(new RegExp(` ${name}="([^"]*)"`))?.[1] ?? ''
  const unescape = (text) => text.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#10;/g, '\n').replace(/&amp;/g, '&')
  for (const [tag] of xml.matchAll(/<node [^>]*>/g)) {
    const bounds = attr(tag, 'bounds').match(/\[(\d+),(\d+)\]\[(\d+),(\d+)\]/)
    if (!bounds) continue
    const [x1, y1, x2, y2] = bounds.slice(1).map(Number)
    const text = unescape(attr(tag, 'text')), desc = unescape(attr(tag, 'content-desc')), hint = unescape(attr(tag, 'hint'))
    nodes.push({
      name: text || desc, text, desc, hint, kind: attr(tag, 'class').split('.').pop(), enabled: attr(tag, 'enabled') === 'true',
      x: Math.round((x1 + x2) / 2), y: Math.round((y1 + y2) / 2), width: x2 - x1, height: y2 - y1,
    })
  }
  return nodes
}

/** System apps whose "isn't responding" dialog on a fresh emulator is waited out and closed: nothing else's. */
/** The packages behind SYSTEM_DIALOGS: their hang on a fresh emulator is harmless to the check. */
const SYSTEM_APPS = ['com.google.android.apps.nexuslauncher', 'com.android.systemui']
const SYSTEM_DIALOGS = /^(Pixel Launcher|System UI) isn.t responding$/

export class Phone {
  /** `root`: the app's files are read as root (`adb root` on a google_apis image), for a build that is not debuggable. */
  constructor({ out, adb = 'adb', apk, root = false }) {
    this.out = out
    this.adb = adb
    this.apk = apk
    this.root = root
    this.pictures = []
  }

  /** Every adb call is bounded: one that does not return in `timeout` ms is killed and fails. */
  async run(args, { binary = false, timeout = 30_000 } = {}) {
    const { stdout } = await run(this.adb, args, { encoding: binary ? 'buffer' : 'utf8', maxBuffer: 64 * 1024 * 1024, timeout, killSignal: 'SIGKILL' })
    return stdout
  }

  shell(command, options) { return this.run(['shell', command], options) }

  async pid() {
    const said = (await this.shell(`pidof ${APP}`).catch(() => '')).trim()
    return /^\d+$/.test(said) ? Number(said) : undefined
  }

  /** Waits until `check` gives something, or fails with `what`, keeping a picture and the screen's contents. */
  async look(what, ms, check, every = 500) {
    const end = Date.now() + ms
    for (;;) {
      await this.waitOutOthers()
      // A screen that can't be read for a moment (an app still starting) is not there yet; a lost emulator fails at once.
      const found = await check().catch((error) => { if (gone(error) || Date.now() >= end) throw error })
      if (found !== undefined && found !== false && found !== null) return found
      if (Date.now() >= end) {
        const name = `failed-${what.replace(/[^\w]+/g, '-').slice(0, 60)}`
        await this.picture(name).catch(() => {})
        // An app that is gone is said as such, in this step: its crash, not the wait that ran out.
        const crashed = await this.crashed().catch(() => undefined)
        if (crashed) throw new Error(`the app crashed: ${crashed} (while waiting for ${what}; see ${name}.png and logcat)`)
        throw new Error(`${what}: not within ${Math.round(ms / 1000)} s (see ${name}.png and ${name}.txt)`)
      }
      await sleep(every)
    }
  }

  /**
   * What is on screen. `uiautomator` waits for the screen to be idle and may find no window at all while an app starts
   * (it then writes no file): three tries, each from an empty file, before it fails and says what uiautomator said.
   */
  async screen() {
    let said = ''
    for (let i = 0; i < 3; i++) {
      await this.shell('rm -f /sdcard/fresh-ui.xml').catch(() => {})
      said = await this.shell('uiautomator dump /sdcard/fresh-ui.xml 2>&1', { timeout: 45_000 }).catch((error) => { if (gone(error)) throw error; return String(error.message) })
      const xml = await this.shell('cat /sdcard/fresh-ui.xml 2>/dev/null; true')
      if (xml.includes('<hierarchy')) return nodesOf(xml)
      await sleep(1000)
    }
    throw new Error(`the screen could not be read: ${said.trim().slice(0, 200)}`)
  }

  /**
   * An "isn't responding" dialog of a system app named here, on a freshly booted emulator (Pixel Launcher, System UI):
   * waited for, as a person would, then closed. Any other app's, the app's own above all, fails: it is a hang, or not
   * known to be harmless.
   */
  async waitOutOthers() {
    await this.noOtherHangs()
    for (let i = 0; i < 20; i++) {
      const nodes = await this.screen().catch((error) => { if (gone(error)) throw error; return [] })
      const dialog = nodes.find((node) => /isn.t responding$/.test(node.name))
      if (!dialog) return
      if (/Mousse/i.test(dialog.name)) throw new Error(`the app hangs: "${dialog.name}"`)
      if (!SYSTEM_DIALOGS.test(dialog.name)) throw new Error(`an app not known to be harmless hangs: "${dialog.name}"`)
      this.waited = [...(this.waited ?? []), dialog.name]
      // Wait three times; a dialog still there then (a launcher frozen at boot) is closed, and Android starts it anew.
      const press = nodes.find((node) => node.name === (i < 3 ? 'Wait' : 'Close app') && node.enabled)
      if (press) await this.shell(`input tap ${press.x} ${press.y}`)
      // Still there after three closes (the launcher froze again at once): only the Pixel Launcher is stopped, and the
      // app brought to the front again by its package. Nothing else is ever stopped.
      if (i >= 6 && /^Pixel Launcher /.test(dialog.name)) {
        await this.shell('am force-stop com.google.android.apps.nexuslauncher').catch(() => {})
        await this.shell(`monkey -p ${APP} -c android.intent.category.LAUNCHER 1 > /dev/null`).catch(() => {})
      }
      await sleep(2000)
    }
  }

  /**
   * A hang is read from the system's own log, not only from its dialog: system error dialogs are hidden on these runners
   * (`quietSystemDialogs`), as a launcher that froze at boot kept covering the app. The app's own "ANR in" fails as a
   * hang, and so does any app's not named in SYSTEM_APPS; those named are only counted.
   */
  async noOtherHangs() {
    const log = await this.shell('logcat -d -s ActivityManager:E 2>/dev/null | grep "ANR in " ; true').catch(() => '')
    for (const [, app] of log.matchAll(/ANR in (\S+)/g)) {
      if (app === APP || app.startsWith(`${APP}:`)) throw new Error(`the app hangs: ANR in ${app}`)
      if (!SYSTEM_APPS.includes(app)) throw new Error(`an app not known to be harmless hangs: ANR in ${app}`)
      this.waited = [...new Set([...(this.waited ?? []), `${app} isn't responding (hidden)`])]
    }
  }

  /** System error dialogs hidden for the run; their hangs are still read from the log (`noOtherHangs`). */
  async quietSystemDialogs() {
    await this.shell('settings put global hide_error_dialogs 1').catch(() => {})
  }

  /** A picture of the screen, and the screen's contents beside it as text. Never of a system dialog over the app. */
  async picture(name, about = '') {
    await this.waitOutOthers()
    const png = await this.run(['exec-out', 'screencap', '-p'], { binary: true })
    writeFileSync(join(this.out, `${name}.png`), png)
    const nodes = await this.screen().catch(() => [])
    // Unnamed text fields too: a field without a name of its own is still there.
    writeFileSync(join(this.out, `${name}.txt`), nodes.filter((node) => node.name || node.kind === 'EditText').map((node) => `${node.kind}${node.enabled ? '' : ' (disabled)'}: ${node.name || '(no name)'}`).join('\n') + '\n')
    this.pictures.push({ name, about })
    return nodes
  }

  /** The last enabled node named `name` (exactly, or matching a RegExp). */
  async find(name) {
    await this.waitOutOthers()
    const matches = (node) => (name instanceof RegExp ? name.test(node.name) : node.name === name)
    return (await this.screen()).findLast((node) => node.enabled && matches(node))
  }

  async says(text) {
    return (await this.screen()).some((node) => node.name === text || node.name.includes(text))
  }

  async tap(name, ms = 20_000) {
    const node = await this.look(`"${name}" is on screen`, ms, () => this.find(name))
    await this.shell(`input tap ${node.x} ${node.y}`)
    return node
  }

  /**
   * Types `text` into the field labelled `label` (its accessibility name or hint), by real key input. Only what adb can
   * type as it is: no spaces (each is typed as %s), no quote.
   */
  async typeInto(label, text) {
    if (/['"\\]/.test(text)) throw new Error('a quote cannot be typed')
    const field = await this.look(`the field "${label}" is on screen`, 20_000, async () => this.field(label, await this.screen()))
    await this.shell(`input tap ${field.x} ${field.y}`)
    await sleep(600)
    await this.shell(`input text '${text.replace(/ /g, '%s')}'`, { timeout: 60_000 })
    await sleep(600)
  }

  /**
   * The text field labelled `label`: one that carries the label itself, or else the first text field below the visible
   * label (a WebView field with a label beside it may have no name of its own in the accessibility tree).
   */
  field(label, nodes) {
    const named = nodes.findLast((node) => node.enabled && node.kind === 'EditText' && (node.desc === label || node.hint === label || node.text === label))
    if (named) return named
    const caption = nodes.findLast((node) => node.kind !== 'EditText' && node.name === label)
    if (!caption) return undefined
    return nodes.filter((node) => node.enabled && node.kind === 'EditText' && node.y > caption.y).sort((a, b) => a.y - b.y)[0]
  }

  /**
   * The screen woken and unlocked, as a person does before opening an app: the emulator sets a screen-lock PIN at boot,
   * and its lock screen came up over the app in run 52722235036. With `pin` set, a lock that stays is answered with it.
   */
  async unlock() {
    await this.shell('input keyevent KEYCODE_WAKEUP').catch(() => {})
    await this.shell('wm dismiss-keyguard').catch(() => {})
    await sleep(1000)
    const locked = async () => /isKeyguardShowing=true|mShowingLockscreen=true|mDreamingLockscreen=true/.test(
      await this.shell('dumpsys window policy 2>/dev/null; dumpsys window 2>/dev/null | grep -i lockscreen').catch(() => ''))
    if (!(await locked()) || !this.pin) return
    await this.shell('input swipe 540 1800 540 600 300').catch(() => {})
    await sleep(1000)
    await this.shell(`input text ${this.pin}`)
    await this.shell('input keyevent 66')
    await sleep(2000)
  }

  async start() {
    await this.quietSystemDialogs()
    await this.unlock()
    await this.shell(`monkey -p ${APP} -c android.intent.category.LAUNCHER 1 > /dev/null`)
    return this.look('the app is running', 30_000, () => this.pid())
  }

  async close() {
    await this.shell(`am force-stop ${APP}`)
    await this.look('the app has ended', 15_000, async () => (await this.pid()) === undefined)
  }

  /** The app installed anew from the APK under test, with nothing kept from before. */
  async freshInstall() {
    await this.run(['uninstall', APP], { timeout: 60_000 }).catch(() => {})
    await this.run(['install', this.apk], { timeout: 180_000 })
  }

  /** A command run in the app's own folder: as the app (run-as, a debug build's) or as root (adb root). */
  asApp(command, options) {
    return this.root ? this.shell(`sh -c 'cd /data/data/${APP} && ${command}'`, options) : this.shell(`run-as ${APP} sh -c '${command}'`, options)
  }

  /** One of the app's files, by its path in the app's folder, as bytes. */
  appFile(path) {
    return this.run(['exec-out', this.root ? `cat /data/data/${APP}/${path}` : `run-as ${APP} cat ${path}`], { binary: true })
  }

  /**
   * Types `text` into the field labelled `label` by key input, a few characters at a time: adb's key input lost all but
   * the first 44 characters of a 256-character link typed at once. Gives what the field shows afterwards.
   */
  async typeInPieces(label, text, size = 16) {
    if (/['"\\ ]/.test(text)) throw new Error('only text without spaces or quotes is typed in pieces')
    const field = await this.look(`the field "${label}"`, 20_000, async () => this.field(label, await this.screen()))
    await this.shell(`input tap ${field.x} ${field.y}`)
    await sleep(600)
    for (let at = 0; at < text.length; at += size) {
      await this.shell(`input text '${text.slice(at, at + size)}'`)
      await sleep(250)
    }
    await sleep(800)
    return this.field(label, await this.screen())?.text ?? null
  }

  /** The page in the app's WebView, over its debug socket (a debug build's). */
  async page() {
    const pid = await this.look('the app is running', 30_000, () => this.pid())
    const socket = await this.look('the WebView has a debug socket', 60_000, async () => {
      const unix = await this.shell('cat /proc/net/unix').catch(() => '')
      return unix.match(new RegExp(`@(webview_devtools_remote_${pid})\\b`))?.[1]
    })
    await this.run(['forward', '--remove-all'])
    await this.run(['forward', 'tcp:9333', `localabstract:${socket}`])
    const target = await this.look('the page is listed on the debug socket', 30_000, async () => {
      const list = await fetch('http://127.0.0.1:9333/json', { signal: AbortSignal.timeout(5000) }).then((response) => response.json()).catch(() => [])
      return list.find((one) => one.type === 'page' && one.webSocketDebuggerUrl)
    })
    return Devtools.open(target.webSocketDebuggerUrl)
  }

  /** Why the app is gone, when it is not running and the log has its crash: the signal or exception, and its cause. */
  async crashed() {
    if (await this.pid()) return undefined
    const lines = await this.crashes()
    if (!lines.length) return undefined
    const log = (await this.run(['logcat', '-d']).catch(() => '')).split('\n')
    const signal = log.findLast((line) => /Fatal signal \d+/.test(line) && line.includes('mousse'))?.match(/Fatal signal .*?\)/)?.[0]
    const cause = log.findLast((line) => /F DEBUG\s+: Cause: /.test(line))?.split('Cause: ')[1]
    const exception = log.findLast((line) => /E AndroidRuntime: (java|kotlin|android)\.[\w.]+(Exception|Error)/.test(line))?.split('E AndroidRuntime: ')[1]
    return [signal, cause, exception].filter(Boolean).join('; ') || lines[0].slice(0, 200)
  }

  async crashes() {
    const crash = await this.run(['logcat', '-d', '-b', 'crash']).catch(() => '')
    const fatal = (await this.run(['logcat', '-d']).catch(() => '')).split('\n').filter((line) => /FATAL EXCEPTION|ANR in|Fatal signal/.test(line) && line.includes(APP))
    return [...crash.split('\n').filter((line) => line.includes(APP)), ...fatal]
  }
}

/** A Chrome DevTools connection: commands answered by id. */
export class Devtools {
  static open(url) {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url)
      const timer = setTimeout(() => { socket.close(); reject(new Error(`no DevTools connection to ${url} within 10 s`)) }, 10_000)
      socket.addEventListener('open', () => { clearTimeout(timer); resolve(new Devtools(socket)) }, { once: true })
      socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error(`no DevTools connection to ${url}`)) }, { once: true })
    })
  }

  constructor(socket) {
    this.socket = socket
    this.next = 0
    this.waiting = new Map()
    socket.addEventListener('message', (message) => {
      const data = JSON.parse(message.data)
      const answer = this.waiting.get(data.id)
      if (!answer) return
      this.waiting.delete(data.id)
      if (data.error) answer.reject(new Error(`${data.error.message}`))
      else answer.resolve(data.result)
    })
  }

  /** Every command is bounded: one with no answer in `ms` fails (the page may have gone with a restart). */
  send(method, params = {}, ms = 30_000) {
    const id = ++this.next
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.waiting.delete(id); reject(new Error(`${method}: no answer within ${ms / 1000} s`)) }, ms)
      this.waiting.set(id, { resolve: (value) => { clearTimeout(timer); resolve(value) }, reject: (error) => { clearTimeout(timer); reject(error) } })
      try { this.socket.send(JSON.stringify({ id, method, params })) } catch (error) { clearTimeout(timer); this.waiting.delete(id); reject(error) }
    })
  }

  /** The value of `expression` in the page, awaited, at most `ms`. */
  async evaluate(expression, ms = 30_000) {
    const { result, exceptionDetails } = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, ms)
    if (exceptionDetails) throw new Error(`in the page: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`)
    return result.value
  }

  close() { try { this.socket.close() } catch { /* gone already */ } }
}
