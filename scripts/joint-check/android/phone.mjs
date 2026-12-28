// What the desktop bench's Android `Phone` (mousse `scripts/groups-bench/phone.mjs`, branch groups-combined-249a95) lacks
// for the joint steps, added as a subclass of it, so the bench's class itself is unchanged:
//
//   killApp()            the app dies at once (between saving an ID and sending it, say), not `am force-stop`'s tidy end
//   restart({ kill })    closed (or killed) and opened again
//   typeInto(label, text) types into one field of a form (Pair with IP has three)
//   pairWithIp(...)      pairs through Pair with IP; the computer's port is reached over `adb reverse`
//   connections()        where the app's open TCP connections lead (to see that the phone uses the fault proxies)
//   disconnect()/reconnect()  through the fault proxy; `adb reverse` stays, so a hold or a drop is possible too
//   setPin(pin)          a real screen-lock PIN on the emulator (`locksettings`), cleared again in stop()
//   confirmation         'pin' after setPin, else 'none' (no screen lock: the app approves its own system check by itself)
//   confirmSystem(...)   answers the real OS credential prompt by typing the PIN, or refuses it with Back
//   answerAlert(button)  taps a button of a system dialog (notifications, for one)
//
// The prompt is Android's own (BiometricPrompt with DEVICE_CREDENTIAL, android/app/.../MousseConsent.kt:57-66), and with a
// PIN set it is the real credential check of the emulator's OS. What stays simulated: the emulator has no secure hardware
// behind its lock screen or Keystore, and no fingerprint is used.
//
// `jointPhone(Phone)` takes the bench's class and gives the subclass.

export const APP = 'com.ryspa.mousse.client'
/** The title the app gives its system prompt (android/app/src/main/res/values/strings.xml:7). */
export const PROMPT_TITLE = 'Confirm this change in your Group'
/** The fields of Pair with IP in their order on screen (src/ui/screens/PairComputerScreen.tsx:454-461). */
export const PAIR_FIELDS = ['Host or IP', 'Port', 'IP pairing code']

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** Peers of the established TCP connections in /proc/net/tcp and /proc/net/tcp6 text. */
export function procTcpPeers(text) {
  const peers = []
  for (const line of text.split('\n')) {
    const fields = line.trim().split(/\s+/)
    if (fields.length < 4 || !/^\d+:$/.test(fields[0]) || fields[3] !== '01') continue
    const [address, port] = fields[2].split(':')
    peers.push({ host: hostOf(address), port: parseInt(port, 16) })
  }
  return peers
}

function hostOf(hex) {
  const bytes = (word) => word.match(/../g).reverse().map((byte) => parseInt(byte, 16))
  if (hex.length === 8) return bytes(hex).join('.')
  const words = hex.match(/.{8}/g).map(bytes).flat()
  // An IPv4 address mapped into IPv6 (::ffff:a.b.c.d).
  if (words.slice(0, 10).every((b) => b === 0) && words[10] === 255 && words[11] === 255) return words.slice(12).join('.')
  const groups = []
  for (let i = 0; i < 16; i += 2) groups.push(((words[i] << 8) | words[i + 1]).toString(16))
  return groups.join(':').replace(/(^|:)0(:0)+(:|$)/, '::')
}

