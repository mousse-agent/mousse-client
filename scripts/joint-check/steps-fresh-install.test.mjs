import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { ACCESS_GONE, checkFreshScenario, FRESH_ACTIONS, FRESH_SCENARIOS, FRESH_TRUTH, FRESH_WORDS, freshSay, missingFor, PLACEHOLDER, placeholdersLeft, SHARED } from './steps-fresh-install.mjs'
import { ACTIONS } from './steps.mjs'
import { StepFailed } from './step-tools.mjs'

const root = new URL('../../', import.meta.url)
const fast = { short: 200, long: 200, settle: 20, every: 1 }
const place = { group: 'Garden', groupId: 'g1', channel: 'general', channelId: 'c1', me: 'Ana' }

/** Every file under `path` (a file, or a folder of the app), as text. */
function sourceOf(path) {
  const full = new URL(path, root)
  if (!statSync(full).isDirectory()) return readFileSync(full, 'utf8')
  return readdirSync(full, { recursive: true }).filter((name) => /\.tsx?$/.test(name)).map((name) => readFileSync(join(fileURLToPath(full), name), 'utf8')).join('\n')
}

test('the eight cases of #502 are each covered, with the checks the bench can\'t make yet split off', () => {
  const names = FRESH_SCENARIOS.map((one) => one.name)
  for (const name of ['fresh-join', 'fresh-declined', 'fresh-other-key', 'fresh-other-cert', 'fresh-wrong-fingerprint', 'fresh-key-changed',
    'fresh-server-away', 'fresh-link-expired', 'fresh-review-expired', 'fresh-killed-at-check', 'fresh-trust-answer-lost', 'fresh-killed-before-join',
    'fresh-second-link', 'fresh-own-device', 'fresh-other-key-sent-nothing', 'fresh-key-changed-no-reads',
    'fresh-removed', 'fresh-device-removed', 'fresh-removed-while-away', 'fresh-removed-from-list', 'fresh-server-away-keeps']) assert.ok(names.includes(name), name)
  assert.equal(new Set(names).size, names.length)
})

test('every scenario is fit to run: clean start, known actions and words, ends on the server and on what the phone kept', () => {
  for (const scenario of FRESH_SCENARIOS) assert.deepEqual(checkFreshScenario(scenario), [], scenario.name)
})

test('the shared actions these scenarios use are in steps.mjs, which runs their own as they are', () => {
  for (const name of SHARED) assert.equal(typeof ACTIONS[name], 'function', name)
  for (const name of Object.keys(FRESH_ACTIONS)) assert.equal(ACTIONS[name], FRESH_ACTIONS[name], `${name} is another action in steps.mjs`)
})

test('a scenario that skips the clean start, the truth, the system check or the press of Ask to join is refused', () => {
  const ok = FRESH_SCENARIOS.find((one) => one.name === 'fresh-join')
  const without = (drop) => ({ name: 'x', steps: ok.steps.filter(([action, args]) => !drop(action, args)) })
  assert.match(checkFreshScenario(without((action) => action === 'fresh.clean-app')).join(), /clean app/)
  assert.match(checkFreshScenario({ name: 'x', steps: ok.steps.filter(([action]) => action !== 'phone.kept') }).join(), /what the phone kept/)
  assert.match(checkFreshScenario({ name: 'x', steps: [['fresh.clean-app'], ['fresh.sees', { words: 'askToJoin' }], ['phone.kept', { trusted: 0 }]] }).join(), /what the server holds/)
  assert.match(checkFreshScenario(without((action) => action === 'phone.system-check')).join(), /without the system check/)
  assert.match(checkFreshScenario(without((action, args) => action === 'fresh.press' && args.words === 'askToJoin')).join(), /before Ask to join/)
  assert.match(checkFreshScenario({ name: 'x', steps: [['fresh.clean-app'], ['link.hold', { via: 'server', direction: 'down' }], ['server.join-requests', { count: 0 }], ['phone.kept', { trusted: 0 }]] }).join(), /never releases/)
  assert.match(checkFreshScenario({ name: 'x', steps: [['fresh.clean-app'], ['fresh.sees', { words: 'nope' }], ['server.join-requests', { count: 0 }], ['phone.kept', { trusted: 0 }]] }).join(), /no words "nope"/)
})

