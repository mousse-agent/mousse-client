import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ACTIONS, checkScenario, NotOffered, runScenario, SCENARIOS, StepFailed } from './steps.mjs'

const fast = { short: 300, long: 300, settle: 30, every: 1 }
const place = { group: 'Garden', groupId: 'g1', channel: 'general', channelId: 'c1', bot: 'Helper', botId: 'bot1', me: 'Ann' }
const n = (name) => ({ name, kind: 'button', enabled: true, x: 1, y: 1 })
const link = () => ({ calls: [], hold(d) { this.calls.push(['hold', d]) }, drop(d) { this.calls.push(['drop', d]) }, release(d) { this.calls.push(['release', d]) }, cut() { this.calls.push(['cut']) }, refuse(on) { this.calls.push(['refuse', on]) }, waiting: () => 1 })
const recorder = () => { const lines = []; return { lines, async step(name, seenBy, act) { lines.push([name, seenBy]); return act() } } }

/** A toy of a private conversation between the phone (Ann), Bea and Cy on one server. It only drives the plumbing. */
function privateWorld() {
  const state = { at: 'channel', who: false, readers: false, messages: [], conversations: 0 }
  // Each message has the ID the server gave it, as a receipt and every reader name it.
  // Each message has the ID the server gave it. A member's send gives the receipt of the real answer's shape
  // ({ intent, conversationId, receipt: { groupId, channelId, clientMessageId, messageId, sequence } }, as person() takes it apart).
  const say = (from, text) => {
    if (!state.conversations) state.conversations = 1
    const messageId = `m${state.messages.length + 1}`
    state.messages.push({ from, text, messageId })
    return { groupId: 'g1', channelId: 'c1', clientMessageId: `c${state.messages.length}`, messageId, sequence: String(state.messages.length) }
  }
  const phone = {
    seenBy: 'phone screen',
    async screen() {
      if (state.who) return [n('Bea'), n('Cy'), n('Done')]
      if (state.at === 'channel') return [n('#general'), n('Write privately'), n('Private conversations'), ...(state.readers ? [n('Only Ann, Bea and the Group owner can read this.')] : [])]
      if (state.at === 'list') return [n(`Private Bea: ${state.messages.at(-1)?.text ?? ''}`)]
      return [n('Private conversation'), ...state.messages.map((one) => n(one.text))]
    },
    async touch(node) {
      if (node.name === 'Write privately') state.who = true
      else if (node.name === 'Done') { state.who = false; state.readers = true }
      else if (node.name === 'Private conversations') state.at = 'list'
      else if (node.name.startsWith('Private Bea')) state.at = 'conversation'
    },
    async tap(name) { const node = (await this.screen()).find((one) => one.name === name); if (!node) throw new Error(`no ${name}`); await this.touch(node) },
    async write(text) { say('Ann', text) },
    async crashes() { return '' },
    async picture() {},
  }
  const member = (name, inside) => ({
    name,
    async privateConversations() { if (!inside()) return []; return state.conversations ? [{ conversationId: 'p1', messages: state.messages.map(({ text, messageId }) => ({ text, messageId })) }] : [] },
    async privateSend({ text }) { return say(name, text) },
    async privateUnread() { return inside() ? 1 : 0 },
  })
  const server = {
    async private() { return { conversations: state.conversations, messages: state.messages.length } },
    async privateMessages() { return state.messages.map(({ messageId }) => ({ messageId })) },
  }
  const links = { computer: link(), server: link() }
  // The desktop app as a party: its person, the owner, reads the conversation; it shows only what was sent.
  const desktopSide = {
    shown: [],
    async openList() {},
    async waitShown(text) { if (!state.messages.some((one) => one.text === text)) throw new StepFailed(`the desktop shows "${text}" by itself: not within 0 s`); return 3 },
    async open(text) { if (!state.messages.some((one) => one.text === text)) throw new StepFailed(`no row of "${text}"`) },
    async shownTimes(text) { return state.messages.filter((one) => one.text === text).length },
    async reply(text) { say('Mina', text) },
    async conversations() { return state.conversations ? [{ conversationId: 'p1', messages: state.messages.map(({ text, messageId }) => ({ text, messageId })) }] : [] },
    async removeMember() { state.removed = true },
  }
  return { world: { phone, people: { b: member('Bea', () => true), c: member('Cy', () => false) }, server, links, place, timing: fast, desktopSide }, state, links }
}

