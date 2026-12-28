// The Android emulator as the fresh-install check drives it: adb for real taps, typing, pictures and logs, and
// `uiautomator` for what is on screen (Android's accessibility tree). Nothing taps by calling the app's code.
//
// From mousse-client ci/groups-report 621f4a60 (scripts/groups-report/phone.mjs): nodesOf, Phone.run/shell/pid/look/
// screen/picture/find/tap/start/close/crashes. Left out: the WebView's debug socket, which this check never uses. Added:
// typing into a named field, the app's own files read with run-as (a debug build's), and a clean install.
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

export class Phone {
  constructor({ out, adb = 'adb', apk }) {
    this.out = out
    this.adb = adb
    this.apk = apk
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
   * Another app's "isn't responding" dialog on a freshly booted emulator (Pixel Launcher, System UI): waited for, as a
   * person would, with its Wait button. The app's own is no such thing: it fails, as an app that hangs.
   */
  async waitOutOthers() {
    for (let i = 0; i < 20; i++) {
      const nodes = await this.screen().catch((error) => { if (gone(error)) throw error; return [] })
      const dialog = nodes.find((node) => /isn.t responding$/.test(node.name))
      if (!dialog) return
      if (/Mousse/i.test(dialog.name)) throw new Error(`the app hangs: "${dialog.name}"`)
      this.waited = [...(this.waited ?? []), dialog.name]
      const wait = nodes.find((node) => node.name === 'Wait' && node.enabled)
      if (wait) await this.shell(`input tap ${wait.x} ${wait.y}`)
      await sleep(2000)
    }
  }

  /** A picture of the screen, and the screen's contents beside it as text. */
  async picture(name, about = '') {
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

  async start() {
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

  /** A command run as the app (a debug build allows it), inside its own folder. */
  asApp(command, options) { return this.shell(`run-as ${APP} sh -c '${command}'`, options) }

  async crashes() {
    const crash = await this.run(['logcat', '-d', '-b', 'crash']).catch(() => '')
    const fatal = (await this.run(['logcat', '-d']).catch(() => '')).split('\n').filter((line) => /FATAL EXCEPTION|ANR in|Fatal signal/.test(line) && line.includes(APP))
    return [...crash.split('\n').filter((line) => line.includes(APP)), ...fatal]
  }
}