test('the words on the screens now are still in the app', () => {
  for (const [key, entry] of Object.entries(FRESH_WORDS)) {
    if (entry.text.startsWith(PLACEHOLDER)) { assert.equal(entry.from, undefined, `${key}: a placeholder names no file`); continue }
    assert.ok(entry.from, `${key}: names the file it comes from`)
    const text = entry.inSource ?? entry.text.replace(/\{(\w+)\}/g, '${$1}')
    assert.ok(sourceOf(entry.from).includes(text), `${key}: "${text}" is not in ${entry.from}`)
  }
})

test('a placeholder never passes: no step may say it, and a scenario using one is not offered', async () => {
  FRESH_WORDS.later = { text: PLACEHOLDER + 'words for later' }
  try {
    assert.throws(() => freshSay({ place }, 'later'), StepFailed)
    await assert.rejects(FRESH_ACTIONS['fresh.not-offered'](fullWorld(), { words: 'later' }), StepFailed)
    const scenario = { name: 'x', needs: [], steps: [['fresh.clean-app'], ['fresh.sees', { words: 'later' }], ['server.join-requests', { count: 0 }], ['phone.kept', { trusted: 0 }]] }
    assert.ok(missingFor(fullWorld(), scenario).includes('the words "later" (not on the screens yet)'))
  } finally {
    delete FRESH_WORDS.later
  }
})

// Fails while the screens lack words: no scenario that uses them can run.
test('no placeholder words are left', () => {
  assert.deepEqual(placeholdersLeft(), [], 'take these from the screens of "Phone identity", then fill them in FRESH_WORDS')
})

/** A world with every part the scenarios ask for; what it answers is up to each test. */
function fullWorld(over = {}) {
  const fn = async () => {}
  return {
    place, timing: fast, links: { server: {} },
    phone: { clearData: fn, openUrl: fn, kept: async () => ({ profile: false, trusted: [], benchPlaced: false }), screen: async () => [], touch: fn, typeInto: fn, write: fn, setAirplane: fn, killApp: fn, openApp: fn, restart: fn, confirmSystem: fn, confirmation: 'pin' },
    fresh: { host: 'spaces.example', removeMember: fn, removeDevice: fn, memberPresent: async () => false, ownerReads: async () => true, link: async () => 'mousse://join/x', fingerprint: async () => 'f1', joinRequests: async () => 0, approve: fn, devices: async () => 1, reads: async () => 0, impostor: fn, rotateKey: fn, reviewTtlMs: 10 },
    server: { messages: async () => [] },
    ...over,
  }
}

test('missing parts of the world are named, and a world that placed a profile is never offered', () => {
  const join = FRESH_SCENARIOS.find((one) => one.name === 'fresh-join')
  const wordsOnly = (missing) => missing.filter((one) => !one.startsWith('the words'))
  assert.deepEqual(wordsOnly(missingFor(fullWorld(), join)), [])
  assert.ok(missingFor(fullWorld({ provision: {} }), join).some((one) => one.includes('without provision')))
  assert.ok(missingFor(fullWorld({ phone: { ...fullWorld().phone, confirmation: 'none' } }), join).some((one) => one.includes('"pin"')))
  assert.ok(missingFor(fullWorld({ fresh: undefined }), join).includes('fresh.link'))
  const other = FRESH_SCENARIOS.find((one) => one.name === 'fresh-other-key')
  assert.ok(missingFor(fullWorld({ fresh: { ...fullWorld().fresh, impostor: undefined } }), other).includes('fresh.impostor'))
})

test('the clean start refuses a world that placed a profile, and an app that still keeps something', async () => {
  await assert.rejects(FRESH_ACTIONS['fresh.clean-app'](fullWorld({ provision: {} })), /placed a profile/)
  const keeps = fullWorld({ phone: { ...fullWorld().phone, kept: async () => ({ profile: true, trusted: [], benchPlaced: false }) } })
  await assert.rejects(FRESH_ACTIONS['fresh.clean-app'](keeps), /still keeps/)
})

