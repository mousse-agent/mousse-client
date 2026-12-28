// A bot's owner gives its OK on the phone, on a Group of one plain server. Another member asks the bot for something that
// needs the owner's OK (`confirm_action`, the card in src/ui/groups/RequestLine.tsx: Allow Once, Reject); the owner
// decides on the phone. Each scenario ends with how often the action ran on the bot's computer, the request as the server
// holds it, and what another member's device sees.
//
// The phone's own system check: an OK (not a plain no) asks it first (MousseConsent, `groups.requests.confirm`). How real
// that prompt is depends on the phone (`phone.confirmation`, printed in every report):
//   'pin'   an Android emulator with a screen-lock PIN: the real OS credential screen, and the PIN typed into it
//   'none'  no screen lock or passcode (an iOS simulator, or an emulator without a PIN): the app approves with no prompt
//
// The world, beyond what steps.mjs and steps-private.mjs name:
//   people.<who>  also { askBot({ bot, channelId, text }) → { requestId }, requests({ channelId }) → [{ requestId }] }
//   admin         also { takeRight({ who, bot }) }: the bot's owner takes that member's right to use it away
//   computer      also { runs(requestId) → times the action ran, changeAction(requestId), requestEndsMs }
//   server        also { request(requestId) → { state } }, the state mapped by the bench to 'open', 'ran', 'refused' or 'ended'
//   memo          a Map for request IDs between steps (made if absent)
import { shown, sleep, StepFailed, timing, until } from './step-tools.mjs'

const memo = (world) => (world.memo ??= new Map())
const requestOf = (world, ref) => memo(world).get(ref) ?? (() => { throw new StepFailed(`no request "${ref}" asked in this scenario`) })()

/** `read()` equals `want`, and still does after `settle`. */
async function holds(world, what, read, want) {
  const { long, settle, every } = timing(world)
  let last
  await until(what, long, async () => ((last = await read()) === want) || undefined, every)
    .catch((error) => { throw new StepFailed(`${error.message}; it is ${JSON.stringify(last)}`) })
  await sleep(settle)
  const after = await read()
  if (after !== want) throw new StepFailed(`${what}, then ${JSON.stringify(after)}`)
}

export const APPROVAL_ACTIONS = {
  async 'people.ask-bot'(world, { who, text, as }) {
    const one = world.people[who]
    const { requestId } = await one.askBot({ bot: world.place.botId, channelId: world.place.channelId, text })
    memo(world).set(as, requestId)
  },
  /** The owner's decision on the newest card: Allow Once, or Reject. An OK is followed by `phone.system-check`. */
  async 'phone.decide'(world, { yes }) {
    await world.phone.tap(yes ? 'Allow Once' : 'Reject')
  },
  /** As `phone.decide`, where the card still offers it; a card that is gone is no error. */
  async 'phone.decide-if-offered'(world, { yes }) {
    const button = shown(await world.phone.screen(), yes ? 'Allow Once' : 'Reject')
    if (button) await world.phone.touch(button)
    return !!button
  },
  /** No card offers a decision any more, for the whole of `settle`. */
  async 'phone.no-decision'(world) {
    const { settle, every } = timing(world)
    const end = Date.now() + settle
    while (Date.now() < end) {
      if (shown(await world.phone.screen(), 'Allow Once')) throw new StepFailed('the phone still offers Allow Once')
      await sleep(every)
    }
  },
  /**
   * The phone's own system check after an OK. With a screen-lock PIN on Android it is the real OS credential screen; with
   * none, the app approves with no prompt, and this checks that none showed. What it was is in the step's report line.
   */
  async 'phone.system-check'(world, { yes = true, ifAsked = false } = {}) {
    if (!world.phone.confirmSystem) throw new StepFailed('this phone driver has no confirmSystem')
    return world.phone.confirmSystem({ yes, ifAsked })
  },

  'computer.change-action': (world, { ref }) => world.computer.changeAction(requestOf(world, ref)),
  /** Waits out the request's own end, and a little more. */
  'computer.wait-request-end': (world) => sleep(world.computer.requestEndsMs + 15_000),
  'admin.take-right': (world, { who }) => world.admin.takeRight({ who, bot: world.place.botId }),

  /** The bot's action for this request ran exactly `count` times on its computer, and still has after `settle`. */
  'computer.runs': (world, { ref, count }) => holds(world, `the action of ${ref} ran ${count} time(s)`, () => world.computer.runs(requestOf(world, ref)), count),
  /** The server holds this request in this state ('open', 'ran', 'refused', 'ended'; several: any of them). */
  async 'server.requests'(world, { ref, state }) {
    const states = [].concat(state)
    const id = requestOf(world, ref)
    const read = async () => (await world.server.request(id)).state
    await holds(world, `the server holds ${ref} as ${states.join(' or ')}`, async () => (states.includes(await read()) ? 'yes' : await read()), 'yes')
  },
  /** Member `who` sees `count` requests in the channel (`count: 0` for one who may see none of them). */
  'people.requests': (world, { who, count }) => holds(world, `${world.people[who].name} sees ${count} request(s)`, async () => (await world.people[who].requests({ channelId: world.place.channelId })).length, count),
}

