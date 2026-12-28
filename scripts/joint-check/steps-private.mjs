// Private conversations on a Group of one plain server (no recovery services), from the phone, with two more members on
// their own devices. Each scenario ends with what the server holds and with what each other member's device shows.
//
// The world, beyond what steps.mjs names:
//   links.server  the fault proxy between the phone and the Spaces server (the phone's profile points at it)
//   people        { b, c }: other members on their own devices (the bench's real clients), each
//                 { name, privateConversations({ channelId }), privateSend({ conversationId, text }), privateUnread({ channelId }) }
//                 `privateConversations` gives `[{ conversationId, messages: [{ text }] }]`, and throws `{ code }` when refused.
//   admin         { removeMember(who) }: the Group's owner takes a member out ('phone' is the phone's own member)
//   desktopSide   the desktop app as a party (the desktop bench's joint-desktop.mjs): { openList(), waitShown(text, ms),
//                 open(text), shownTimes(text), reply(text), conversations(), removeMember(name) }. Its person is the
//                 Group's owner, who reads every private conversation.
//   server        { private({ groupId, channelId }) }: `{ conversations, messages }` counted from the server's own records,
//                 and { privateMessages({ groupId, channelId }) }: `[{ messageId }]`, every private message's ID as the
//                 server holds it. `privateSend` gives the receipt, with its `messageId`.
//
// A refusal counts only with a code for lost access (REVOKED). Every message is known by its ID: the sender's receipt or
// the first reader names it, and every side after that must hold that same ID once.
import { linkOf, say, shown, sleep, StepFailed, timing, until } from './step-tools.mjs'

/** The codes that say access is gone: `isRefusal` in mousse-client src/ui/groups/problems.ts. Nothing else is a refusal. */
export const REVOKED = new Set(['access_denied', 'not_found'])
const codeOf = (error) => error?.code ?? (error instanceof Error ? `no code: ${error.message}` : `no code: ${JSON.stringify(error)}`)

/** The ID each text was given, by the receipt of its send or its first reader: `world.memo` 'private-ids'. */
const ids = (world) => {
  const memo = (world.memo ??= new Map())
  if (!memo.has('private-ids')) memo.set('private-ids', new Map())
  return memo.get('private-ids')
}
/** Notes or checks that `text` is the message `messageId`: one text, one ID, on every side. */
function sameId(world, text, messageId, who) {
  if (typeof messageId !== 'string' || !messageId) throw new StepFailed(`${who} names no message ID for "${text}"`)
  const known = ids(world).get(text)
  if (known === undefined) {
    for (const [other, id] of ids(world)) if (id === messageId) throw new StepFailed(`${who} gives "${text}" the ID of "${other}"`)
    ids(world).set(text, messageId)
  } else if (known !== messageId) throw new StepFailed(`${who} holds "${text}" as ${messageId}, not as ${known}`)
}

const person = (world, who) => world.people?.[who] ?? (() => { throw new StepFailed(`no member "${who}" in this world`) })()
const nameOf = (world, who) => (who === 'phone' ? world.place.me : person(world, who).name)

/** Exactly `times` nodes say `text`, and still do after `settle`: one message, not two. */
async function saysTimes(world, text, times) {
  const { long, settle, every } = timing(world)
  const count = async () => (await world.phone.screen()).filter((node) => node.name === text).length
  await until(`the phone shows "${text}" ${times} time(s)`, long, async () => (await count()) === times || undefined, every)
  await sleep(settle)
  const after = await count()
  if (after !== times) throw new StepFailed(`the phone showed "${text}" ${times} time(s), then ${after}`)
}