/** A toy of the bot owner's OK: Bea asks, the phone decides, the computer runs the action on an OK. */
function approvalWorld({ confirmation = 'none' } = {}) {
  const state = { requests: new Map(), runs: new Map(), next: 1, checks: [] }
  const open = () => [...state.requests.entries()].filter(([, one]) => one.state === 'open')
  const phone = {
    seenBy: 'phone screen', confirmation,
    async screen() { return [n('#general'), n('Write privately'), ...(open().length ? [n('Helper wants to do this.'), n('Allow Once'), n('Reject')] : [])] },
    async touch(node) {
      const [id, one] = open().at(-1) ?? []
      if (!one) return
      if (node.name === 'Allow Once') { one.state = 'ran'; state.runs.set(id, (state.runs.get(id) ?? 0) + 1) }
      if (node.name === 'Reject') one.state = 'refused'
    },
    async tap(name) { const node = (await this.screen()).find((one) => one.name === name); if (!node) throw new Error(`no ${name}`); await this.touch(node) },
    async confirmSystem(how) { state.checks.push(how); return confirmation },
    async crashes() { return '' },
    async picture() {},
  }
  const b = { name: 'Bea', async askBot() { const id = 'q' + state.next++; state.requests.set(id, { state: 'open' }); return { requestId: id } }, async requests() { return [...state.requests.keys()] } }
  const c = { name: 'Cy', async requests() { return [] } }
  const computer = { name: 'Studio', async runs(id) { return state.runs.get(id) ?? 0 } }
  const server = { async request(id) { return { state: state.requests.get(id).state } } }
  return { world: { phone, people: { b, c }, computer, server, links: { server: link() }, place, timing: fast }, state }
}

test('the private and approval scenarios asked for are all there, and fit to run', () => {
  const names = SCENARIOS.map((one) => one.name)
  for (const name of ['private-start', 'private-phone-removed', 'private-other-removed', 'private-lost-send-answer', 'private-reconnect', 'private-restart',
    'approval-ok-then-reject', 'approval-unanswered', 'approval-right-taken', 'approval-stale-card', 'approval-lost-ok-answer']) assert.ok(names.includes(name), name)
  assert.deepEqual(SCENARIOS.flatMap(checkScenario), [])
})

test('a private or approval scenario must end with what another member sees too', () => {
  const steps = [['phone.sees', { words: 'messageGone' }], ['server.private', { conversations: 0, messages: 0 }]]
  assert.deepEqual(checkScenario({ name: 'x', kind: 'private', steps }), ['x: does not end with what another member sees'])
  assert.deepEqual(checkScenario({ name: 'x', kind: 'private', steps: [...steps.slice(0, 1), ['people.private', { who: 'c', conversations: 0 }]] }), ['x: does not end with a server check'])
})

test('an OK goes with the phone\'s system check, and a plain no never does', () => {
  const end = [['phone.sees', { words: 'wantsTo' }], ['computer.runs', { ref: 'r1', count: 0 }], ['people.requests', { who: 'c', count: 0 }]]
  assert.deepEqual(checkScenario({ name: 'x', kind: 'approval', steps: [['phone.decide', { yes: true }], ...end] }), ['x: an OK without the system check after it'])
  assert.deepEqual(checkScenario({ name: 'x', kind: 'approval', steps: [['phone.decide', { yes: false }], ['phone.system-check', {}], ...end] }), ['x: a plain no asks for no system check'])
})

test('a hold of the link to the server must be released too', () => {
  const steps = [['link.hold', { via: 'server', direction: 'down' }], ['link.release', { direction: 'down' }], ['phone.sees', { words: 'messageGone' }], ['server.private', { conversations: 0, messages: 0 }], ['people.private', { who: 'c', conversations: 0 }]]
  assert.deepEqual(checkScenario({ name: 'x', kind: 'private', steps }), ['x: holds down to the server and never releases it'])
})

test('private-start runs through the phone, Bea, Cy and the server', async () => {
  const { world, state } = privateWorld()
  const report = recorder()
  await runScenario(world, SCENARIOS.find((one) => one.name === 'private-start'), { report })
  assert.deepEqual(state.messages.map((one) => one.text), ['Lunch at noon', 'Noon works'])
  assert.ok(report.lines.some(([, seenBy]) => seenBy === "another member's own device"))
})

test('a third member who sees the conversation fails the step', async () => {
  const { world } = privateWorld()
  world.people.c.privateConversations = async () => [{ conversationId: 'p1', messages: [] }]
  await assert.rejects(ACTIONS['people.private'](world, { who: 'c', conversations: 0, unread: 0 }), /Cy sees .*last seen: 1 conversation/)
})

