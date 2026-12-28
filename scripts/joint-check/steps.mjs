// The joint phone + computer checks, on a Group of one plain server with no recovery services. This file has the runner,
// the actions every set shares, and adding a bot of one's own (docs/phone-spaces.md, "Adding a bot of one's own"; the
// desktop's docs/plans/groups-phone-admission.md). Private conversations are in steps-private.mjs, a bot owner's OK in
// steps-approval.mjs. The scenarios are data: lists of named actions. The actions use the
// phone only through `screen()`, `touch()`, `tap()`, `openApp()`, `closeApp()`, `killApp()`, `picture()` and
// `crashes()`, so the iOS driver (./ios/phone.mjs) and the bench's Android `Phone` both run them.
//
// Every scenario ends on the server: how many of the person's bots are in the channel there, held for a while, so a late
// commit is caught too. What the phone shows is checked on the way, never instead.
//
// The world the actions need (the computer side is the desktop bench's to provide; see README.md):
//   phone     the phone driver
//   computer  { name, requests(), answerSystemCheck(yes), pressAdd(), decline(), setPhoneAccess(level), restart(),
//               deadlineMs }
//   server    { bots({ groupId, channelId }) }: the person's bots that are in the channel, read from the server itself
//   link      the fault proxy between the phone and the computer (./fault-proxy.mjs)
//   place     { group, groupId, channel, channelId, bot }
//   timing    optional { short, long, settle } in ms

/** Said at the top of every report. A simulated confirmation is never evidence of real OS authentication. */
import { APPROVAL_ACTIONS, APPROVAL_SCENARIOS, checkDecisions } from './steps-approval.mjs'
import { DESKTOP_ACTIONS, PRIVATE_ACTIONS, PRIVATE_SCENARIOS, privateMissing } from './steps-private.mjs'
import { checkFreshScenario, FRESH_ACTIONS, FRESH_SCENARIOS, missingFor } from './steps-fresh-install.mjs'
import { allLinks, linkOf, say, shown, sleep, StepFailed, timing, TRUTH, until } from './step-tools.mjs'
import { WORDS } from './words.mjs'

export { StepFailed, WORDS }

export const SIMULATED = [
  "SIMULATED: the computer's system confirmation (Touch ID, or its dialog). The bench's own entry file answers it; the app has no bypass.",
  'SIMULATED: on an iOS simulator the device keys are software keys (Secure Enclave on a real phone). On an Android emulator they are in its Keystore, with no secure hardware behind it.',
  'NOT USED: the Mousse Plus stand-in, and any recovery service (keeper, witness). One plain Spaces server; Plus Groups are blocked on the phone (see README).',
  'REAL: the desktop app, the phone app, the Spaces server, other members\' own clients, the pairing, and the calls between them.',
]

/** What the phone's own system check is, for the report: real only with a screen lock the steps type into. */
export function confirmationLine(phone) {
  switch (phone?.confirmation) {
    case 'pin': return "REAL: the phone's own system check is the OS screen-lock PIN prompt; the steps type the PIN into it."
    case 'none': return "NO PROMPT: the phone has no screen lock or passcode, so the app approves its own system check by itself. No OK here proves a prompt."
    default: return "UNKNOWN: the phone driver does not say what its system check is."
  }
}

const REFUSED = ['notConfirmed', 'expired', 'notAvailable']

/** Opens the bot sheet of the place's Group: from wherever the app is, through the list of Groups and Group info. */
async function openSheet(world) {
  const { phone, place } = world
  const { short, every } = timing(world)
  await until('the bot sheet opens on the phone', short, async () => {
    const screen = await phone.screen()
    if (shown(screen, (name) => name.startsWith(`Your bots on ${world.computer.name}`)) || shown(screen, (name) => name.startsWith('Adding '))) return true
    const next = shown(screen, 'Add your bot') ?? shown(screen, `Group info for ${place.group}`) ?? shown(screen, 'Group info') ?? shown(screen, 'Open Groups')
    if (next) await phone.touch(next)
  }, every)
}

