// Private conversations on a Group of one plain server (no recovery services), from the phone, with two more members on
// their own devices. Each scenario ends with what the server holds and with what each other member's device shows.
//
// The world, beyond what steps.mjs names:
//   links.server  the fault proxy between the phone and the Spaces server (the phone's profile points at it)
//   people        { b, c }: other members on their own devices (the bench's real clients), each
//                 { name, privateConversations({ channelId }), privateSend({ conversationId, text }), privateUnread({ channelId }) }
//                 `privateConversations` gives `[{ conversationId, messages: [{ text }] }]`, and throws `{ code }` when refused.
//   admin         { removeMember(who) }: the Group's owner takes a member out ('phone' is the phone's own member)
//   server        { private({ groupId, channelId }) }: `{ conversations, messages }` counted from the server's own records
import { linkOf, say, shown, sleep, StepFailed, timing, until } from './step-tools.mjs'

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
  /** Locks the message box, picks who it is for, checks the box names them, and sends. */
  async 'phone.write-privately'(world, { to, text }) {
    const { phone } = world
    await phone.tap('Write privately')
    for (const who of to) await phone.tap(nameOf(world, who))
    await phone.tap('Done')
    await PRIVATE_ACTIONS['phone.readers'](world, { to })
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
      try { listed = await one.privateConversations(where) } catch (error) { return refused ? true : `refused (${error?.code ?? error})` }
      if (refused) return `not refused: ${listed.length} conversation(s)`
      if (conversations !== undefined && listed.length !== conversations) return `${listed.length} conversation(s)`
      if (messages) {
        const texts = (listed[0]?.messages ?? []).map((message) => message.text)
        if (JSON.stringify(texts) !== JSON.stringify(messages)) return `messages ${JSON.stringify(texts)}`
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
  /** Member `who` answers in the conversation; with `refused`, the server must refuse it. */
  async 'people.send-private'(world, { who, text, refused }) {
    const one = person(world, who)
    const [conversation] = await one.privateConversations({ channelId: world.place.channelId }).catch(() => [])
    try {
      if (!conversation && refused) return
      if (!conversation) throw new StepFailed(`${one.name} has no conversation to answer in`)
      await one.privateSend({ conversationId: conversation.conversationId, text })
    } catch (error) {
      if (refused && !(error instanceof StepFailed)) return
      throw error
    }
    if (refused) throw new StepFailed(`${one.name} could still send after being taken out`)
  },

  /** The server holds this many private conversations in the channel, and messages in them, and still does after `settle`. */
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
  },
}

const start = (text) => [['phone.open-channel'], ['phone.write-privately', { to: ['b'], text }], ['phone.open-private'], ['phone.says-once', { text }]]
const server = { via: 'server' }

export const PRIVATE_SCENARIOS = [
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
