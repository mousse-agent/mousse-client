import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chosen, parseArgs, prerequisites } from './run-ios.mjs'
import { SCENARIOS } from './steps.mjs'

test('a check needs only the desktop checkout; a run needs its builds and a place for its output', () => {
  assert.equal(parseArgs(['--check', '--desktop', 'd']).check, true)
  assert.throws(() => parseArgs(['--check']), /--desktop is needed/)
  assert.throws(() => parseArgs(['--desktop', 'd', '--app', 'a', '--xctestrun', 'x']), /--out is needed/)
  assert.throws(() => parseArgs(['--desktop']), /needs a value/)
  assert.throws(() => parseArgs(['--desktop', 'd', '--check', '--fast']), /Unknown argument: --fast/)
  assert.throws(() => parseArgs(['--check', '--desktop', 'd', '--scenarios', 'confirm,fly']), /Unknown scenarios: fly/)
})

test('without names, every scenario runs but the slow ones; --slow adds them; names choose exactly', () => {
  const all = chosen({ scenarios: [], slow: false }).map((one) => one.name)
  assert.ok(!all.includes('expiry') && !all.includes('approval-unanswered'))
  assert.equal(all.length, SCENARIOS.filter((one) => !one.slow).length)
  assert.equal(SCENARIOS.filter((one) => one.slow).length, 2)
  assert.ok(chosen({ scenarios: [], slow: true }).some((one) => one.name === 'expiry'))
  assert.deepEqual(chosen({ scenarios: ['decline', 'confirm'], slow: false }).map((one) => one.name), ['confirm', 'decline'])
})

const mac = { platform: 'darwin', arch: 'arm64', node: '22.11.0' }
const runtimes = JSON.stringify({ runtimes: [{ name: 'iOS 18.2', version: '18.2', identifier: 'rt', isAvailable: true }] })
const run = async (command, args) => (args.includes('runtimes') ? runtimes : '/usr/bin/xcodebuild')

test('on a ready Mac with the bench and its joint module, nothing is missing', async () => {
  assert.deepEqual(await prerequisites({ desktop: '/d', check: true }, { ...mac, run, exists: () => true }), [])
})

test('each missing piece is named, with whose it is', async () => {
  const problems = await prerequisites({ desktop: '/d', check: false, app: '/a.app', xctestrun: '/x.xctestrun' }, {
    platform: 'linux', arch: 'x64', node: '20.1.0', run, exists: (path) => path.replaceAll('\\', '/').endsWith('groups-bench/phone.mjs'),
  })
  assert.equal(problems.length, 5)
  assert.match(problems[0], /Apple silicon is needed \(this is linux x64\)/)
  assert.match(problems[1], /Node 22/)
  assert.match(problems[2], /joint\.mjs yet .*desktop lead/)
  assert.match(problems[3], /no simulator app/)
  assert.match(problems[4], /no XCUITest driver build/)
})

test('a Mac without a simulator runtime or Xcode says so', async () => {
  const bare = async () => { throw new Error('xcrun: error: unable to find utility') }
  const problems = await prerequisites({ desktop: '/d', check: true }, { ...mac, run: bare, exists: () => true })
  assert.equal(problems.length, 2)
  assert.match(problems[0], /no iOS simulator/)
  assert.match(problems[1], /xcodebuild is not installed/)
})

test('no bench at all is named before its module', async () => {
  const problems = await prerequisites({ desktop: '/d', check: true }, { ...mac, run, exists: () => false })
  assert.deepEqual(problems.map((one) => one.slice(0, 20)), ['no Groups bench in /'.slice(0, 20)])
})

test('run-ios offers no fresh-install scenario, named or not, and says so', () => {
  assert.throws(() => parseArgs(['--check', '--desktop', 'd', '--scenarios', 'confirm,fresh-join']), /run-ios does not offer fresh-join: a fresh install/)
  assert.ok(!chosen({ scenarios: [], slow: true }).some((one) => one.name.startsWith('fresh-')))
})
