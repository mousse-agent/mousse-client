// From ci/groups-report (scripts/groups-report/phone.mjs) via ci/voice-opening-live, unchanged but for this line: the Android emulator as a
// driver sees it. adb for real taps, pictures and logs, `uiautomator` for what is on screen, and the WebView's own debug
// socket (a debug APK has one) to read the page. A tap is `adb shell input tap` at a place on screen.
import { execFile } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)
export const APP = 'com.ryspa.mousse.client'
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** The nodes of a `uiautomator dump`: what each says, its kind, whether it is enabled, and its centre on screen. */
export function nodesOf(xml) {
  const nodes = []
  const attr = (tag, name) => tag.match(new RegExp(` ${name}="([^"]*)"`))?.[1] ?? ''
  const unescape = (text) => text.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#10;/g, '\n').replace(/&amp;/g, '&')
  for (const [tag] of xml.matchAll(/<node [^>]*>/g)) {
    const bounds = attr(tag, 'bounds').match(/\[(\d+),(\d+)\]\[(\d+),(\d+)\]/)
    if (!bounds) continue
    const [x1, y1, x2, y2] = bounds.slice(1).map(Number)
    const text = unescape(attr(tag, 'text')), desc = unescape(attr(tag, 'content-desc'))
    nodes.push({
      name: text || desc, text, desc, kind: attr(tag, 'class').split('.').pop(), enabled: attr(tag, 'enabled') === 'true',
      x: Math.round((x1 + x2) / 2), y: Math.round((y1 + y2) / 2), width: x2 - x1, height: y2 - y1,
    })
  }
  return nodes
}

export class Phone {
  constructor({ out, adb = 'adb', log = console.log }) {
    this.out = out
    this.adb = adb
    this.log = log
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
      const found = await check()
      if (found !== undefined && found !== false && found !== null) return found
      if (Date.now() >= end) {
        const name = `failed-${what.replace(/[^\w]+/g, '-').slice(0, 60)}`
        await this.picture(name).catch(() => {})
        throw new Error(`${what}: not within ${Math.round(ms / 1000)} s (see ${name}.png and ${name}.txt)`)
      }
      await sleep(every)
    }
  }

  /** What is on screen. `uiautomator` waits for the screen to be idle, so it gets longer, and one more try. */
  async screen() {
    try {
      await this.shell('uiautomator dump /sdcard/report-ui.xml > /dev/null', { timeout: 45_000 })
    } catch {
      await this.shell('uiautomator dump /sdcard/report-ui.xml > /dev/null', { timeout: 45_000 })
    }
    return nodesOf(await this.shell('cat /sdcard/report-ui.xml'))
  }

  /** A picture of the screen, and the screen's contents beside it as text. */
  async picture(name, about = '') {
    const png = await this.run(['exec-out', 'screencap', '-p'], { binary: true })
    writeFileSync(join(this.out, `${name}.png`), png)
    const nodes = await this.screen().catch(() => [])
    writeFileSync(join(this.out, `${name}.txt`), nodes.filter((node) => node.name).map((node) => `${node.kind}${node.enabled ? '' : ' (disabled)'}: ${node.name}`).join('\n') + '\n')
    this.pictures.push({ name, about })
    return nodes
  }

  /** The last enabled node named `name` (exactly, or matching a RegExp). */
  async find(name) {
    const matches = (node) => (name instanceof RegExp ? name.test(node.name) : node.name === name)
    return (await this.screen()).findLast((node) => node.enabled && matches(node))
  }

  async tap(name, ms = 20_000) {
    const node = await this.look(`"${name}" is on screen`, ms, () => this.find(name))
    await this.shell(`input tap ${node.x} ${node.y}`)
    return node
  }

  async start() {
    await this.shell(`monkey -p ${APP} -c android.intent.category.LAUNCHER 1 > /dev/null`)
    return this.look('the app is running', 30_000, () => this.pid())
  }

  async close() {
    await this.shell(`am force-stop ${APP}`)
    await this.look('the app has ended', 15_000, async () => (await this.pid()) === undefined)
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

  /** The value of `expression` in the page, awaited. */
  async evaluate(expression) {
    const { result, exceptionDetails } = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (exceptionDetails) throw new Error(`in the page: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`)
    return result.value
  }

  close() { try { this.socket.close() } catch { /* gone already */ } }
}
