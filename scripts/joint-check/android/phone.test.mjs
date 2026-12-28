import assert from 'node:assert/strict'
import { test } from 'node:test'
import { APP, jointPhone, procTcpPeers, PROMPT_TITLE } from './phone.mjs'

/**
 * A stand-in for the bench's Phone: `shell` and `adb` record what they were asked and answer from `answers`; `screen`
 * shows `screens` one after the other, the last one repeated.
 */
class FakePhone {
  constructor({ screens = [[]], answers = {} }) {
    Object.assign(this, { screens, answers, shells: [], adbs: [], touched: [], shownAt: 0, stopped: false })
  }
  async shell(command) {
    this.shells.push(command)
    for (const [start, answer] of Object.entries(this.answers)) if (command.startsWith(start)) return typeof answer === 'function' ? answer(command) : answer
    return ''
  }
  async adb(args) { this.adbs.push(args.join(' ')); return '' }
  async screen() { return this.screens[Math.min(this.shownAt++, this.screens.length - 1)] }
  async touch({ x, y }) { this.touched.push([x, y]) }
  async tap(name) { const node = (await this.screen()).findLast((one) => one.name === name && one.enabled); if (!node) throw new Error(`no ${name}`); await this.touch(node) }
  reach(port) { return this.adb(['reverse', `tcp:${port}`, `tcp:${port}`]) }
  async closeApp() { this.shells.push(`am force-stop ${APP}`) }
  async openApp() { this.shells.push('am start') }
  async stop() { this.stopped = true }
}

const Joint = jointPhone(FakePhone)
const waits = { ended: 200, field: 200, typed: 200, pairing: 200, paired: 200, prompt: 200, quiet: 30, every: 1 }
const node = (name, more = {}) => ({ name, kind: 'Button', enabled: true, x: 10, y: 20, ...more })
const edit = (name, x) => ({ name, kind: 'EditText', enabled: true, x, y: 5 })

test('killApp kills the app as itself, at once, and waits until it is gone', async () => {
  let alive = 2
  const phone = new Joint({ waits, answers: { pidof: () => (alive-- > 0 ? '4321\n' : '') } })
  await phone.killApp()
  assert.ok(phone.shells.includes(`run-as ${APP} kill -9 4321`))
  assert.ok(!phone.shells.some((one) => one.includes('force-stop')))
})

test('killApp falls back to force-stop when run-as cannot kill it', async () => {
  let alive = 2
  const phone = new Joint({ waits, answers: { pidof: () => (alive-- > 0 ? '4321' : ''), 'run-as': () => { throw new Error('not debuggable') } } })
  await phone.killApp()
  assert.ok(phone.shells.includes(`am force-stop ${APP}`))
})

test('pairWithIp reaches the port over adb reverse, fills the three fields in order, and ends on Done', async () => {
  const form = (host, port, code) => [edit(host, 1), edit(port, 2), edit(code, 3), node('Pair')]
  const screens = [
    [node('Pair with IP')], form('', '', ''),
    form('', '', ''), form('127.0.0.1', '', ''),
    form('127.0.0.1', '', ''), form('127.0.0.1', '47101', ''),
    form('127.0.0.1', '47101', ''), form('127.0.0.1', '47101', 'ABCD-EFGH-JKLM'),
    form('127.0.0.1', '47101', 'ABCD-EFGH-JKLM'),
    [node('The IDs match, pair')], [node('Done')],
  ]
  const phone = new Joint({ waits, screens })
  assert.equal(await phone.pairWithIp({ port: 47101, code: 'ABCD-EFGH-JKLM' }), true)
  assert.deepEqual(phone.adbs, ['reverse tcp:47101 tcp:47101'])
  assert.deepEqual(phone.shells.filter((one) => one.startsWith('input text')), ["input text '127.0.0.1'", "input text '47101'", "input text 'ABCD-EFGH-JKLM'"])
})

test('pairWithIp stops at once when the phone says pairing failed', async () => {
  const form = [edit('127.0.0.1', 1), edit('1', 2), edit('X-Y', 3), node('Pair')]
  const phone = new Joint({ waits: { ...waits, paired: 60_000 }, screens: [form, form, form, form, form, form, form, form, [node('Try again')]] })
  phone.typeInto = async () => {}
  const began = Date.now()
  await assert.rejects(phone.pairWithIp({ port: 1, code: 'X-Y' }), /pairing failed/)
  assert.ok(Date.now() - began < 5000)
})