const BOT_ACTIONS = {
  /** The person asks for the bot on the phone: bot sheet, the bot, the channel, Add. */
  async 'phone.ask'(world) {
    const { phone, place } = world
    const { short, every } = timing(world)
    await openSheet(world)
    await until(`${place.bot} is chosen on the phone`, short, async () => {
      const screen = await phone.screen()
      if (shown(screen, `#${place.channel}`)) return true
      const bot = shown(screen, (name) => name === place.bot || name.startsWith(place.bot + ' '))
      if (bot) await phone.touch(bot)
    }, every)
    await phone.tap(`#${place.channel}`)
    await phone.tap(`Add to #${place.channel}`)
  },
  'phone.open-sheet': openSheet,
  /** The phone shows these words (a key of WORDS, or several: any of them). */
  async 'phone.sees'(world, { words, ms }) {
    const keys = [].concat(words)
    const wanted = keys.map((key) => say(world, key))
    const { long, every } = timing(world)
    await until(`the phone says "${wanted.join('" or "')}"`, ms ?? long, async () => (await world.phone.screen()).some((node) => wanted.includes(node.name)) || undefined, every)
  },
  /** The phone offers no add here (Full access is gone): checked for a while, not once. */
  async 'phone.offers-no-add'(world) {
    const { settle, every } = timing(world)
    const end = Date.now() + settle
    while (Date.now() < end) {
      if (shown(await world.phone.screen(), 'Add your bot')) throw new StepFailed('the phone still offers "Add your bot" without Full access')
      await sleep(every)
    }
  },
  /** Asks where it stands by hand, where the sheet offers that; a sheet that has set it aside offers nothing to ask. */
  async 'phone.check'(world) {
    const button = shown(await world.phone.screen(), 'Check status')
    if (button) await world.phone.touch(button)
  },
  'phone.restart': (world) => world.phone.restart(),
  'phone.kill': (world) => world.phone.killApp(),
  'phone.open': (world) => world.phone.openApp(),

  /** The computer lists this many requests of this phone waiting for the person. */
  async 'computer.requests'(world, { count }) {
    const { short, every } = timing(world)
    await until(`the computer lists ${count} request(s) of this phone`, short, async () => (await world.computer.requests()).length === count || undefined, every)
  },
  /** SIMULATED: what the bench's stand-in answers when the app asks for the system confirmation next. */
  'computer.system-check': (world, { yes }) => world.computer.answerSystemCheck(yes),
  /** Presses Add on the request's sheet, where there is one; none (closed, expired, revoked) is no error. */
  'computer.add': (world) => world.computer.pressAdd(),
  'computer.decline': (world) => world.computer.decline(),
  'computer.access': (world, { level }) => world.computer.setPhoneAccess(level),
  'computer.restart': (world) => world.computer.restart(),
  /** Waits out the fixed deadline of a request (ten minutes on the computer), and a little more. */
  'computer.wait-deadline': (world) => sleep(world.computer.deadlineMs + 15_000),

  // `via`: the link to the computer (the default) or to the Spaces server.
  'link.hold': async (world, { direction, via }) => linkOf(world, via).hold(direction),
  'link.drop': async (world, { direction, via }) => linkOf(world, via).drop(direction),
  'link.release': async (world, { direction, via }) => linkOf(world, via).release(direction),
  'link.cut': async (world, { via } = {}) => linkOf(world, via).cut(),
  'link.refuse': async (world, { via } = {}) => linkOf(world, via).refuse(true),
  'link.allow': async (world, { via } = {}) => linkOf(world, via).refuse(false),
  /** Something is held in that direction: the phone sent it, and it has not arrived. */
  async 'link.held'(world, { direction, via }) {
    const { short, every } = timing(world)
    await until(`the phone's bytes wait at the link to the ${via ?? 'computer'} (${direction})`, short, () => linkOf(world, via).waiting(direction) > 0 || undefined, every)
  },

  /** The server has this many of the person's bots in the channel, and still has after `settle`. */
  async 'server.bots'(world, { count }) {
    const { long, settle, every } = timing(world)
    const where = { groupId: world.place.groupId, channelId: world.place.channelId }
    const read = async () => (await world.server.bots(where)).length
    await until(`the server has ${count} bot(s) of the person in #${world.place.channel}`, long, async () => (await read()) === count || undefined, every)
    await sleep(settle)
    const after = await read()
    if (after !== count) throw new StepFailed(`the server had ${count} bot(s), then ${after}`)
  },
}

export const ACTIONS = { ...BOT_ACTIONS, ...PRIVATE_ACTIONS, ...DESKTOP_ACTIONS, ...APPROVAL_ACTIONS, ...FRESH_ACTIONS }

const ask = [['phone.ask'], ['phone.sees', { words: 'confirm' }], ['computer.requests', { count: 1 }]]
const confirm = [['computer.system-check', { yes: true }], ['computer.add']]