test('a third member whose count shows it fails the step, even with no conversation listed', async () => {
  const { world } = privateWorld()
  world.people.c.privateUnread = async () => 1
  await assert.rejects(ACTIONS['people.private'](world, { who: 'c', conversations: 0, unread: 0 }), /last seen: 1 unread/)
})

test('one taken out must be refused, and a member who is not is no pass', async () => {
  const { world } = privateWorld()
  world.people.b.privateConversations = async () => { throw { code: 'access_denied' } }
  await ACTIONS['people.private'](world, { who: 'b', refused: true })
  const { world: other } = privateWorld()
  await assert.rejects(ACTIONS['people.private'](other, { who: 'b', refused: true }), /not refused/)
})

test('a send from one taken out must be refused by the server', async () => {
  const { world, state } = privateWorld()
  state.conversations = 1
  await assert.rejects(ACTIONS['people.send-private'](world, { who: 'b', text: 'Still here', refused: true }), /could still send/)
  world.people.b.privateSend = async () => { throw { code: 'access_denied' } }
  await ACTIONS['people.send-private'](world, { who: 'b', text: 'Still here', refused: true })
})

test('an unrelated error in place of the refusal fails and names its code, also a crash or an empty answer', async () => {
  for (const code of ['timeout', 'unavailable', 'offline', 'invalid_request', 'cannot_check', 'not_available']) {
    const { world } = privateWorld()
    world.people.b.privateConversations = async () => { throw { code } }
    await assert.rejects(ACTIONS['people.private'](world, { who: 'b', refused: true }), new RegExp(`not a refusal of access \\(${code}\\)`))
    const { world: sending, state } = privateWorld()
    state.conversations = 1
    sending.people.b.privateSend = async () => { throw { code } }
    await assert.rejects(ACTIONS['people.send-private'](sending, { who: 'b', text: 'Still here', refused: true }), new RegExp(`not for lost access \\(${code}\\)`))
  }
  const { world: crashed } = privateWorld()
  crashed.people.b.privateConversations = async () => { throw new Error('the client ended') }
  await assert.rejects(ACTIONS['people.private'](crashed, { who: 'b', refused: true }), /no code: the client ended/)
  const { world: empty } = privateWorld()
  empty.people.b.privateConversations = async () => []
  await assert.rejects(ACTIONS['people.private'](empty, { who: 'b', refused: true }), /not refused: 0 conversation/)
  await assert.rejects(ACTIONS['people.send-private'](empty, { who: 'b', text: 'Still here', refused: true }), /no conversation to answer in/)
})

test('the same text under another message ID fails, on a reader and on the server', async () => {
  const { world: one, state: held } = privateWorld()
  held.conversations = 1
  held.messages.push({ text: 'Hi', messageId: 'm1' })
  await ACTIONS['people.private'](one, { who: 'b', conversations: 1, messages: ['Hi'] })
  held.messages[0].messageId = 'm9'
  await assert.rejects(ACTIONS['people.private'](one, { who: 'b', conversations: 1, messages: ['Hi'] }), /holds "Hi" as m9, not as m1/)
  const { world: two, state: other } = privateWorld()
  other.conversations = 1
  other.messages.push({ text: 'Hi', messageId: 'm1' })
  await ACTIONS['people.private'](two, { who: 'b', conversations: 1, messages: ['Hi'] })
  two.server.privateMessages = async () => [{ messageId: 'm2' }]
  await assert.rejects(ACTIONS['server.private'](two, { conversations: 1, messages: 1 }), /missing \["m1"\], extra \["m2"\]/)
})

test('a receipt with no message ID, or with the ID of another text, fails', async () => {
  const { world, state } = privateWorld()
  state.conversations = 1
  world.people.b.privateSend = async () => ({})
  await assert.rejects(ACTIONS['people.send-private'](world, { who: 'b', text: 'Noon works' }), /receipt names no message ID/)
  const { world: again, state: held } = privateWorld()
  held.conversations = 1
  held.messages.push({ text: 'Hi', messageId: 'm1' })
  await ACTIONS['people.private'](again, { who: 'b', conversations: 1, messages: ['Hi'] })
  again.people.b.privateSend = async () => ({ messageId: 'm1' })
  await assert.rejects(ACTIONS['people.send-private'](again, { who: 'b', text: 'Other words' }), /gives "Other words" the ID of "Hi"/)
})