export const PRIVATE_ACTIONS = {
  /** From wherever the app is, to the place's channel, with its message box. */
  async 'phone.open-channel'(world) {
    const { phone, place } = world
    const { short, every } = timing(world)
    await until(`#${place.channel} of ${place.group} opens on the phone`, short, async () => {
      const screen = await phone.screen()
      if (shown(screen, 'Write privately') && screen.some((node) => node.name === `#${place.channel}`)) return true
      const next = shown(screen, `Open #${place.channel}`) ?? shown(screen, `Expand ${place.group}`) ?? shown(screen, 'Open Groups') ?? shown(screen, 'Back')
      if (next) await phone.touch(next)
    }, every)
  },
  /**
   * Locks the message box, picks who it is for, checks the box names them, and sends. `hold`: the direction of the link
   * to the server held right before the send, after the readers were picked (a `link.release` step lets it go).
   */
  async 'phone.write-privately'(world, { to, text, hold }) {
    const { phone } = world
    await phone.tap('Write privately')
    for (const who of to) await phone.tap(nameOf(world, who))
    await phone.tap('Done')
    await PRIVATE_ACTIONS['phone.readers'](world, { to })
    if (hold) await linkOf(world, 'server').hold(hold)
    await phone.write(text)
  },
  /** The box says who can read it, naming each of `to` (and only then may anything go). */
  async 'phone.readers'(world, { to }) {
    const names = to.map((who) => nameOf(world, who))
    const { short, every } = timing(world)
    await until(`the phone says only ${names.join(', ')} and the people always named can read it`, short, async () =>
      (await world.phone.screen()).some((node) => node.name.startsWith('Only ') && node.name.endsWith(' can read this.') && names.every((name) => node.name.includes(name))) || undefined, every)
  },
  /** Opens the channel's private conversations, then the first one listed. */
  async 'phone.open-private'(world) {
    const { phone } = world
    const { short, every } = timing(world)
    await until('a private conversation opens on the phone', short, async () => {
      const screen = await phone.screen()
      if (screen.some((node) => node.name === 'Private conversation')) return true
      const next = shown(screen, (name) => name.startsWith('Private ') && name !== 'Private conversations' && !name.startsWith('Private conversations,'))
        ?? shown(screen, (name) => name.startsWith('Private conversations'))
      if (next) await phone.touch(next)
    }, every)
  },
  'phone.write': (world, { text }) => world.phone.write(text),
  'phone.says-once': (world, { text }) => saysTimes(world, text, 1),
  /** Where the app offers to send again, the person does: it must still make one message. */
  async 'phone.retry-if-offered'(world) {
    const button = shown(await world.phone.screen(), (name) => name === 'Retry' || name === 'Try again')
    if (button) await world.phone.touch(button)
  },

  'admin.remove': (world, { who }) => world.admin.removeMember(who),

  /**
   * What member `who` sees on their own device: `conversations` in the channel, each message of `messages` once and in
   * that order, `unread`, or `refused` (any refusal).
   */
  async 'people.private'(world, { who, conversations, messages, unread, refused }) {
    const one = person(world, who)
    const { short, settle, every } = timing(world)
    const where = { channelId: world.place.channelId }
    const look = async () => {
      let listed
      try { listed = await one.privateConversations(where) } catch (error) {
        const code = codeOf(error)
        return refused && REVOKED.has(code) ? true : `${refused ? 'not a refusal of access' : 'refused'} (${code})`
      }
      if (refused) return `not refused: ${listed.length} conversation(s)`
      if (conversations !== undefined && listed.length !== conversations) return `${listed.length} conversation(s)`
      if (messages) {
        const held = listed[0]?.messages ?? []
        const texts = held.map((message) => message.text)
        if (JSON.stringify(texts) !== JSON.stringify(messages)) return `messages ${JSON.stringify(texts)}`
        const seen = held.map((message) => message.messageId)
        if (new Set(seen).size !== seen.length) return `one message ID twice: ${JSON.stringify(seen)}`
        // A wrong ID is no reason to wait: it fails at once, naming it.
        for (const message of held) sameId(world, message.text, message.messageId, one.name)
        const onServer = new Set((await world.server.privateMessages({ groupId: world.place.groupId, channelId: world.place.channelId })).map((row) => row.messageId))
        const unknown = held.filter((message) => !onServer.has(message.messageId))
        if (unknown.length) return `IDs the server does not hold: ${JSON.stringify(unknown.map((message) => message.messageId))}`
      }
      if (unread !== undefined) {
        const count = await one.privateUnread(where)
        if (count !== unread) return `${count} unread`
      }
      return true
    }
    let last
    await until(`${one.name} sees ${JSON.stringify({ conversations, messages, unread, refused })}`, short, async () => ((last = await look()) === true) || undefined, every)
      .catch((error) => { throw new StepFailed(`${error.message}; last seen: ${last}`) })
    await sleep(settle)
    const after = await look()
    if (after !== true) throw new StepFailed(`${one.name} saw it, then ${after}`)
  },
  /**
   * Member `who` answers in the conversation, and its receipt names the message's ID. With `refused`, the server must
   * refuse it with a code for lost access: any other error fails the step and names its code.
   */
  async 'people.send-private'(world, { who, text, refused }) {
    const one = person(world, who)
    const lostAccess = (error) => {
      const code = codeOf(error)
      if (!refused) throw new StepFailed(`${one.name} could not send (${code})`)
      if (!REVOKED.has(code)) throw new StepFailed(`${one.name}'s send failed, but not for lost access (${code})`)
    }
    let conversation
    try {
      ;[conversation] = await one.privateConversations({ channelId: world.place.channelId })
    } catch (error) {
      if (error instanceof StepFailed) throw error
      return lostAccess(error)
    }
    if (!conversation) throw new StepFailed(`${one.name} has no conversation to answer in`)
    let receipt
    try {
      receipt = await one.privateSend({ conversationId: conversation.conversationId, text })
    } catch (error) {
      if (error instanceof StepFailed) throw error
      return lostAccess(error)
    }
    if (refused) throw new StepFailed(`${one.name} could still send after being taken out`)
    sameId(world, text, receipt?.messageId, `${one.name}'s receipt`)
  },

  /**
   * The server holds this many private conversations in the channel, and messages in them, and still does after
   * `settle`. Where every message is known by its ID, the server holds exactly those IDs, each once.
   */
  async 'server.private'(world, { conversations, messages }) {
    const { long, settle, every } = timing(world)
    const where = { groupId: world.place.groupId, channelId: world.place.channelId }
    const same = (held) => held.conversations === conversations && held.messages === messages
    let held
    await until(`the server holds ${conversations} conversation(s) with ${messages} message(s)`, long, async () => same((held = await world.server.private(where))) || undefined, every)
      .catch((error) => { throw new StepFailed(`${error.message}; it holds ${JSON.stringify(held)}`) })
    await sleep(settle)
    held = await world.server.private(where)
    if (!same(held)) throw new StepFailed(`the server held ${conversations}/${messages}, then ${JSON.stringify(held)}`)
    const known = [...ids(world).values()]
    if (known.length !== messages) return
    const onServer = (await world.server.privateMessages(where)).map((one) => one.messageId)
    if (new Set(onServer).size !== onServer.length) throw new StepFailed(`the server holds one message ID twice: ${JSON.stringify(onServer)}`)
    const missing = known.filter((id) => !onServer.includes(id))
    const extra = onServer.filter((id) => !known.includes(id))
    if (missing.length || extra.length) throw new StepFailed(`the server's message IDs differ: missing ${JSON.stringify(missing)}, extra ${JSON.stringify(extra)}`)
  },
}