/** Each: `name`, what it shows (`about`), `steps` as `[action, args]`. The last step is always a server check. */
const BOT_SCENARIOS = [
  { name: 'confirm', about: 'Asked on the phone, confirmed on the computer: one bot.', steps: [...ask, ...confirm, ['phone.sees', { words: 'added' }], ['server.bots', { count: 1 }]] },
  { name: 'decline', about: 'Declined on the computer: none, and the phone says so.', steps: [...ask, ['computer.decline'], ['phone.sees', { words: 'notConfirmed' }], ['computer.requests', { count: 0 }], ['server.bots', { count: 0 }]] },
  { name: 'system-check-refused', about: 'Add pressed, but the system confirmation fails: none.', steps: [...ask, ['computer.system-check', { yes: false }], ['computer.add'], ['phone.sees', { words: 'notConfirmed' }], ['server.bots', { count: 0 }]] },
  { name: 'expiry', about: 'Nobody confirms within the deadline: none, also when Add is pressed late.', slow: true, steps: [...ask, ['computer.wait-deadline'], ['phone.sees', { words: 'expired' }], ...confirm, ['computer.requests', { count: 0 }], ['server.bots', { count: 0 }]] },
  {
    name: 'access-removed-before-confirm', about: 'Full access taken away before the person confirms, then given back: the old request can never commit.',
    steps: [...ask, ['computer.access', { level: 'read' }], ...confirm, ['server.bots', { count: 0 }], ['phone.offers-no-add'], ['computer.access', { level: 'full' }], ['phone.open-sheet'], ['phone.check'], ['phone.sees', { words: 'earlierUnknown' }], ['computer.requests', { count: 0 }], ...confirm, ['server.bots', { count: 0 }]],
  },
  {
    name: 'access-removed-after-confirm', about: 'Full access taken away after the bot was added: the bot stays, nothing new is offered.',
    steps: [...ask, ...confirm, ['phone.sees', { words: 'added' }], ['server.bots', { count: 1 }], ['computer.access', { level: 'read' }], ['phone.offers-no-add'], ['server.bots', { count: 1 }]],
  },
  {
    name: 'lost-add-answer', about: "The computer's answer to the add is lost: the phone asks where it stands with the same ID, and no second request is made.",
    steps: [['link.hold', { direction: 'down' }], ['phone.ask'], ['computer.requests', { count: 1 }], ['link.drop', { direction: 'down' }], ['link.cut'], ['link.release', { direction: 'down' }], ['phone.sees', { words: 'confirm' }], ['computer.requests', { count: 1 }], ...confirm, ['phone.sees', { words: 'added' }], ['server.bots', { count: 1 }]],
  },
  {
    name: 'lost-final-answer', about: 'The answer that the bot was added is lost: after reconnecting the phone learns it.',
    steps: [...ask, ['link.hold', { direction: 'down' }], ...confirm, ['server.bots', { count: 1 }], ['link.drop', { direction: 'down' }], ['link.cut'], ['link.release', { direction: 'down' }], ['phone.sees', { words: 'added' }], ['computer.requests', { count: 0 }], ['server.bots', { count: 1 }]],
  },
  {
    name: 'reconnect', about: 'The computer is out of reach for a while: the phone says so, then carries on.',
    steps: [...ask, ['link.refuse'], ['link.cut'], ['phone.sees', { words: 'away' }], ['link.allow'], ['phone.sees', { words: 'confirm' }], ...confirm, ['phone.sees', { words: 'added' }], ['server.bots', { count: 1 }]],
  },
  {
    name: 'phone-restart', about: 'The app is closed and opened while the request waits: it asks with the kept ID, and sends no second request.',
    steps: [...ask, ['phone.restart'], ['phone.open-sheet'], ['phone.sees', { words: 'confirm' }], ['computer.requests', { count: 1 }], ...confirm, ['phone.sees', { words: 'added' }], ['server.bots', { count: 1 }]],
  },
  {
    name: 'phone-killed-before-send', about: 'The app dies after keeping the ID and before the add reaches the computer: the computer shuts that ID out, and nothing is added.',
    steps: [['link.hold', { direction: 'up' }], ['phone.ask'], ['link.held', { direction: 'up' }], ['computer.requests', { count: 0 }], ['phone.kill'], ['link.cut'], ['link.release', { direction: 'up' }], ['phone.open'], ['phone.open-sheet'], ['phone.sees', { words: 'expired' }], ['computer.requests', { count: 0 }], ['server.bots', { count: 0 }]],
  },
  {
    name: 'computer-restart-before-confirm', about: 'The computer restarts while the request waits: the sheet is gone, so the request ends refused.',
    steps: [...ask, ['computer.restart'], ['phone.sees', { words: REFUSED }], ['computer.requests', { count: 0 }], ['server.bots', { count: 0 }]],
  },
  {
    name: 'computer-restart-after-commit', about: 'The computer restarts just after adding the bot: the phone still learns it was added.',
    steps: [...ask, ...confirm, ['server.bots', { count: 1 }], ['computer.restart'], ['phone.sees', { words: 'added' }], ['server.bots', { count: 1 }]],
  },
]

export const SCENARIOS = [...BOT_SCENARIOS.map((one) => ({ kind: 'bot', ...one })), ...PRIVATE_SCENARIOS, ...APPROVAL_SCENARIOS]

/**
 * Scenarios that run only when named, never in the default set: a fresh install (steps-fresh-install.mjs) needs a world
 * of its own, with no Groups profile on the phone, which only the desktop bench's `joint --only fresh-…` gives.
 */