test('what the phone kept: whole trust or none, never half, never placed by the bench, the first fingerprint only', async () => {
  const world = (trusted, benchPlaced = false) => {
    const one = fullWorld({ phone: { ...fullWorld().phone, kept: async () => ({ profile: true, trusted, benchPlaced }) } })
    one.memo = new Map([['fingerprint', 'f1']])
    return one
  }
  const kept = FRESH_ACTIONS['phone.kept']
  await kept(world([{ host: 'spaces.example', fingerprint: 'f1' }]), { trusted: 1 })
  await kept(world([]), { trusted: 'none-or-whole' })
  await kept(world([{ host: 'spaces.example', fingerprint: 'f1' }]), { trusted: 'none-or-whole' })
  await assert.rejects(kept(world([{ host: 'spaces.example', fingerprint: 'f2' }]), { trusted: 1 }), StepFailed)
  await assert.rejects(kept(world([{ host: 'spaces.example' }]), { trusted: 'none-or-whole' }), StepFailed)
  await assert.rejects(kept(world([{ host: 'spaces.example', fingerprint: 'f1' }], true), { trusted: 1 }), StepFailed)
})

test('a count on the server must still hold after the settle: a late join request fails it', async () => {
  let reads = 0
  const world = fullWorld({ fresh: { ...fullWorld().fresh, joinRequests: async () => (reads++ < 1 ? 0 : 1) } })
  await assert.rejects(FRESH_ACTIONS['server.join-requests'](world, { count: 0 }), /then 1/)
})

test('a press of words that are not offered fails, never passes', async () => {
  const world = fullWorld({ phone: { ...fullWorld().phone, screen: async () => [{ name: 'Ask to join', enabled: false }] } })
  await assert.rejects(FRESH_ACTIONS['fresh.press'](world, { words: 'askToJoin' }), StepFailed)
})

test('every truth action is one of the fresh-install actions', () => {
  for (const name of FRESH_TRUTH) assert.equal(typeof FRESH_ACTIONS[name], 'function', name)
})

test('a check the bench cannot make yet stands in a scenario of its own, never in one that proves more', () => {
  for (const scenario of FRESH_SCENARIOS) {
    const later = scenario.steps.filter(([action]) => action === 'server.reads' || action === 'impostor.contacts')
    if (later.length) assert.match(scenario.name, /-(no-reads|sent-nothing)$/, scenario.name)
  }
})

test('losing access ends on the server or the owner\'s other device, after the phone showed it and offered no box', () => {
  for (const name of ['fresh-removed', 'fresh-device-removed', 'fresh-removed-while-away']) {
    const { steps } = FRESH_SCENARIOS.find((one) => one.name === name)
    const actions = steps.map(([action]) => action)
    const removed = actions.findIndex((action) => action === 'fresh.remove-member' || action === 'fresh.remove-device')
    assert.ok(removed > 0, name)
    assert.ok(actions.slice(removed).includes('fresh.no-message-box'), `${name}: offers no way to send afterwards`)
    assert.ok(actions.slice(removed).includes('fresh.text-gone'), `${name}: what it read leaves the screen`)
    assert.ok(actions.slice(-3).some((action) => ['server.messages', 'server.member', 'server.devices', 'owner.keeps-access'].includes(action)), `${name}: ends on the server or the owner's device`)
  }
})

test('a message box still offered after the removal fails the step, and what was read coming back fails it too', async () => {
  const box = fullWorld({ phone: { ...fullWorld().phone, screen: async () => [{ name: 'Message #general', kind: 'android.widget.EditText', enabled: true }] } })
  await assert.rejects(FRESH_ACTIONS['fresh.no-message-box'](box), /still offers a message box/)
  let looks = 0
  const back = fullWorld({ phone: { ...fullWorld().phone, screen: async () => (looks++ === 0 ? [] : [{ name: 'Before the removal', enabled: true }]) } })
  await assert.rejects(FRESH_ACTIONS['fresh.text-gone'](back, { text: 'Before the removal' }), /came back/)
})

test('the parts that say access is gone are still in the app', () => {
  for (const { part, from, inSource, sourceFrom } of ACCESS_GONE) {
    assert.ok(sourceOf(sourceFrom ?? from).includes(inSource ?? part), `${part}: not in ${sourceFrom ?? from}`)
  }
  assert.ok(sourceOf('src/ui/groups/GroupsTree.tsx').includes('`Group info for ${label}${problem ? `, not reachable right now: ${problem}` : \'\'}`'), 'the row label of GroupsTree.tsx changed')
})

