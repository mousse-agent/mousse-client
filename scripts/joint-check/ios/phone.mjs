// The real iOS simulator app, used through its screen, for the joint phone + computer check. It has the methods of the
// desktop bench's Android `Phone` (mousse `scripts/groups-bench/phone.mjs`) as far as the joint steps need them, and
// its `screen()` gives the same `{ name, kind, enabled, x, y }` nodes, so the bench's screen helpers read it unchanged.
//
// Apple's own tools only: `xcrun simctl` for the simulator and the app, and the XCUITest runner in ./XcuiDriver (built
// once with `xcodebuild build-for-testing`) to read the accessibility tree, WKWebView's included, and to tap and type.
//
// What is simulated here, and so is no evidence of the real thing:
// - Device keys. On the simulator the app keeps its Groups device keys as software P-256 keys in files
//   (`MousseGroupsKeys`, `#if targetEnvironment(simulator)` in ios/App/App/MousseGroupsPlugin.swift), so `makeKey` makes
//   one here and `provision` writes it there. A real phone makes them in the Secure Enclave and never lets them out.
// - Secure storage is the simulator's keychain: real Keychain calls, but no hardware behind them.
// - Biometrics. A fresh simulator has no passcode and no Face ID enrolled, so the app's own system check
//   (`MousseConsent.ask`) lets every change through without a prompt. The bot add of the joint check never asks it: the
//   person confirms on the computer.
import { spawn as spawnChild, execFile } from 'node:child_process'
import { generateKeyPairSync } from 'node:crypto'
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { appPid, crashReports, deviceState, fieldOf, pickDeviceType, pickRuntime, readTree, tcpPeers } from './parse.mjs'

export const APP = 'com.ryspa.mousse.client'
const DRIVER_PORT = 22087

export class Missing extends Error {}
export class Failed extends Error {}
/** Thrown from a check to end the wait at once: what it waits for will not come. */
export class Stop extends Failed {}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** Asks `check` until it gives something, for at most `ms`. Throws `Failed` naming `what` after that. */
export async function until(what, ms, check, every = 500) {
  const end = Date.now() + ms
  let last
  for (;;) {
    try {
      const found = await check()
      if (found !== undefined && found !== false && found !== null) return found
    } catch (error) {
      if (error instanceof Stop) throw error
      last = error
    }
    if (Date.now() >= end) throw new Failed(`${what}: not within ${Math.round(ms / 1000)} s${last ? ` (${last.message ?? last})` : ''}`)
    await sleep(every)
  }
}

function run(command, args, { timeout = 60_000, input, encoding = 'utf8', env } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(command, args, { timeout, encoding, maxBuffer: 64 << 20, env: env ?? process.env }, (error, stdout, stderr) => {
      if (error) reject(Object.assign(new Failed(`${command} ${args.join(' ')}: ${String(stderr || error.message).trim()}`), { stdout, stderr }))
      else resolve(stdout)
    })
    if (input !== undefined) child.stdin.end(input)
  })
}

export class IosPhone {
  device = 'phone'
  called = 'The phone (iOS simulator)'
  seenBy = 'phone screen (iOS accessibility tree)'
  /**
   * What the app's own system check is here: a fresh simulator has no passcode, so `MousseConsent.ask` approves with no
   * prompt (`passcodeNotSet`, ios/App/App/MousseGroupsPlugin.swift:47). Reports print it; no OK here proves a prompt.
   */
  confirmation = 'none'

  /**
   * `xctestrun`: the `.xctestrun` file that `xcodebuild build-for-testing` wrote for ./XcuiDriver. `tools`: what reaches
   * the Mac, for tests to replace (`run`, `spawn`, `fetch`, `files`, `every`), and `proxy`, the fault proxy between the
   * phone and its computer, without which `disconnect` can't be done: the simulator shares the Mac's own loopback.
   */
  constructor({ run: id, home, log = () => {}, xctestrun, driverPort = DRIVER_PORT, app = APP, tools = {}, waits = {} }) {
    Object.assign(this, { id: 'groups-joint-' + id, home, log, xctestrun, driverPort, app })
    /** How long each kind of wait lasts, in ms. Tests make them short. */
    this.waits = { driver: 240_000, field: 20_000, focus: 10_000, typed: 10_000, ended: 15_000, pairing: 60_000, paired: 90_000, ...waits }
    this.tools = {
      run, spawn: spawnChild, fetch: globalThis.fetch,
      files: { mkdir, readFile, readdir, stat, writeFile },
      reports: join(homedir(), 'Library/Logs/DiagnosticReports'),
      every: 500,
      ...tools,
    }
    /** Device keys made by `makeKey`, by alias: `{ privateRaw, publicKey }`. Software keys: see the top of this file. */
    this.keys = new Map()
  }