test('a second copy fails: the same ID twice on a reader, or on the server', async () => {
  const { world, state } = privateWorld()
  state.conversations = 1
  state.messages.push({ text: 'Hi', messageId: 'm1' })
  world.people.b.privateConversations = async () => [{ conversationId: 'p1', messages: [{ text: 'Hi', messageId: 'm1' }, { text: 'Hi', messageId: 'm1' }] }]
  await assert.rejects(ACTIONS['people.private'](world, { who: 'b', conversations: 1, messages: ['Hi', 'Hi'] }), /one message ID twice/)
  const { world: two, state: other } = privateWorld()
  other.conversations = 1
  other.messages.push({ text: 'Hi', messageId: 'm1' })
  await ACTIONS['people.private'](two, { who: 'b', conversations: 1, messages: ['Hi'] })
  two.server.private = async () => ({ conversations: 1, messages: 1 })
  two.server.privateMessages = async () => [{ messageId: 'm1' }, { messageId: 'm1' }]
  await assert.rejects(ACTIONS['server.private'](two, { conversations: 1, messages: 1 }), /holds one message ID twice/)
})

test('the first-send retry: one message, one ID, on the server and the reader; not offered without the server\'s IDs', async () => {
  const { world, state } = privateWorld()
  const report = recorder()
  await runScenario(world, SCENARIOS.find((one) => one.name === 'private-lost-first-send'), { report })
  assert.deepEqual(state.messages.map((one) => one.text), ['First words'])
  const { world: bare } = privateWorld()
  delete bare.server.privateMessages
  await assert.rejects(runScenario(bare, SCENARIOS.find((one) => one.name === 'private-lost-first-send'), { report: recorder() }), (error) => error instanceof NotOffered && /server.privateMessages/.test(error.message))
})

test('a second copy of a message, on the server or on the phone, fails', async () => {
  const { world, state } = privateWorld()
  state.conversations = 1
  state.messages.push({ text: 'Hi' })
  world.server.private = (() => { let reads = 0; return async () => ({ conversations: 1, messages: reads++ === 0 ? 1 : 2 }) })()
  await assert.rejects(ACTIONS['server.private'](world, { conversations: 1, messages: 1 }), /held 1\/1, then/)
  state.at = 'conversation'
  state.messages.push({ text: 'Hi' })
  await assert.rejects(ACTIONS['phone.says-once'](world, { text: 'Hi' }), /"Hi" 1 time\(s\)/)
})

test('a scenario without a link to the server says so', async () => {
  const { world } = privateWorld()
  delete world.links.server
  await assert.rejects(ACTIONS['link.cut'](world, { via: 'server' }), StepFailed)
})

test('approval-ok-then-reject: one run, none, the server agrees, and the system check is named in the report', async () => {
  const { world, state } = approvalWorld()
  const report = recorder()
  await runScenario(world, SCENARIOS.find((one) => one.name === 'approval-ok-then-reject'), { report })
  assert.deepEqual([...state.runs.values()], [1])
  assert.equal(state.checks.length, 1, 'only the OK asked the system check')
  const check = report.lines.find(([name]) => name.includes('phone.system-check'))
  assert.match(check[1], /NO PROMPT: the phone has no screen lock/)
})