test('a tap on the old row records how long the saved text showed before the refusal, and does not fail on it', async () => {
  let looks = 0
  const screens = [[{ name: 'Expand Garden', enabled: true }], [{ name: 'Open #general', enabled: true }], [{ name: 'Read before the list' }], [{ name: 'Read before the list' }], [{ name: 'You no longer have access.' }]]
  const world = fullWorld({ phone: { ...fullWorld().phone, screen: async () => screens[Math.min(looks++, screens.length - 1)], touch: async () => {} } })
  const seen = await FRESH_ACTIONS['fresh.tap-old-row'](world, { text: 'Read before the list' })
  assert.equal(seen.seen, true)
  assert.ok(seen.toMs >= seen.fromMs)
  assert.deepEqual(world.observations, [seen])
})

test('a tap on the old row with no refusal at all fails', async () => {
  const world = fullWorld({ phone: { ...fullWorld().phone, screen: async () => [{ name: 'Open #general', enabled: true }, { name: 'Read before the list' }], touch: async () => {} } })
  await assert.rejects(FRESH_ACTIONS['fresh.tap-old-row'](world, { text: 'Read before the list' }), /access is gone/)
})

test('a row that comes back without saying access is gone fails; one marked Not allowed passes', async () => {
  const marked = fullWorld({ phone: { ...fullWorld().phone, screen: async () => [{ name: 'Group info for Garden, not reachable right now: Not allowed', enabled: true }] } })
  await FRESH_ACTIONS['fresh.row-gone-or-refused'](marked)
  const plain = fullWorld({ phone: { ...fullWorld().phone, screen: async () => [{ name: 'Group info for Garden', enabled: true }] } })
  await assert.rejects(FRESH_ACTIONS['fresh.row-gone-or-refused'](plain), StepFailed)
})

test('while only the server is away, a refusal on screen fails the kept text', async () => {
  const world = fullWorld({ phone: { ...fullWorld().phone, screen: async () => [{ name: 'Kept while away' }, { name: 'This device is no longer allowed in this Group.' }] } })
  await assert.rejects(FRESH_ACTIONS['fresh.text-kept'](world, { text: 'Kept while away' }), /access is gone/)
})

test('a trust without its system check passes only where the step says why, right before that', () => {
  const press = (then) => ['fresh.press', { words: 'trust', ...(then ? { then } : {}) }]
  const end = [['server.join-requests', { count: 0 }], ['phone.kept', { trusted: 0 }]]
  const shape = (...middle) => checkFreshScenario({ name: 'x', steps: [['fresh.clean-app'], ...middle, ...end] }).join()
  // By accident: a kill or the ran-out words after a plain yes.
  assert.match(shape(press(), ['phone.kill']), /without the system check/)
  assert.match(shape(press(), ['fresh.sees', { words: 'reviewExpired' }]), /without the system check/)
  // Said, but not what follows.
  assert.match(shape(press('kill'), ['fresh.sees', { words: 'reviewExpired' }]), /without the system check/)
  assert.match(shape(press('ran-out'), ['phone.kill']), /without the system check/)
  // Meant.
  assert.doesNotMatch(shape(press('kill'), ['phone.kill']), /system check/)
  assert.doesNotMatch(shape(press('ran-out'), ['fresh.sees', { words: 'reviewExpired' }]), /system check/)
  // fresh-killed-before-join without its check is caught, though a kill follows.
  const before = FRESH_SCENARIOS.find((one) => one.name === 'fresh-killed-before-join')
  assert.match(checkFreshScenario({ name: 'x', steps: before.steps.filter(([action]) => action !== 'phone.system-check') }).join(), /without the system check/)
  // Only the two scenarios that mean it skip the check.
  const skipping = FRESH_SCENARIOS.filter((one) => one.steps.some(([action, args]) => action === 'fresh.press' && args?.then)).map((one) => one.name)
  assert.deepEqual(skipping.sort(), ['fresh-killed-at-check', 'fresh-review-expired'])
})