const start = (text) => [['phone.open-channel'], ['phone.write-privately', { to: ['b'], text }], ['phone.open-private'], ['phone.says-once', { text }]]
const server = { via: 'server' }

/** The desktop app, or a failure that says it is not part of this world. */
const desktopOf = (world) => world.desktopSide ?? (() => { throw new StepFailed('the desktop app is not a party in this world (desktopSide)') })()

export const DESKTOP_ACTIONS = {
  /** The desktop opens the channel's private conversations, before anything is sent. */
  'desktop.open-private-list': (world) => desktopOf(world).openList(),
  /**
   * The message shows on the desktop's open screen with nobody touching it: no reload, no reopening. It records how long
   * that took (`world.observations`). Not within `long`, it did not come by itself, and the step fails.
   */
  async 'desktop.shows-by-itself'(world, { text }) {
    const { long } = timing(world)
    const ms = await desktopOf(world).waitShown(text, long)
    ;(world.observations ??= []).push({ what: `"${text}" shown on the desktop by itself`, seen: true, afterMs: ms })
    return ms
  },
  /** The desktop opens the conversation by its row: the message is there, once. */
  'desktop.opens-private': (world, { text }) => desktopOf(world).open(text),
  /** The desktop answers in the conversation's own box. */
  'desktop.reply-private': (world, { text }) => desktopOf(world).reply(text),
  /** The desktop's own data: these messages, in order, each by the same ID as everywhere else, and one conversation. */
  async 'desktop.private'(world, { conversations = 1, messages }) {
    const { long, settle, every } = timing(world)
    const look = async () => {
      const listed = await desktopOf(world).conversations()
      if (listed.length !== conversations) return `${listed.length} conversation(s)`
      if (!messages) return true
      const held = listed[0]?.messages ?? []
      if (JSON.stringify(held.map((one) => one.text)) !== JSON.stringify(messages)) return `messages ${JSON.stringify(held.map((one) => one.text))}`
      if (new Set(held.map((one) => one.messageId)).size !== held.length) return 'one message ID twice'
      for (const one of held) sameId(world, one.text, one.messageId, 'the desktop')
      return true
    }
    let last
    await until(`the desktop's own data holds ${JSON.stringify(messages ?? conversations)}`, long, async () => ((last = await look()) === true) || undefined, every)
      .catch((error) => { throw new StepFailed(`${error.message}; last seen: ${last}`) })
    await sleep(settle)
    const after = await look()
    if (after !== true) throw new StepFailed(`the desktop held it, then ${after}`)
  },
  /** The desktop's person removes a member: `phone` is the phone's own. */
  'desktop.remove': (world, { who }) => desktopOf(world).removeMember(nameOf(world, who)),
}

