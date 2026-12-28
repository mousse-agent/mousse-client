import assert from 'node:assert/strict'
import { createPrivateKey, createPublicKey } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Failed, IosPhone, Missing } from './phone.mjs'

// Scratch files go where the run says (D:\mousse-tmp\89bf79 on the machine this was written on), else the system's.
const scratch = (t) => {
  const dir = mkdtempSync(join(process.env.JOINT_CHECK_TMP ?? tmpdir(), 'ios-phone-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

const node = (type, label, frame = [0, 0, 100, 40], more = {}) => ({ type, label, frame, ...more })
const app = (...children) => ({ type: 'application', frame: [0, 0, 393, 852], children: [{ type: 'webView', frame: [0, 0, 393, 852], children }] })

/** A phone whose simctl and driver are stand-ins. `screens`: what each `/tree` shows, the last one repeated. */
function phone(t, { screens = [app()], simctl = {}, driver = {}, proxy } = {}) {
  const calls = []
  const runs = []
  let shown = 0
  const container = scratch(t)
  const tools = {
    every: 1,
    reports: join(container, 'reports'),
    run: async (command, args) => {
      runs.push([command, ...args].join(' '))
      const verb = args[1]
      if (command === 'kill') return ''
      if (simctl[verb]) return simctl[verb](args)
      if (verb === 'get_app_container') return container + '\n'
      if (verb === 'create') return 'UDID-1\n'
      if (verb === 'list') return '{}'
      return ''
    },
    spawn: (command, args, options) => { runs.push(['spawn', command, ...args].join(' ')); calls.push(['spawn-env', options.env.TEST_RUNNER_XCUI_DRIVER_PORT]); return { kill: () => calls.push(['killed']) } },
    fetch: async (url, { body }) => {
      const path = new URL(url).pathname
      const sent = JSON.parse(body)
      calls.push([path, sent])
      let answer = driver[path]?.(sent)
      if (!answer && path === '/tree') answer = { tree: screens[Math.min(shown++, screens.length - 1)] }
      answer ??= { ok: true }
      return { ok: !answer.error, status: answer.error ? 409 : 200, json: async () => answer }
    },
    ...(proxy ? { proxy } : {}),
  }
  const made = new IosPhone({ run: 'r1', home: container, tools, xctestrun: '/x/XcuiDriver.xctestrun', waits: { driver: 2000, field: 2000, focus: 200, typed: 200, ended: 200, pairing: 2000, paired: 200 } })
  made.udid = 'UDID-1'
  return { phone: made, calls, runs, container }
}

const runtimes = JSON.stringify({ runtimes: [{ name: 'iOS 18.2', version: '18.2', identifier: 'rt-18-2', isAvailable: true, supportedDeviceTypes: [{ identifier: 'iphone-16' }] }] })
const types = JSON.stringify({ devicetypes: [{ name: 'iPhone 16', identifier: 'iphone-16' }] })

test('start makes, boots and waits for a fresh simulator, then waits for the driver', async (t) => {
  let status = 0
  const { phone: p, runs, calls } = phone(t, {
    simctl: { list: (args) => (args[2] === 'runtimes' ? runtimes : types) },
    driver: { '/status': () => (++status < 3 ? { error: 'starting' } : { ok: true }) },
  })
  p.udid = undefined
  await p.start()
  assert.equal(p.udid, 'UDID-1')
  const order = runs.map((line) => line.split(' ').slice(0, 3).join(' '))
  assert.deepEqual(order.slice(0, 5), ['xcrun simctl list', 'xcrun simctl list', 'xcrun simctl create', 'xcrun simctl boot', 'xcrun simctl bootstatus'])
  assert.ok(runs.includes('xcrun simctl create groups-joint-r1 iphone-16 rt-18-2'))
  assert.ok(runs.some((line) => line === 'spawn xcodebuild test-without-building -xctestrun /x/XcuiDriver.xctestrun -destination id=UDID-1'))
  assert.deepEqual(calls.find(([what]) => what === 'spawn-env'), ['spawn-env', '22087'])
  assert.equal(status, 3, 'asked until the driver answered')
})

test('the driver is not started without its build', async (t) => {
  const { phone: p } = phone(t)
  p.xctestrun = undefined
  await assert.rejects(p.startDriver(), Missing)
})

test('install leaves nothing of an earlier use: the app, then the keychain, before the new one', async (t) => {
  const { phone: p, runs } = phone(t)
  await p.install('/build/App.app')
  assert.deepEqual(runs, [
    'xcrun simctl terminate UDID-1 com.ryspa.mousse.client',
    'xcrun simctl uninstall UDID-1 com.ryspa.mousse.client',
    'xcrun simctl keychain UDID-1 reset',
    'xcrun simctl install UDID-1 /build/App.app',
  ])
})

test('install stops when the keychain cannot be emptied: kept adds of an earlier run would count', async (t) => {
  const { phone: p, runs } = phone(t, { simctl: { keychain: () => { throw new Failed('no keychain') } } })
  await assert.rejects(p.install('/build/App.app'), /no keychain/)
  assert.ok(!runs.some((line) => line.includes(' install ')))
})

test('provision writes the profile and each made key where the simulator build reads them', async (t) => {
  const { phone: p, container } = phone(t)
  const publicKey = p.makeKey(null, 'jo-1')
  assert.match(publicKey, /^04[0-9a-f]{128}$/)
  const server = { port: 4433, ca: Buffer.from([1, 2]), spki: 'aa'.repeat(32), key: '04' + 'bb'.repeat(64) }
  await p.provision({ server, profileId: '02'.repeat(16), enrollments: [{ group: '01'.repeat(16), publicKey, alias: 'jo-1' }] })
  const root = join(container, 'Library/Application Support/mousse-groups')
  const profile = JSON.parse(readFileSync(join(root, 'profile.json'), 'utf8'))
  assert.equal(profile.address, '127.0.0.1:4433')
  assert.equal(profile.caDer, 'AQI=')
  assert.equal(Buffer.from(profile.enrollments[0].devicePublicKey, 'base64').toString('hex'), publicKey)
  assert.equal(profile.enrollments[0].keyAlias, 'jo-1')
  // The raw scalar in the file is the private half of the enrolled public key (CryptoKit's rawRepresentation).
  const raw = readFileSync(join(root, 'keys', 'jo-1'))
  assert.equal(raw.length, 32)
  const point = Buffer.from(publicKey, 'hex')
  const jwk = { kty: 'EC', crv: 'P-256', d: raw.toString('base64url'), x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url') }
  const again = createPublicKey(createPrivateKey({ key: jwk, format: 'jwk' })).export({ format: 'der', type: 'spki' }).subarray(-65)
  assert.equal(again.toString('hex'), publicKey)
  assert.equal(p.port, 4433)
})

test('provision refuses a key it did not make, and writes no profile then', async (t) => {
  const { phone: p, container } = phone(t)
  const server = { port: 1, ca: Buffer.alloc(1), spki: '00', key: '00' }
  await assert.rejects(p.provision({ server, profileId: 'aa', enrollments: [{ group: 'bb', publicKey: '04' + '00'.repeat(64), alias: 'other' }] }), /no key made here/)
  assert.throws(() => readFileSync(join(container, 'Library/Application Support/mousse-groups/profile.json')))
})

test('tap waits for an enabled control of that name, then taps its middle', async (t) => {
  const { phone: p, calls } = phone(t, {
    screens: [app(), app(node('button', 'Add your bot', [10, 100, 200, 40], { enabled: false })), app(node('button', 'Add your bot', [10, 100, 200, 40]))],
  })
  await p.tap('Add your bot')
  assert.deepEqual(calls.filter(([path]) => path === '/tap').map(([, body]) => [body.x, body.y]), [[110, 120]])
})

test('tap gives up after its time, naming what it waited for', async (t) => {
  const { phone: p } = phone(t)
  await assert.rejects(p.tap('Missing button', 30), (error) => error instanceof Failed && /"Missing button" is on the phone/.test(error.message))
})

test('the screen is empty while the app is not in front; another refusal is an error', async (t) => {
  const { phone: p } = phone(t, { driver: { '/tree': () => ({ error: 'not_in_front' }) } })
  assert.deepEqual(await p.screen(), [])
  const { phone: q } = phone(t, { driver: { '/tree': () => ({ error: 'snapshot_failed' }) } })
  await assert.rejects(q.screen(), /snapshot_failed/)
})

test('typeInto taps the field, waits for the keyboard, types, and checks the field holds it', async (t) => {
  const field = (value, focus) => app(node('textField', 'Host or IP', [0, 200, 300, 40], { placeholder: '192.168.1.20', value, ...(focus ? { focus } : {}) }))
  const { phone: p, calls } = phone(t, { screens: [field('192.168.1.20'), field('192.168.1.20', true), field('127.0.0.1', true)] })
  await p.typeInto('Host or IP', '127.0.0.1')
  assert.deepEqual(calls.filter(([path]) => path === '/tap' || path === '/type').map(([path, body]) => path === '/type' ? body.text : 'tap'), ['tap', '127.0.0.1'])
})

test('typeInto fails when what was typed never shows in the field', async (t) => {
  const field = app(node('textField', 'Port', [0, 200, 300, 40], { value: '47', focus: true }))
  const { phone: p } = phone(t, { screens: [field] })
  const quick = p.typeInto('Port', '47100', 30)
  await assert.rejects(quick, /holds what was typed/)
})

test('disconnect needs the fault proxy; with it, it refuses and cuts, and reconnect lets through again', async (t) => {
  const { phone: p } = phone(t)
  assert.throws(() => p.disconnect(), Missing)
  const said = []
  const proxy = { refuse: (on) => said.push(['refuse', on]), cut: () => said.push(['cut']) }
  const { phone: q } = phone(t, { proxy })
  q.disconnect()
  q.reconnect()
  assert.deepEqual(said, [['refuse', true], ['cut'], ['refuse', false]])
})

test('killApp kills the Mac process of the app and waits until it is gone', async (t) => {
  let alive = 2
  const { phone: p, runs } = phone(t, {
    simctl: { spawn: () => (alive-- > 0 ? '4321\t0\tUIKitApplication:com.ryspa.mousse.client[ab][rb-legacy]' : '') },
  })
  await p.killApp()
  assert.ok(runs.includes('kill -9 4321'))
})

test('stop still shuts down and deletes the simulator when the driver is gone', async (t) => {
  const { phone: p, runs, calls } = phone(t, {
    driver: { '/stop': () => { throw new Error('driver gone') } },
    simctl: { list: () => JSON.stringify({ devices: { rt: [{ udid: 'UDID-1', state: 'Booted' }] } }) },
  })
  p.driverProcess = { kill: () => calls.push(['killed']) }
  await p.stop()
  assert.ok(calls.some(([what]) => what === 'killed'))
  assert.ok(runs.includes('xcrun simctl shutdown UDID-1'))
  assert.ok(runs.includes('xcrun simctl delete UDID-1'))
})

test('stop reports a simulator it could not delete', async (t) => {
  const { phone: p } = phone(t, { simctl: { delete: () => { throw new Failed('busy') } } })
  await assert.rejects(p.stop(), /did not end cleanly: delete: busy/)
})

test('crashes reads only this app\'s reports since the start', async (t) => {
  const { phone: p, container } = phone(t)
  p.began = new Date('2026-12-28T10:00:00Z')
  mkdirSync(join(container, 'reports'))
  writeFileSync(join(container, 'reports', 'App-1.ips'), JSON.stringify({ bundleID: 'com.ryspa.mousse.client', timestamp: '2026-12-28 10:01:00.00 +0000' }) + '\n{}')
  writeFileSync(join(container, 'reports', 'App-0.ips'), JSON.stringify({ bundleID: 'com.ryspa.mousse.client', timestamp: '2026-12-28 09:01:00.00 +0000' }) + '\n{}')
  const text = await p.crashes()
  assert.match(text, /App-1\.ips/)
  assert.doesNotMatch(text, /App-0\.ips/)
})

test('pairWithIp walks to Pair with IP, fills it in, confirms the IDs and ends on Done', async (t) => {
  const home = app(node('button', 'Pair with IP'))
  const form = (host, port, code, focus) => app(
    node('textField', 'Host or IP', [0, 100, 300, 40], { value: host, ...(focus === 'host' ? { focus: true } : {}) }),
    node('textField', 'Port', [0, 150, 300, 40], { value: port, ...(focus === 'port' ? { focus: true } : {}) }),
    node('textField', 'IP pairing code', [0, 200, 300, 40], { value: code, ...(focus === 'code' ? { focus: true } : {}) }),
    node('button', 'Pair', [0, 250, 300, 40]),
  )
  const screens = [
    home, form('', '', ''),
    form('', '', ''), form('', '', '', 'host'), form('127.0.0.1', '', '', 'host'),
    form('127.0.0.1', '', ''), form('127.0.0.1', '', '', 'port'), form('127.0.0.1', '47100', '', 'port'),
    form('127.0.0.1', '47100', ''), form('127.0.0.1', '47100', '', 'code'), form('127.0.0.1', '47100', 'ABCD-EFGH-JKLM', 'code'),
    form('127.0.0.1', '47100', 'ABCD-EFGH-JKLM'),
    app(node('button', 'The IDs match, pair')),
    app(node('button', 'Done')),
  ]
  const { phone: p, calls } = phone(t, { screens })
  assert.equal(await p.pairWithIp({ host: '127.0.0.1', port: 47100, code: 'ABCD-EFGH-JKLM' }), true)
  assert.deepEqual(calls.filter(([path]) => path === '/type').map(([, body]) => body.text), ['127.0.0.1', '47100', 'ABCD-EFGH-JKLM'])
})

test('pairWithIp stops when the phone says pairing failed', async (t) => {
  const form = app(
    node('textField', 'Host or IP', [0, 100, 300, 40], { value: '127.0.0.1', focus: true }),
    node('textField', 'Port', [0, 150, 300, 40], { value: '1', focus: true }),
    node('textField', 'IP pairing code', [0, 200, 300, 40], { value: 'X', focus: true }),
    node('button', 'Pair', [0, 250, 300, 40]),
  )
  const { phone: p } = phone(t, { screens: [form, form, form, form, form, form, form, form, form, form, form, app(node('button', 'Try again'))] })
  p.waits.paired = 60_000
  const began = Date.now()
  await assert.rejects(p.pairWithIp({ host: '127.0.0.1', port: 1, code: 'X' }), /pairing failed/)
  assert.ok(Date.now() - began < 5000, 'a failure ends the wait at once')
})

test('connections reads where the app process is connected, and nothing while it does not run', async (t) => {
  const { phone: p, runs } = phone(t, {
    simctl: { spawn: () => '4321\t0\tUIKitApplication:com.ryspa.mousse.client[ab][rb-legacy]' },
  })
  const simctl = p.tools.run
  p.tools.run = async (command, args) => {
    if (command !== 'lsof') return simctl(command, args)
    runs.push('lsof ' + args.join(' '))
    return 'App 4321 me 12u IPv4 0x1 0t0 TCP 127.0.0.1:50211->127.0.0.1:47101 (ESTABLISHED)'
  }
  assert.deepEqual(await p.connections(), [{ host: '127.0.0.1', port: 47101 }])
  assert.ok(runs.includes('lsof -nP -a -p 4321 -iTCP -sTCP:ESTABLISHED'))
  const { phone: q } = phone(t)
  assert.deepEqual(await q.connections(), [])
})

test('with no passcode the system check is no prompt, said so; an alert in its place fails', async (t) => {
  const { phone: p } = phone(t, { driver: { '/alert': () => ({ error: 'no_alert' }) } })
  assert.equal(p.confirmation, 'none')
  assert.equal(await p.confirmSystem({ yes: true }), 'none')
  await assert.rejects(p.confirmSystem({ yes: false }), Missing)
  const { phone: q } = phone(t)
  await assert.rejects(q.confirmSystem({ yes: true }), /a system alert came up/)
})