export function jointPhone(Phone) {
  return class AndroidJointPhone extends Phone {
    called = 'The phone (Android emulator)'

    /** `proxy`: the fault proxy between the phone and its computer. `waits`: how long each kind of wait lasts, in ms. */
    constructor(options) {
      super(options)
      this.proxy = options.proxy
      this.waits = { ended: 15_000, field: 20_000, typed: 10_000, pairing: 60_000, paired: 90_000, prompt: 20_000, quiet: 3000, every: 500, ...options.waits }
    }

    get confirmation() { return this.pin ? 'pin' : 'none' }

    async look(what, ms, check) {
      const end = Date.now() + ms
      for (;;) {
        const found = await check()
        if (found !== undefined && found !== false) return found
        if (Date.now() >= end) throw new Error(`${what}: not within ${Math.round(ms / 1000)} s`)
        await sleep(this.waits.every)
      }
    }

    async pid() {
      const said = (await this.shell(`pidof ${APP}`).catch(() => '')).trim()
      return /^\d+$/.test(said) ? Number(said) : undefined
    }

    /** The debug app may be killed as itself (`run-as`), at once: nothing it was doing is finished. */
    async killApp() {
      const pid = await this.pid()
      if (pid !== undefined) await this.shell(`run-as ${APP} kill -9 ${pid}`).catch(() => this.closeApp())
      await this.look('the app has ended', this.waits.ended, async () => (await this.pid()) === undefined)
    }

    async restart({ kill = false } = {}) {
      await (kill ? this.killApp() : this.closeApp())
      await this.openApp()
    }

    /**
     * The field of a form named `label`: by its accessible name where Android gives one, else by its place in `order`
     * among the form's text fields. Gives `{ x, y, name }`.
     */
    async field(label, order) {
      const screen = await this.screen()
      const fields = screen.filter((node) => node.kind === 'EditText')
      const named = fields.findLast((node) => node.label === label || node.hint === label)
      if (named) return named
      const at = order?.indexOf(label) ?? -1
      return at >= 0 && fields.length === order.length ? fields[at] : undefined
    }

    async typeInto(label, text, order) {
      if (!/^[\w.:-]+$/.test(text)) throw new Error('only plain characters can be typed into a field')
      const field = await this.look(`the field "${label}" is on the phone`, this.waits.field, () => this.field(label, order))
      await this.touch(field)
      await sleep(500)
      await this.shell(`input text '${text}'`)
      await this.look(`"${label}" holds what was typed`, this.waits.typed, async () => (await this.field(label, order))?.name === text)
    }

    /** Pairs with the computer at `port` of the Mac or Linux host (through the fault proxy), with its 12-character code. */
    async pairWithIp({ port, code }) {
      await this.reach(port)
      await this.look('the pairing screen is on the phone', this.waits.pairing, async () => {
        const screen = await this.screen()
        if (await this.field('Host or IP', PAIR_FIELDS)) return true
        const next = ['Pair with IP', 'Pair a computer', 'Settings'].map((name) => screen.findLast((node) => node.name === name && node.enabled)).find(Boolean)
        if (next) await this.touch(next)
      })
      await this.typeInto('Host or IP', '127.0.0.1', PAIR_FIELDS)
      await this.typeInto('Port', String(port), PAIR_FIELDS)
      await this.typeInto('IP pairing code', code, PAIR_FIELDS)
      await this.tap('Pair')
      return this.look('the phone is paired', this.waits.paired, async () => {
        const screen = await this.screen()
        const shown = (name) => screen.findLast((node) => node.name === name && node.enabled)
        // Thrown out of the wait at once: it will not pair now.
        if (shown('Try again')) throw new Error('pairing failed on the phone')
        const next = shown('The IDs match, pair') ?? shown('Done')
        if (next) { await this.touch(next); return next.name === 'Done' || undefined }
      })
    }

    /** Where the app's established TCP connections lead, read as the app itself (`run-as`). */
    async connections() {
      const text = await this.shell(`run-as ${APP} cat /proc/net/tcp /proc/net/tcp6`).catch(() => '')
      return procTcpPeers(text)
    }

    /** Through the fault proxy: `adb reverse` stays up, so the proxy alone decides what passes. */
    disconnect() {
      if (!this.proxy) throw new Error('disconnecting the phone in the joint check needs the fault proxy')
      this.proxy.refuse(true)
      this.proxy.cut()
    }

    reconnect() { this.proxy?.refuse(false) }

    /** A real screen-lock PIN on the emulator: from now on an OK on the phone asks the OS for it. */
    async setPin(pin) {
      if (!/^\d{4,16}$/.test(pin)) throw new Error('a PIN is 4 to 16 digits')
      await this.shell(`locksettings set-pin ${pin}`)
      this.pin = pin
    }

    async clearPin() {
      if (!this.pin) return
      await this.shell(`locksettings clear --old ${this.pin}`)
      this.pin = undefined
    }

    /** The OS credential prompt over the app, or undefined. */
    async prompt() {
      const screen = await this.screen()
      return screen.some((node) => node.name === PROMPT_TITLE) ? screen : undefined
    }

    /**
     * The system check after an OK. With a PIN: waits for the OS prompt and types the PIN (yes) or goes Back (no), then
     * waits until it is gone, and says 'pin'. Without one: checks that no prompt comes, and says 'none'. `ifAsked`: a
     * prompt that never comes is no error (the card may have gone before the OK).
     */
    async confirmSystem({ yes = true, ifAsked = false } = {}) {
      if (!this.pin) {
        if (!yes && !ifAsked) throw new Error('without a screen lock there is no system prompt to refuse')
        const end = Date.now() + this.waits.quiet
        while (Date.now() < end) {
          if (await this.prompt()) throw new Error('a system prompt came up although the phone has no screen lock')
          await sleep(this.waits.every)
        }
        return 'none'
      }
      const asked = await this.look('the OS asks for the screen-lock PIN', this.waits.prompt, () => this.prompt()).catch((error) => {
        if (ifAsked) return undefined
        throw error
      })
      if (!asked) return 'pin-not-asked'
      if (yes) {
        await this.shell(`input text ${this.pin}`)
        await this.shell('input keyevent 66')
      } else {
        await this.shell('input keyevent 4')
      }
      await this.look('the OS prompt has gone', this.waits.prompt, async () => !(await this.prompt()))
      return 'pin'
    }

    async answerAlert(button) {
      const node = (await this.screen()).findLast((one) => one.name === button && one.enabled)
      if (node) await this.touch(node)
      return !!node
    }

    /** Clears the PIN first (an emulator image may be used again), then ends as the bench's Phone does. */
    async stop() {
      let first
      try { await this.clearPin() } catch (error) { first = error }
      await super.stop()
      if (first) throw first
    }
  }
}