export const NAMED_ONLY = FRESH_SCENARIOS

/** A scenario this world can't run, with what is missing. It is reported as not offered yet, never as passed. */
export class NotOffered extends Error {
  constructor(name, missing) {
    super(`${name}: not offered yet: ${missing.join('; ')}`)
    this.missing = missing
  }
}

const OTHERS = new Set(['people.private', 'people.requests'])

/**
 * Problems with a scenario's shape, none when it is fit to run. It ends on the truth: the server or the bot's computer,
 * and, where other members take part, what their own devices show. It checks what the phone says on the way. Every hold of
 * a link is released, and an OK on the phone is followed by its system check.
 */
export function checkScenario({ name, kind = 'bot', steps }) {
  if (kind === 'fresh') return checkFreshScenario({ name, steps })
  const problems = []
  for (const [action] of steps) if (!ACTIONS[action]) problems.push(`${name}: unknown action ${action}`)
  const tail = []
  for (let at = steps.length - 1; at >= 0 && TRUTH.has(steps[at][0]); at--) tail.unshift(steps[at][0])
  if (!tail.some((action) => !OTHERS.has(action))) problems.push(`${name}: does not end with a server check`)
  if (kind !== 'bot' && !tail.some((action) => OTHERS.has(action))) problems.push(`${name}: does not end with what another member sees`)
  if (!steps.some(([action]) => action === 'phone.sees' || action === 'phone.says-once')) problems.push(`${name}: never checks what the phone says`)
  for (const [action, args] of steps) if (action === 'phone.sees') for (const key of [].concat(args.words)) if (!WORDS[key]) problems.push(`${name}: no words "${key}"`)
  const where = (args) => `${args.via ?? 'computer'} ${args.direction}`
  const holds = steps.filter(([action]) => action === 'link.hold').map(([, args]) => where(args))
  for (const held of holds) if (!steps.some(([action, args]) => action === 'link.release' && where(args) === held)) problems.push(`${name}: holds ${held.split(' ').reverse().join(' to the ')} and never releases it`)
  problems.push(...checkDecisions({ name, steps }))
  return problems
}

const SEEN_BY = { desktop: "the desktop app's own screens and data", server: 'the Spaces server', link: 'the fault proxy', people: "another member's own device", admin: 'the Group owner', computer: 'the desktop app' }

/**
 * Runs one scenario. `report.step(name, seenBy, act)` as the bench's report.mjs has it. On a failure it keeps a picture
 * and the app's crash reports, and `reset` runs whatever happened. A crash of the app fails the scenario even when every
 * step passed. Each system check on the phone says in its line whether a real prompt was answered.
 */
export async function runScenario(world, scenario, { report, reset = async () => {}, pictures } = {}) {
  const problems = checkScenario(scenario)
  if (problems.length) throw new StepFailed(problems.join('; '))
  const missing = scenario.kind === 'fresh' ? missingFor(world, scenario) : scenario.kind === 'private' ? privateMissing(world, scenario) : []
  if (missing.length) throw new NotOffered(scenario.name, missing)
  world.memo = new Map()
  let failure
  try {
    for (const [index, [action, args = {}]] of scenario.steps.entries()) {
      const side = action.split('.')[0]
      let seenBy = side === 'phone' ? world.phone.seenBy : SEEN_BY[side] ?? side
      if (action === 'phone.system-check') seenBy += `; ${confirmationLine(world.phone)}`
      await report.step(`${scenario.name} ${index + 1}: ${action} ${JSON.stringify(args)}`, seenBy, () => ACTIONS[action](world, args))
    }
    const crashes = await world.phone.crashes()
    if (crashes) throw new StepFailed(`${scenario.name}: the phone app crashed:\n${crashes.slice(0, 4000)}`)
  } catch (error) {
    failure = error
    if (pictures) await world.phone.picture(`${pictures}/${scenario.name}.png`).catch(() => {})
  } finally {
    for (const link of allLinks(world)) {
      link.refuse(false)
      for (const direction of ['up', 'down']) link.release(direction)
    }
    try { await reset(world, scenario) } catch (error) { failure ??= error }
  }
  if (failure) throw failure
}

/** A reporter for running outside the bench: each step on a line, with how it ended. */
export function lineReport(write = (line) => process.stdout.write(line + '\n'), { phone } = {}) {
  write([...SIMULATED, confirmationLine(phone)].join('\n'))
  return {
    async step(name, seenBy, act) {
      const began = Date.now()
      try {
        const result = await act()
        write(`ok   ${name} (${seenBy}, ${Date.now() - began} ms)`)
        return result
      } catch (error) {
        write(`FAIL ${name} (${seenBy}): ${error.message ?? error}`)
        throw error
      }
    },
  }
}
