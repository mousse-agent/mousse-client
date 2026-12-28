import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { ACTIONS, checkScenario, confirmationLine, lineReport, NAMED_ONLY, NotOffered, runScenario, SCENARIOS, SIMULATED, StepFailed, WORDS } from './steps.mjs'
import { sourceText, WORD_FILES } from './words.mjs'

const fast = { short: 300, long: 300, settle: 30, every: 1 }
const place = { group: 'Garden', groupId: 'g1', channel: 'general', channelId: 'c1', bot: 'Researcher' }

/**
 * A toy of the three sides, only to drive the steps through their plumbing: a phone screen that walks to the sheet, a
 * computer that keeps requests and adds on Add with a yes, and a server that counts bots. It decides nothing real.
 */
function toyWorld({ crashes = '' } = {}) {
  const state = { at: 'groups', words: undefined, requests: [], bots: 0, yes: undefined, pictures: [], touched: [] }
  const link = { calls: [], hold(d) { this.calls.push(['hold', d]) }, drop(d) { this.calls.push(['drop', d]) }, release(d) { this.calls.push(['release', d]) }, cut() { this.calls.push(['cut']) }, refuse(on) { this.calls.push(['refuse', on]) }, waiting: () => 0 }
  const say = (key) => WORDS[key].replaceAll('{bot}', place.bot).replaceAll('{computer}', 'Studio')
  const n = (name) => ({ name, kind: 'button', enabled: true, x: 1, y: 1 })
  const phone = {
    seenBy: 'phone screen',
    async screen() {
      const words = state.words ? [n(say(state.words))] : []
      switch (state.at) {
        case 'groups': return [n('Group info for Garden')]
        case 'info': return [n('Add your bot')]
        case 'sheet': return [n('Your bots on Studio'), n('Researcher Runs on Studio'), ...words]
        case 'bot': return [n('#general'), n('Add to #general'), ...words]
        default: return words
      }
    },
    async touch(node) {
      state.touched.push(node.name)
      if (node.name === 'Group info for Garden') state.at = 'info'
      else if (node.name === 'Add your bot') state.at = 'sheet'
      else if (node.name.startsWith('Researcher')) state.at = 'bot'
      else if (node.name === 'Add to #general') { state.requests.push({ opId: 'op1' }); state.words = 'confirm' }
    },
    async tap(name) { const node = (await this.screen()).find((one) => one.name === name); if (!node) throw new Error(`no ${name}`); await this.touch(node) },
    async picture(path) { state.pictures.push(path) },
    async crashes() { return crashes },
  }
  const computer = {
    name: 'Studio',
    async requests() { return state.requests },
    answerSystemCheck(yes) { state.yes = yes },
    async pressAdd() {
      if (!state.requests.length) return
      state.requests = []
      if (state.yes) { state.bots = 1; state.words = 'added' } else state.words = 'notConfirmed'
    },
    async decline() { state.requests = []; state.words = 'notConfirmed' },
  }
  const server = { async bots() { return Array.from({ length: state.bots }, (_, i) => ({ botId: 'b' + i })) } }
  return { world: { phone, computer, server, link, place, timing: fast }, state, link }
}

function recorder() {
  const lines = []
  return { lines, async step(name, seenBy, act) { lines.push([name, seenBy]); return act() } }
}

test('every scenario is fit to run, and each name is used once', () => {
  assert.deepEqual(SCENARIOS.flatMap(checkScenario), [])
  assert.equal(new Set(SCENARIOS.map((one) => one.name)).size, SCENARIOS.length)
})

test('the scenarios asked for are all there', () => {
  const names = SCENARIOS.map((one) => one.name)
  for (const name of ['confirm', 'decline', 'expiry', 'access-removed-before-confirm', 'access-removed-after-confirm', 'lost-add-answer', 'lost-final-answer', 'reconnect', 'phone-restart', 'phone-killed-before-send', 'computer-restart-before-confirm', 'computer-restart-after-commit']) {
    assert.ok(names.includes(name), name)
  }
})

test('a scenario of the wrong shape is refused before anything runs', () => {
  const problems = checkScenario({ name: 'bad', steps: [['link.hold', { direction: 'up' }], ['phone.fly'], ['phone.sees', { words: 'nope' }], ['computer.add']] })
  assert.deepEqual(problems, [
    'bad: unknown action phone.fly',
    'bad: does not end with a server check',
    'bad: no words "nope"',
    'bad: holds up to the computer and never releases it',
  ])
  assert.deepEqual(checkScenario({ name: 'quiet', steps: [['server.bots', { count: 0 }]] }), ['quiet: never checks what the phone says'])
})

test('the words are those the app says, each in the file it names', () => {
  for (const [key, template] of Object.entries(WORDS)) {
    const file = WORD_FILES[key]
    assert.ok(file, `${key} names no file`)
    const source = readFileSync(new URL('../../' + file, import.meta.url), 'utf8')
    assert.ok(source.includes(sourceText(key)), `${key}: "${sourceText(key)}" is not in ${file}`)
  }
})