const ask = (as, text) => [['phone.open-channel'], ['people.ask-bot', { who: 'b', text, as }], ['phone.sees', { words: 'wantsTo' }]]
const ok = [['phone.decide', { yes: true }], ['phone.system-check', { yes: true }]]
const server = { via: 'server' }

export const APPROVAL_SCENARIOS = [
  {
    name: 'approval-ok-then-reject', kind: 'approval', about: 'The owner allows one request on the phone and rejects the next: the action ran once, and never.',
    steps: [...ask('r1', 'Tidy the notes'), ...ok, ['computer.runs', { ref: 'r1', count: 1 }],
      ...ask('r2', 'Tidy them again').slice(1), ['phone.decide', { yes: false }], ['computer.runs', { ref: 'r2', count: 0 }],
      ['computer.runs', { ref: 'r1', count: 1 }], ['server.requests', { ref: 'r1', state: 'ran' }], ['server.requests', { ref: 'r2', state: 'refused' }], ['people.requests', { who: 'c', count: 0 }]],
  },
  {
    name: 'approval-unanswered', kind: 'approval', slow: true, about: 'Nobody answers before the request ends: it never runs, and nothing can be allowed after.',
    steps: [...ask('r1', 'Sort the files'), ['computer.wait-request-end'], ['phone.sees', { words: 'ended' }], ['phone.no-decision'],
      ['computer.runs', { ref: 'r1', count: 0 }], ['server.requests', { ref: 'r1', state: 'ended' }], ['people.requests', { who: 'c', count: 0 }]],
  },
  {
    name: 'approval-right-taken', kind: 'approval', about: 'The asker\'s right is taken away between the request and the OK: the OK changes nothing.',
    steps: [...ask('r1', 'Send the summary'), ['admin.take-right', { who: 'b' }], ['phone.decide-if-offered', { yes: true }], ['phone.system-check', { yes: true, ifAsked: true }],
      ['computer.runs', { ref: 'r1', count: 0 }], ['server.requests', { ref: 'r1', state: ['refused', 'ended'] }], ['people.requests', { who: 'c', count: 0 }]],
  },
  {
    name: 'approval-stale-card', kind: 'approval', about: 'The card changes before the OK reaches it: the OK of the old card is refused, the new card must be allowed by itself.',
    steps: [...ask('r1', 'Rename the folder'), ['link.hold', { ...server, direction: 'down' }], ['computer.change-action', { ref: 'r1' }], ...ok,
      ['computer.runs', { ref: 'r1', count: 0 }], ['link.release', { ...server, direction: 'down' }], ['phone.sees', { words: 'wantsTo' }], ...ok,
      ['computer.runs', { ref: 'r1', count: 1 }], ['server.requests', { ref: 'r1', state: 'ran' }], ['people.requests', { who: 'c', count: 0 }]],
  },
  {
    name: 'approval-lost-ok-answer', kind: 'approval', about: 'The answer to the OK is lost: after reconnecting the card is settled, and the action ran once.',
    steps: [...ask('r1', 'Archive last week'), ['link.hold', { ...server, direction: 'down' }], ...ok, ['computer.runs', { ref: 'r1', count: 1 }],
      ['link.drop', { ...server, direction: 'down' }], ['link.cut', server], ['link.release', { ...server, direction: 'down' }], ['phone.no-decision'],
      ['computer.runs', { ref: 'r1', count: 1 }], ['server.requests', { ref: 'r1', state: 'ran' }], ['people.requests', { who: 'c', count: 0 }]],
  },
]

/** Problems with how a scenario asks for OKs: an OK is followed by the system check, a plain no never is. */
export function checkDecisions({ name, steps }) {
  const problems = []
  steps.forEach(([action, args], at) => {
    const next = steps[at + 1]?.[0]
    if ((action === 'phone.decide' || action === 'phone.decide-if-offered') && args?.yes && next !== 'phone.system-check') problems.push(`${name}: an OK without the system check after it`)
    if (action === 'phone.decide' && args?.yes === false && next === 'phone.system-check') problems.push(`${name}: a plain no asks for no system check`)
  })
  return problems
}