export const PRIVATE_SCENARIOS = [
  {
    name: 'private-start-desktop', kind: 'private', about: 'The phone starts a private conversation that the desktop app\'s person reads: it shows on the desktop by itself and after opening, the desktop answers in its own box, the phone shows that by itself, once. The same IDs on the server, in the desktop\'s data and at Bea; Cy sees nothing.',
    steps: [['desktop.open-private-list'], ...start('Hello desktop'),
      ['desktop.shows-by-itself', { text: 'Hello desktop' }], ['desktop.opens-private', { text: 'Hello desktop' }],
      ['desktop.reply-private', { text: 'Hello phone' }], ['phone.says-once', { text: 'Hello phone' }],
      ['desktop.private', { messages: ['Hello desktop', 'Hello phone'] }],
      ['people.private', { who: 'b', conversations: 1, messages: ['Hello desktop', 'Hello phone'] }],
      ['server.private', { conversations: 1, messages: 2 }], ['people.private', { who: 'c', conversations: 0, unread: 0 }]],
  },
  {
    name: 'private-desktop-removes-phone', kind: 'private', about: 'The desktop\'s person removes the phone\'s person: the phone loses the conversation at once, and the desktop and Bea keep it.',
    steps: [['desktop.open-private-list'], ...start('Before you are removed'), ['desktop.shows-by-itself', { text: 'Before you are removed' }],
      ['desktop.remove', { who: 'phone' }], ['phone.sees', { words: 'messageGone', ms: 15_000 }],
      ['desktop.private', { messages: ['Before you are removed'] }],
      ['server.private', { conversations: 1, messages: 1 }], ['people.private', { who: 'b', conversations: 1, messages: ['Before you are removed'] }], ['people.private', { who: 'c', conversations: 0, unread: 0 }]],
  },
  {
    name: 'private-start', kind: 'private', about: 'A private conversation from the phone: the other side reads and answers, a third member sees neither it nor its count.',
    steps: [...start('Lunch at noon'), ['people.private', { who: 'b', conversations: 1, messages: ['Lunch at noon'] }], ['people.send-private', { who: 'b', text: 'Noon works' }],
      ['phone.says-once', { text: 'Noon works' }],
      ['server.private', { conversations: 1, messages: 2 }], ['people.private', { who: 'b', conversations: 1, messages: ['Lunch at noon', 'Noon works'] }], ['people.private', { who: 'c', conversations: 0, unread: 0 }]],
  },
  {
    name: 'private-phone-removed', kind: 'private', about: 'The phone\'s member is taken out while the conversation is open: it is gone at once, and the send still on its way is refused.',
    steps: [...start('First words'), ['link.hold', { ...server, direction: 'up' }], ['phone.write', { text: 'Late words' }], ['link.held', { ...server, direction: 'up' }],
      ['admin.remove', { who: 'phone' }], ['phone.sees', { words: 'messageGone', ms: 15_000 }], ['link.release', { ...server, direction: 'up' }],
      ['server.private', { conversations: 1, messages: 1 }], ['people.private', { who: 'b', conversations: 1, messages: ['First words'] }], ['people.private', { who: 'c', conversations: 0, unread: 0 }]],
  },
  {
    name: 'private-other-removed', kind: 'private', about: 'The other side is taken out: they lose the conversation at once and can send nothing more; the phone keeps it.',
    steps: [...start('Before you go'), ['people.private', { who: 'b', conversations: 1, messages: ['Before you go'] }], ['admin.remove', { who: 'b' }],
      ['people.private', { who: 'b', refused: true }], ['people.send-private', { who: 'b', text: 'Still here', refused: true }], ['phone.says-once', { text: 'Before you go' }],
      ['server.private', { conversations: 1, messages: 1 }], ['people.private', { who: 'c', conversations: 0, unread: 0 }]],
  },
  {
    name: 'private-lost-send-answer', kind: 'private', about: 'The server\'s answer to a send is lost: after reconnecting there is one message, not two.',
    steps: [...start('Hello there'), ['link.hold', { ...server, direction: 'down' }], ['phone.write', { text: 'Second words' }], ['server.private', { conversations: 1, messages: 2 }],
      ['link.drop', { ...server, direction: 'down' }], ['link.cut', server], ['link.release', { ...server, direction: 'down' }], ['phone.retry-if-offered'], ['phone.says-once', { text: 'Second words' }],
      ['server.private', { conversations: 1, messages: 2 }], ['people.private', { who: 'b', conversations: 1, messages: ['Hello there', 'Second words'] }], ['people.private', { who: 'c', conversations: 0, unread: 0 }]],
  },
  {
    name: 'private-lost-first-send', kind: 'private', about: 'The answer to the first private send, which starts the conversation, is lost: Retry goes with the same ID, and the server and the reader have it once.',
    steps: [['phone.open-channel'], ['phone.write-privately', { to: ['b'], text: 'First words', hold: 'down' }], ['server.private', { conversations: 1, messages: 1 }],
      ['link.drop', { ...server, direction: 'down' }], ['link.cut', server], ['link.release', { ...server, direction: 'down' }], ['phone.retry-if-offered'],
      ['phone.open-private'], ['phone.says-once', { text: 'First words' }],
      ['people.private', { who: 'b', conversations: 1, messages: ['First words'] }], ['server.private', { conversations: 1, messages: 1 }], ['people.private', { who: 'c', conversations: 0, unread: 0 }]],
  },
  {
    name: 'private-reconnect', kind: 'private', about: 'A send while the server is out of reach goes once when it is back.',
    steps: [...start('Good morning'), ['link.refuse', server], ['link.cut', server], ['phone.write', { text: 'While away' }], ['phone.sees', { words: ['privateSending', 'privateMaybe', 'privateFailed'] }],
      ['link.allow', server], ['phone.retry-if-offered'], ['phone.says-once', { text: 'While away' }],
      ['server.private', { conversations: 1, messages: 2 }], ['people.private', { who: 'b', conversations: 1, messages: ['Good morning', 'While away'] }], ['people.private', { who: 'c', conversations: 0, unread: 0 }]],
  },
  {
    name: 'private-restart', kind: 'private', about: 'The app dies after its send arrived and before it heard so: after the restart there is one message, not two.',
    steps: [...start('Hi again'), ['link.hold', { ...server, direction: 'down' }], ['phone.write', { text: 'Before restart' }], ['server.private', { conversations: 1, messages: 2 }],
      ['phone.kill'], ['link.drop', { ...server, direction: 'down' }], ['link.cut', server], ['link.release', { ...server, direction: 'down' }],
      ['phone.open'], ['phone.open-channel'], ['phone.open-private'], ['phone.retry-if-offered'], ['phone.says-once', { text: 'Before restart' }],
      ['server.private', { conversations: 1, messages: 2 }], ['people.private', { who: 'b', conversations: 1, messages: ['Hi again', 'Before restart'] }], ['people.private', { who: 'c', conversations: 0, unread: 0 }]],
  },
]

/** What a world must offer for the private scenarios: without it they are not offered, never passed. */
export function privateMissing(world, scenario = { steps: [] }) {
  const missing = []
  if (!world.links?.server) missing.push('links.server (the fault proxy to the Spaces server)')
  if (typeof world.server?.private !== 'function') missing.push('server.private')
  if (typeof world.server?.privateMessages !== 'function') missing.push('server.privateMessages (the message IDs the server holds)')
  const desktop = { 'desktop.open-private-list': 'openList', 'desktop.shows-by-itself': 'waitShown', 'desktop.opens-private': 'open', 'desktop.reply-private': 'reply', 'desktop.private': 'conversations', 'desktop.remove': 'removeMember' }
  for (const name of new Set(scenario.steps.map(([action]) => desktop[action]).filter(Boolean))) {
    if (typeof world.desktopSide?.[name] !== 'function') missing.push(`desktopSide.${name} (the desktop app as a party)`)
  }
  return missing
}