test('typeInto refuses what adb input would mangle', async () => {
  const phone = new Joint({ waits })
  await assert.rejects(phone.typeInto('Port', "1; rm -rf '/'"), /plain characters/)
})

test('a field is not guessed from a form of another shape', async () => {
  const phone = new Joint({ waits, screens: [[edit('', 1), edit('', 2)]] })
  assert.equal(await phone.field('Port', ['Host or IP', 'Port', 'IP pairing code']), undefined)
})

test('connections reads the app\'s established TCP peers, IPv4 and IPv6', async () => {
  const proc = [
    '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode',
    '   0: 0100007F:C350 0100007F:B7DD 01 00000000:00000000 00:00000000 00000000 10123 0 1',
    '   1: 0100007F:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000 10123 0 2',
    '   2: 00000000000000000000000000000000:C351 0000000000000000FFFF00000202000A:1F91 01 00000000:00000000 00:00000000 00000000 10123 0 3',
  ].join('\n')
  const phone = new Joint({ waits, answers: { [`run-as ${APP} cat /proc/net/tcp`]: proc } })
  assert.deepEqual(await phone.connections(), [{ host: '127.0.0.1', port: 47069 }, { host: '10.0.2.2', port: 8081 }])
  assert.deepEqual(procTcpPeers(''), [])
})

test('disconnect goes through the fault proxy and keeps adb reverse', async () => {
  const said = []
  const phone = new Joint({ waits, proxy: { refuse: (on) => said.push(['refuse', on]), cut: () => said.push(['cut']) } })
  phone.disconnect()
  phone.reconnect()
  assert.deepEqual(said, [['refuse', true], ['cut'], ['refuse', false]])
  assert.deepEqual(phone.adbs, [])
  assert.throws(() => new Joint({ waits }).disconnect(), /needs the fault proxy/)
})

test('without a PIN there is no prompt, and the phone says so', async () => {
  const phone = new Joint({ waits })
  assert.equal(phone.confirmation, 'none')
  assert.equal(await phone.confirmSystem({ yes: true }), 'none')
  await assert.rejects(phone.confirmSystem({ yes: false }), /no system prompt to refuse/)
  const surprised = new Joint({ waits, screens: [[node(PROMPT_TITLE)]] })
  await assert.rejects(surprised.confirmSystem({ yes: true }), /came up although the phone has no screen lock/)
})

test('with a PIN the real prompt is answered by typing it, and the step waits until it is gone', async () => {
  const prompt = [node(PROMPT_TITLE), edit('', 5)]
  const phone = new Joint({ waits, screens: [[], prompt, prompt, []] })
  await phone.setPin('2468')
  assert.equal(phone.confirmation, 'pin')
  assert.equal(await phone.confirmSystem({ yes: true }), 'pin')
  assert.deepEqual(phone.shells, ['locksettings set-pin 2468', 'input text 2468', 'input keyevent 66'])
})

test('with a PIN a no goes Back, and types nothing', async () => {
  const prompt = [node(PROMPT_TITLE)]
  const phone = new Joint({ waits, screens: [prompt, []] })
  await phone.setPin('2468')
  assert.equal(await phone.confirmSystem({ yes: false }), 'pin')
  assert.deepEqual(phone.shells.slice(1), ['input keyevent 4'])
})

test('with a PIN, a prompt that never comes fails, unless it may not come', async () => {
  const phone = new Joint({ waits })
  await phone.setPin('2468')
  await assert.rejects(phone.confirmSystem({ yes: true }), /asks for the screen-lock PIN/)
  assert.equal(await phone.confirmSystem({ yes: true, ifAsked: true }), 'pin-not-asked')
})

test('a PIN that is no PIN is refused', async () => {
  await assert.rejects(new Joint({ waits }).setPin('12; reboot'), /4 to 16 digits/)
})

test('stop clears the PIN, and still ends the emulator when that fails', async () => {
  const phone = new Joint({ waits })
  await phone.setPin('2468')
  await phone.stop()
  assert.ok(phone.shells.includes('locksettings clear --old 2468'))
  assert.equal(phone.stopped, true)
  const stuck = new Joint({ waits, answers: { 'locksettings clear': () => { throw new Error('wrong PIN') } } })
  await stuck.setPin('1357')
  await assert.rejects(stuck.stop(), /wrong PIN/)
  assert.equal(stuck.stopped, true)
})