  simctl(args, options) { return this.tools.run('xcrun', ['simctl', ...args], options) }

  /** A fresh simulator of this run, booted, with the driver up. */
  async start() {
    this.began = new Date()
    const runtimes = await this.simctl(['list', 'runtimes', '-j'])
    const runtime = pickRuntime(runtimes)
    const type = pickDeviceType(await this.simctl(['list', 'devicetypes', '-j']), runtimes)
    this.udid = (await this.simctl(['create', this.id, type, runtime])).trim()
    this.log(`simulator ${this.id} (${type}, ${runtime}): ${this.udid}`)
    await this.simctl(['boot', this.udid])
    await this.simctl(['bootstatus', this.udid, '-b'], { timeout: 300_000 })
    // Fewer animations: XCUITest waits for the app to be still before each step. Best effort; the app works without it.
    await this.simctl(['spawn', this.udid, 'defaults', 'write', 'com.apple.Accessibility', 'ReduceMotionEnabled', '-bool', 'true']).catch(() => {})
    await this.startDriver()
  }

  async startDriver() {
    if (!this.xctestrun) throw new Missing('no .xctestrun for the XCUITest driver: build scripts/joint-check/ios/XcuiDriver with build-for-testing first')
    const env = { ...process.env, TEST_RUNNER_XCUI_DRIVER_PORT: String(this.driverPort) }
    this.driverProcess = this.tools.spawn('xcodebuild', ['test-without-building', '-xctestrun', this.xctestrun, '-destination', `id=${this.udid}`], { env, stdio: 'ignore' })
    await until('the XCUITest driver answers', this.waits.driver, async () => (await this.driver('/status')).ok, Math.min(1000, this.tools.every * 2))
  }

