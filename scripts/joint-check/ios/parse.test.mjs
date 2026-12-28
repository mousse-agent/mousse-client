import assert from 'node:assert/strict'
import { test } from 'node:test'
import { appPid, compareVersions, crashReports, deviceState, fieldOf, pickDeviceType, pickRuntime, readTree } from './parse.mjs'

const tree = {
  type: 'application', label: 'Mousse', frame: [0, 0, 393, 852], children: [{
    type: 'window', frame: [0, 0, 393, 852], children: [{
      type: 'webView', frame: [0, 0, 393, 852], children: [
        { type: 'heading', label: 'Group info', frame: [16, 60, 200, 30] },
        { type: 'button', label: 'Add your bot', frame: [16, 100, 361, 44] },
        { type: 'button', label: 'Look again', frame: [16, 150, 361, 44], enabled: false },
        { type: 'text', value: 'Open Mousse on Studio and confirm it there.', frame: [16, 200, 361, 20] },
        { type: 'textField', label: 'Host or IP', placeholder: '192.168.1.20', value: '192.168.1.20', frame: [16, 240, 361, 40] },
        { type: 'textField', label: 'Port', placeholder: 'Optional', value: '47100', frame: [16, 290, 361, 40], focus: true },
        { type: 'button', label: 'Hidden', frame: [0, 0, 0, 0] },
        { type: 'other', frame: [0, 0, 10, 10] },
      ],
    }],
  }],
}

test('reads the tree in reading order, in the Android bench shape', () => {
  const nodes = readTree(tree)
  assert.deepEqual(nodes.map((node) => node.name), ['Group info', 'Add your bot', 'Look again', 'Open Mousse on Studio and confirm it there.', '', '47100'])
  assert.deepEqual(nodes[1], { name: 'Add your bot', kind: 'button', enabled: true, x: 197, y: 122 })
  assert.equal(nodes[2].enabled, false)
})

test('a field reads as EditText; its placeholder is no value; its label finds it', () => {
  const nodes = readTree(tree)
  const host = fieldOf(nodes, 'Host or IP')
  assert.equal(host.kind, 'EditText')
  assert.equal(host.name, '', 'only the placeholder shows')
  assert.equal(fieldOf(nodes, 'Port').name, '47100')
  assert.equal(fieldOf(nodes, 'Port').focus, true)
  assert.equal(fieldOf(nodes, 'Nope'), undefined)
})

test('leaves out what has no size, no name, or is the app or its window', () => {
  const names = readTree(tree).map((node) => node.name)
  assert.ok(!names.includes('Hidden'))
  assert.ok(!names.includes('Mousse'))
  assert.deepEqual(readTree(undefined), [])
  assert.deepEqual(readTree({ type: 'button', label: 'x', frame: 'bad' }), [])
})

const runtimes = JSON.stringify({ runtimes: [
  { name: 'iOS 17.5', version: '17.5', identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-17-5', isAvailable: true, supportedDeviceTypes: [{ identifier: 'iphone-15' }] },
  { name: 'iOS 18.2', version: '18.2', identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-18-2', isAvailable: true, supportedDeviceTypes: [{ identifier: 'iphone-16' }, { identifier: 'iphone-16-pro' }] },
  { name: 'iOS 18.4', version: '18.4', identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-18-4', isAvailable: false },
  { name: 'watchOS 11.2', version: '11.2', identifier: 'watch', isAvailable: true, platform: 'watchOS' },
] })

test('picks the newest available iOS runtime', () => {
  assert.equal(pickRuntime(runtimes), 'com.apple.CoreSimulator.SimRuntime.iOS-18-2')
  assert.throws(() => pickRuntime('{"runtimes":[]}'), /No available iOS/)
})

test('picks the newest plain iPhone the runtimes support', () => {
  const types = JSON.stringify({ devicetypes: [
    { name: 'iPhone 15', identifier: 'iphone-15' }, { name: 'iPhone 16 Pro Max', identifier: 'iphone-16-pro-max' },
    { name: 'iPhone 16', identifier: 'iphone-16' }, { name: 'iPhone 16 Pro', identifier: 'iphone-16-pro' }, { name: 'iPhone 17', identifier: 'iphone-17' },
    { name: 'iPad Pro', identifier: 'ipad' },
  ] })
  assert.equal(pickDeviceType(types, runtimes), 'iphone-16')
  assert.equal(pickDeviceType(types), 'iphone-17')
  assert.throws(() => pickDeviceType('{"devicetypes":[]}'), /No iPhone/)
})

test('compares versions by number', () => {
  assert.ok(compareVersions('18.10', '18.9') > 0)
  assert.equal(compareVersions('18', '18.0'), 0)
})

test('reads a simulator state, or none', () => {
  const json = JSON.stringify({ devices: { 'com.apple.CoreSimulator.SimRuntime.iOS-18-2': [{ udid: 'A', state: 'Booted' }] } })
  assert.equal(deviceState(json, 'A'), 'Booted')
  assert.equal(deviceState(json, 'B'), undefined)
})

test('finds the app process, and not another app or a dead entry', () => {
  const text = [
    'PID\tStatus\tLabel',
    '-\t0\tUIKitApplication:com.ryspa.mousse.client[1a2b][rb-legacy]',
    '4242\t0\tUIKitApplication:com.ryspa.mousse.clientx[9f]',
    '4321\t0\tUIKitApplication:com.ryspa.mousse.client[3c4d][rb-legacy]',
  ].join('\n')
  assert.equal(appPid(text, 'com.ryspa.mousse.client'), 4321)
  assert.equal(appPid(text.split('\n').slice(0, 3).join('\n'), 'com.ryspa.mousse.client'), undefined)
})

test('finds only this app\'s crash reports since the run began', () => {
  const since = new Date('2026-12-28T10:00:00Z')
  const report = (bundleID, timestamp) => JSON.stringify({ app_name: 'App', bundleID, timestamp }) + '\n{"body":1}'
  const files = [
    { name: 'App-2026-12-28-100500.ips', text: report('com.ryspa.mousse.client', '2026-12-28 10:05:00.00 +0000') },
    { name: 'App-2026-12-28-090000.ips', text: report('com.ryspa.mousse.client', '2026-12-28 09:00:00.00 +0000') },
    { name: 'Other-2026-12-28-100600.ips', text: report('com.example.other', '2026-12-28 10:06:00.00 +0000') },
    { name: 'broken.ips', text: 'not json com.ryspa.mousse.client' },
    { name: 'notes.txt', text: report('com.ryspa.mousse.client', '2026-12-28 10:07:00.00 +0000') },
  ]
  assert.deepEqual(crashReports(files, 'com.ryspa.mousse.client', since).map((file) => file.name), ['App-2026-12-28-100500.ips', 'broken.ips'])
})

test('reads the peers of established TCP connections from lsof', async () => {
  const { tcpPeers } = await import('./parse.mjs')
  const text = [
    'COMMAND  PID USER   FD   TYPE DEVICE SIZE/OFF NODE NAME',
    'App     4321 me    12u  IPv4 0x1      0t0  TCP 127.0.0.1:50211->127.0.0.1:47101 (ESTABLISHED)',
    'App     4321 me    13u  IPv6 0x2      0t0  TCP [::1]:50212->[::1]:4433 (ESTABLISHED)',
    'App     4321 me    14u  IPv4 0x3      0t0  TCP 127.0.0.1:61000 (LISTEN)',
  ].join('\n')
  assert.deepEqual(tcpPeers(text), [{ host: '127.0.0.1', port: 47101 }, { host: '::1', port: 4433 }])
  assert.deepEqual(tcpPeers(''), [])
})