test('confirm runs through phone, computer and server, in order, each seen by its side', async () => {
  const { world, state } = toyWorld()
  const report = recorder()
  await runScenario(world, SCENARIOS.find((one) => one.name === 'confirm'), { report })
  assert.equal(state.bots, 1)
  assert.deepEqual(report.lines.map(([name]) => name.split(': ')[1].split(' ')[0]), ['phone.ask', 'phone.sees', 'computer.requests', 'computer.system-check', 'computer.add', 'phone.sees', 'server.bots'])
  assert.deepEqual([...new Set(report.lines.map(([, seenBy]) => seenBy))], ['phone screen', 'the desktop app', 'the Spaces server'])
  assert.deepEqual(state.touched, ['Group info for Garden', 'Add your bot', 'Researcher Runs on Studio', '#general', 'Add to #general'])
})

test('decline ends with no bot and no request', async () => {
  const { world, state } = toyWorld()
  await runScenario(world, SCENARIOS.find((one) => one.name === 'decline'), { report: recorder() })
  assert.equal(state.bots, 0)
})

test('a failed step stops the scenario, keeps a picture, and still releases the link and resets', async () => {
  const { world, state, link } = toyWorld()
  world.computer.pressAdd = async () => {} // the computer never adds
  let reset = 0
  await assert.rejects(
    runScenario(world, SCENARIOS.find((one) => one.name === 'confirm'), { report: recorder(), reset: async () => { reset++ }, pictures: '/pics' }),
    (error) => error instanceof StepFailed && /the phone says "Researcher was added."/.test(error.message),
  )
  assert.deepEqual(state.pictures, ['/pics/confirm.png'])
  assert.equal(reset, 1)
  assert.deepEqual(link.calls, [['refuse', false], ['release', 'up'], ['release', 'down']])
  assert.equal(state.bots, 0)
})

test('a crash of the phone app fails a scenario whose steps all passed', async () => {
  const { world } = toyWorld({ crashes: 'App-1.ips\n{...}' })
  await assert.rejects(runScenario(world, SCENARIOS.find((one) => one.name === 'decline'), { report: recorder() }), /crashed/)
})

test('a reset that fails is reported when the steps passed', async () => {
  const { world } = toyWorld()
  await assert.rejects(runScenario(world, SCENARIOS.find((one) => one.name === 'decline'), { report: recorder(), reset: async () => { throw new Error('left a simulator') } }), /left a simulator/)
})

test('the server check catches a bot that comes late, after the count was right', async () => {
  let reads = 0
  const world = { place, timing: fast, server: { async bots() { return reads++ === 0 ? [{}] : [{}, {}] } } }
  await assert.rejects(ACTIONS['server.bots'](world, { count: 1 }), /had 1 bot\(s\), then 2/)
})

test('the server check waits for the count, and fails when it never comes', async () => {
  const world = { place, timing: fast, server: { async bots() { return [] } } }
  await ACTIONS['server.bots'](world, { count: 0 })
  await assert.rejects(ACTIONS['server.bots'](world, { count: 1 }), StepFailed)
})

test('no add may be offered without Full access, for the whole of the wait', async () => {
  let looks = 0
  const phone = { async screen() { return looks++ < 3 ? [] : [{ name: 'Add your bot', enabled: true }] } }
  await assert.rejects(ACTIONS['phone.offers-no-add']({ phone, timing: { ...fast, settle: 200 } }), /still offers "Add your bot"/)
})

test('phone.sees takes any of several words', async () => {
  const phone = { async screen() { return [{ name: WORDS.expired.replace('{computer}', 'Studio'), enabled: true }] } }
  await ACTIONS['phone.sees']({ phone, place, computer: { name: 'Studio' }, timing: fast }, { words: ['notConfirmed', 'expired'] })
})

test('the line report says first what is simulated, and marks a failure', async () => {
  const lines = []
  const report = lineReport((line) => lines.push(line), { phone: { confirmation: 'none' } })
  assert.equal(lines[0], [...SIMULATED, confirmationLine({ confirmation: 'none' })].join('\n'))
  assert.match(lines[0], /NO PROMPT: the phone has no screen lock/)
  assert.match(lines[0], /SIMULATED: the computer's system confirmation/)
  await report.step('one', 'phone screen', async () => 1)
  await assert.rejects(report.step('two', 'the desktop app', async () => { throw new Error('no') }))
  assert.match(lines[1], /^ok {3}one \(phone screen, \d+ ms\)$/)
  assert.equal(lines[2], 'FAIL two (the desktop app): no')
})

test('fresh-install scenarios run only when named: none in the default set, each fit to run by its own check', () => {
  assert.ok(NAMED_ONLY.length > 0)
  assert.ok(NAMED_ONLY.every((one) => one.kind === 'fresh'))
  assert.ok(!SCENARIOS.some((one) => one.kind === 'fresh' || NAMED_ONLY.some((named) => named.name === one.name)))
  assert.deepEqual(NAMED_ONLY.flatMap(checkScenario), [])
  assert.match(checkScenario({ name: 'x', kind: 'fresh', steps: [['server.join-requests', { count: 0 }], ['phone.kept', { trusted: 0 }]] }).join(), /clean app/)
})

test('a fresh-install scenario this world does not offer throws NotOffered before any step, and never passes', async () => {
  const { world } = toyWorld()
  const report = recorder()
  const scenario = NAMED_ONLY.find((one) => one.name === 'fresh-join')
  await assert.rejects(runScenario(world, scenario, { report }), (error) => error instanceof NotOffered && error.missing.length > 0 && /not offered yet/.test(error.message))
  assert.deepEqual(report.lines, [])
})