  /** One driver command. Answers its JSON; a refusal carries `error`, and so does a driver that can't be reached. */
  async driver(path, body = {}) {
    const response = await this.tools.fetch(`http://127.0.0.1:${this.driverPort}${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ bundleId: this.app, ...body }),
      signal: AbortSignal.timeout(120_000),
    })
    const answer = await response.json().catch(() => ({ error: 'bad_answer' }))
    return response.ok ? answer : { ...answer, error: answer.error ?? `http_${response.status}` }
  }

  async must(path, body) {
    const answer = await this.driver(path, body)
    if (answer.error) throw new Failed(`the phone's driver refused ${path}: ${answer.error}`)
    return answer
  }

  /** The app with no data of an earlier use: none in its container, and an empty keychain (kept bot adds, keys). */
  async install(app) {
    await this.simctl(['terminate', this.udid, this.app]).catch(() => {})
    await this.simctl(['uninstall', this.udid, this.app]).catch(() => {})
    await this.simctl(['keychain', this.udid, 'reset'])
    await this.simctl(['install', this.udid, app], { timeout: 180_000 })
  }

  /** A device key for this alias, made here (SIMULATED: on a real phone, the Secure Enclave). Gives its public half, hex. */
  makeKey(_keys, alias) {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
    const jwk = privateKey.export({ format: 'jwk' })
    const raw = Buffer.from(jwk.d, 'base64url')
    const point = publicKey.export({ format: 'der', type: 'spki' }).subarray(-65)
    this.keys.set(alias, { privateRaw: raw, publicKey: point.toString('hex') })
    return point.toString('hex')
  }

  async container() {
    return (await this.simctl(['get_app_container', this.udid, this.app, 'data'])).trim()
  }

  /**
   * The app's private Groups profile, as its enrollment writes it, and each device key `makeKey` made for it, where the
   * simulator build reads it (`keys/<alias>`). The server is reached on the Mac's loopback, or through a relay before it.
   */
  async provision({ server, port = server.port, profileId, enrollments }) {
    const base64 = (value) => Buffer.from(value, 'hex').toString('base64')
    const profile = {
      profileId, address: `127.0.0.1:${port}`, caDer: Buffer.from(server.ca).toString('base64'), spkiSha256: base64(server.spki), serverPublicKey: base64(server.key),
      enrollments: enrollments.map(({ group, publicKey, alias }) => ({ groupId: group, devicePublicKey: base64(publicKey), keyAlias: alias })),
    }
    const root = join(await this.container(), 'Library/Application Support/mousse-groups')
    const { mkdir, writeFile } = this.tools.files
    await mkdir(join(root, 'keys'), { recursive: true, mode: 0o700 })
    for (const { alias, publicKey } of enrollments) {
      const key = this.keys.get(alias)
      if (!key || key.publicKey !== publicKey) throw new Failed(`no key made here for ${alias}`)
      if (alias.includes('/')) throw new Failed('a key alias has no slash')
      await writeFile(join(root, 'keys', alias), key.privateRaw, { mode: 0o600 })
    }
    await writeFile(join(root, 'profile.json'), JSON.stringify(profile), { mode: 0o600, flag: 'w' })
    this.port = port
  }

  /** The simulator shares the Mac's loopback, so every port of it is reached already. */
  reach(port) { this.port = port }

  /** The phone loses its way to the computer: only through the fault proxy, which the joint check puts between them. */
  disconnect() {
    const { proxy } = this.tools
    if (!proxy) throw new Missing("the simulator shares the Mac's loopback: disconnecting it needs the fault proxy")
    proxy.refuse(true)
    proxy.cut()
  }

  /** The way back after `disconnect`. */
  reconnect() {
    this.tools.proxy?.refuse(false)
  }

  /** What is on the screen, as the Android bench reads it. Nothing while the app is not in front. */
  async screen() {
    const answer = await this.driver('/tree')
    if (answer.error === 'not_in_front') return []
    if (answer.error) throw new Failed(`the phone's screen could not be read: ${answer.error}`)
    return readTree(answer.tree)
  }

  async tap(name, ms = 30_000) {
    const node = await until(`"${name}" is on the phone`, ms, async () => (await this.screen()).findLast((one) => one.name === name && one.enabled), this.tools.every)
    await this.touch(node)
  }

  async touch({ x, y }) {
    await this.must('/tap', { x, y })
  }

  /** Types into the field with this accessible name, and waits until it holds exactly `text`. */
  async typeInto(label, text, ms = this.waits.field) {
    const field = await until(`the field "${label}" is on the phone`, ms, async () => fieldOf(await this.screen(), label), this.tools.every)
    await this.touch(field)
    await until(`the field "${label}" has the keyboard`, this.waits.focus, async () => fieldOf(await this.screen(), label)?.focus, this.tools.every)
    await this.must('/type', { text })
    await until(`"${label}" holds what was typed`, this.waits.typed, async () => fieldOf(await this.screen(), label)?.name === text, this.tools.every)
  }

  /** As the Android bench: the last text box on the screen, then Send. */
  async write(text) {
    const box = await until('the message box is on the phone', this.waits.field, async () => (await this.screen()).findLast((node) => node.kind === 'EditText'), this.tools.every)
    await this.touch(box)
    await until('the message box has the keyboard', this.waits.focus, async () => (await this.screen()).some((node) => node.kind === 'EditText' && node.focus) || undefined, this.tools.every)
    await this.must('/type', { text })
    await until('the words are in the box', this.waits.typed, async () => (await this.screen()).some((node) => node.kind === 'EditText' && node.name === text) || undefined, this.tools.every)
    await this.tap('Send')
  }

  async pid() {
    return appPid(await this.simctl(['spawn', this.udid, 'launchctl', 'list']), this.app)
  }

  /** Where the app's open TCP connections lead. A simulator app is a Mac process, so the Mac's lsof sees them. */
  async connections() {
    const pid = await this.pid()
    if (pid === undefined) return []
    const text = await this.tools.run('lsof', ['-nP', '-a', '-p', String(pid), '-iTCP', '-sTCP:ESTABLISHED']).catch((error) => error.stdout ?? '')
    return tcpPeers(text)
  }

  async openApp() {
    await this.simctl(['launch', this.udid, this.app])
    await this.must('/activate')
  }

  /** Ends the app the way iOS does when it is swiped away. */
  async closeApp() {
    await this.simctl(['terminate', this.udid, this.app]).catch(() => {})
    await until('the app has ended', this.waits.ended, async () => (await this.pid()) === undefined, this.tools.every)
  }

  /** Ends the app at once, with no chance to finish anything, as when it is killed or crashes. */
  async killApp() {
    const pid = await this.pid()
    // A simulator app is a process of the Mac itself.
    if (pid !== undefined) await this.tools.run('kill', ['-9', String(pid)]).catch(() => {})
    await until('the app has ended', this.waits.ended, async () => (await this.pid()) === undefined, this.tools.every)
  }

  async restart({ kill = false } = {}) {
    await (kill ? this.killApp() : this.closeApp())
    await this.openApp()
  }

  /** Pairs with a computer through Pair with IP: the address and the 12-character code its invite gave. */
  async pairWithIp({ host, port, code }) {
    await until('the pairing screen is on the phone', this.waits.pairing, async () => {
      const screen = await this.screen()
      const shown = (name) => screen.findLast((node) => node.name === name && node.enabled)
      if (fieldOf(screen, 'Host or IP')) return true
      const next = shown('Pair with IP') ?? shown('Pair a computer') ?? shown('Settings')
      if (next) await this.touch(next)
    }, Math.min(700, this.tools.every * 2))
    await this.typeInto('Host or IP', host)
    await this.typeInto('Port', String(port))
    await this.typeInto('IP pairing code', code)
    await this.tap('Pair')
    return until('the phone is paired', this.waits.paired, async () => {
      const screen = await this.screen()
      const shown = (name) => screen.findLast((node) => node.name === name && node.enabled)
      const confirm = shown('The IDs match, pair')
      if (confirm) { await this.touch(confirm); return undefined }
      const done = shown('Done')
      if (done) { await this.touch(done); return true }
      if (shown('Try again')) throw new Stop('pairing failed on the phone')
    }, Math.min(700, this.tools.every * 2))
  }

  /** Taps a button of a system alert over the app (notifications, for one). False when there is none. */
  async answerAlert(button) {
    return !(await this.driver('/alert', { button })).error
  }

  /**
   * The system check after an OK. There is no passcode, so there must be no prompt either: this checks that the app is
   * still in front with no system alert over it, and says 'none'. A no can't be given to a prompt that never comes.
   */
  async confirmSystem({ yes = true, ifAsked = false } = {}) {
    if (!yes && !ifAsked) throw new Missing('the simulator has no passcode: there is no system prompt to refuse')
    if (await this.answerAlert('Cancel')) throw new Failed('a system alert came up where the simulator has no passcode')
    return 'none'
  }

  usePlus() {
    throw new Missing('Plus Groups: the phone refuses the test server address until it can be given test roots (debug only, Rust side)')
  }

  async picture(path) {
    await this.simctl(['io', this.udid, 'screenshot', path])
  }

  /** The crash reports macOS wrote for this app since the run began, as text: empty when there are none. */
  async crashes() {
    const { readdir, readFile } = this.tools.files
    const names = await readdir(this.tools.reports).catch(() => [])
    const files = []
    for (const name of names) if (name.endsWith('.ips')) files.push({ name, text: await readFile(join(this.tools.reports, name), 'utf8').catch(() => '') })
    return crashReports(files, this.app, this.began ?? new Date(0)).map((file) => `${file.name}\n${file.text}`).join('\n\n')
  }

  /** Ends the driver and the simulator this run made, and deletes the simulator. Each step is tried whatever came before. */
  async stop() {
    const problems = []
    const attempt = async (what, act) => { try { await act() } catch (error) { problems.push(`${what}: ${error.message ?? error}`) } }
    await attempt('driver', async () => { if (this.driverProcess) await this.driver('/stop').catch(() => {}) })
    await attempt('xcodebuild', async () => { this.driverProcess?.kill('SIGTERM') })
    if (this.udid) {
      await attempt('shutdown', async () => {
        if (deviceState(await this.simctl(['list', 'devices', '-j']), this.udid) !== 'Shutdown') await this.simctl(['shutdown', this.udid], { timeout: 120_000 })
      })
      await attempt('delete', () => this.simctl(['delete', this.udid], { timeout: 120_000 }))
    }
    if (problems.length) throw new Failed('the phone did not end cleanly: ' + problems.join('; '))
  }
}