test('with a screen-lock PIN the report says the prompt was real', async () => {
  const { world } = approvalWorld({ confirmation: 'pin' })
  const report = recorder()
  await runScenario(world, SCENARIOS.find((one) => one.name === 'approval-ok-then-reject'), { report })
  assert.match(report.lines.find(([name]) => name.includes('phone.system-check'))[1], /REAL: the phone's own system check is the OS screen-lock PIN prompt/)
})

test('an action that runs a second time fails the run count', async () => {
  const { world, state } = approvalWorld()
  world.memo = new Map([['r1', 'q1']])
  let reads = 0
  world.computer.runs = async () => (reads++ === 0 ? 1 : 2)
  void state
  await assert.rejects(ACTIONS['computer.runs'](world, { ref: 'r1', count: 1 }), /ran 1 time\(s\), then 2/)
})

test('the server must hold the request in the expected state', async () => {
  const { world } = approvalWorld()
  world.memo = new Map([['r1', 'q1']])
  world.server.request = async () => ({ state: 'ran' })
  await ACTIONS['server.requests'](world, { ref: 'r1', state: ['refused', 'ran'] })
  await assert.rejects(ACTIONS['server.requests'](world, { ref: 'r1', state: 'refused' }), StepFailed)
})

test('a decision still offered after the end fails', async () => {
  const { world } = approvalWorld()
  await world.people.b.askBot()
  await assert.rejects(ACTIONS['phone.no-decision'](world), /still offers Allow Once/)
})

test('a phone without confirmSystem cannot run an OK', async () => {
  const { world } = approvalWorld()
  delete world.phone.confirmSystem
  await assert.rejects(ACTIONS['phone.system-check'](world, { yes: true }), /no confirmSystem/)
})

test('both links are let go after a failure', async () => {
  const { world, links } = privateWorld()
  world.people.b.privateConversations = async () => []
  await assert.rejects(runScenario(world, SCENARIOS.find((one) => one.name === 'private-start'), { report: recorder() }))
  for (const one of [links.computer, links.server]) assert.deepEqual(one.calls.slice(-3), [['refuse', false], ['release', 'up'], ['release', 'down']])
})

test('private-start-desktop: the desktop shows it by itself and after opening, answers in its box, and every side holds the same two IDs', async () => {
  const { world, state } = privateWorld()
  const report = recorder()
  await runScenario(world, SCENARIOS.find((one) => one.name === 'private-start-desktop'), { report })
  assert.deepEqual(state.messages.map((one) => [one.from, one.text]), [['Ann', 'Hello desktop'], ['Mina', 'Hello phone']])
  const names = report.lines.map(([name]) => name.split(': ')[1].split(' ')[0])
  assert.ok(names.indexOf('desktop.shows-by-itself') < names.indexOf('desktop.opens-private'), 'by itself is noted apart from, and before, opening')
  assert.deepEqual(world.observations, [{ what: '"Hello desktop" shown on the desktop by itself', seen: true, afterMs: 3 }])
  assert.ok(report.lines.some(([, seenBy]) => seenBy === "the desktop app's own screens and data"))
  assert.equal(SCENARIOS.filter((one) => one.kind === 'private')[0].name, 'private-start-desktop')
})

test('a desktop that shows the message only after a reload fails the by-itself step', async () => {
  const { world } = privateWorld()
  world.desktopSide.waitShown = async (text) => { throw new StepFailed(`the desktop shows "${text}" by itself: not within 0 s`) }
  await assert.rejects(runScenario(world, SCENARIOS.find((one) => one.name === 'private-start-desktop'), { report: recorder() }), /by itself/)
})

test("the desktop's own data under another ID, or with a second copy, fails", async () => {
  const { world, state } = privateWorld()
  state.conversations = 1
  state.messages.push({ text: 'Hello desktop', messageId: 'm1' })
  await ACTIONS['people.private'](world, { who: 'b', conversations: 1, messages: ['Hello desktop'] })
  world.desktopSide.conversations = async () => [{ conversationId: 'p1', messages: [{ text: 'Hello desktop', messageId: 'm7' }] }]
  await assert.rejects(ACTIONS['desktop.private'](world, { messages: ['Hello desktop'] }), /the desktop holds "Hello desktop" as m7, not as m1/)
  world.desktopSide.conversations = async () => [{ conversationId: 'p1', messages: [{ text: 'Hello desktop', messageId: 'm1' }, { text: 'Hello desktop', messageId: 'm1' }] }]
  await assert.rejects(ACTIONS['desktop.private'](world, { messages: ['Hello desktop', 'Hello desktop'] }), /one message ID twice/)
})

test('without the desktop app as a party, private-start-desktop is not offered; the other private scenarios still are', async () => {
  const { world } = privateWorld()
  delete world.desktopSide
  await assert.rejects(runScenario(world, SCENARIOS.find((one) => one.name === 'private-start-desktop'), { report: recorder() }),
    (error) => error instanceof NotOffered && /desktopSide.openList/.test(error.message))
  await runScenario(world, SCENARIOS.find((one) => one.name === 'private-start'), { report: recorder() })
})

test('the desktop removes the phone: the phone loses the conversation, the desktop and Bea keep it', async () => {
  const scenario = SCENARIOS.find((one) => one.name === 'private-desktop-removes-phone')
  assert.deepEqual(checkScenario(scenario), [])
  const actions = scenario.steps.map(([action]) => action)
  assert.ok(actions.indexOf('desktop.remove') < actions.indexOf('phone.sees') && actions.indexOf('phone.sees') < actions.indexOf('desktop.private'))
})
