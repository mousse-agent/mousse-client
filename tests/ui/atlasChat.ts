import { base64ToBytes, bytesToBase64 } from '../../src/connection/speech'
import { sha256 } from '../../src/net/crypto'
import { FILE_METHODS, FILE_PIECE, type Changed, type ChannelMessage, type GroupAudience, type GroupsSource, type Input, type Message, type Method, type Request, type Session } from '../../src/ui/groups/contract'
import { atlasPreview } from './atlasPreview'
import { cameLive, whole, wholePage } from './whole'

/** A sample message: `replyTo` for a reply also sent to the channel, which no message the app gets carries. */
export type SampleMessage = Message & Partial<ChannelMessage> & { replyTo?: string }

// Who, on which day (0 is today), at what time, and what they wrote. The desktop's sample tells the same story.
type Line = [memberId: string, day: number, time: string, text: string]
const QUESTION = 'Which poster should we use for Saturday?'
const TALK: Line[] = [
  ['sam', -1, '16:20', 'The room for Saturday’s workshop is booked, 10 to 4.'],
  ['jo', -1, '16:32', 'Great. I’ll draw two posters tonight.'],
  ['jo', -1, '16:33', 'One with the big lettering, one with the paper boats.'],
  ['lee', -1, '16:41', 'I can print them on Friday, before noon.'],
  ['jo', 0, '9:02', 'Both posters are in the shared folder.'],
  ['sam', 0, '9:14', 'They look lovely.'],
  ['sam', 0, '9:14', QUESTION],
  ['lee', 0, '9:17', 'I can put it up on Friday evening once we have picked one.'],
  ['lee', 0, '9:31', 'I checked with the print shop too. A3 is fine, and they need the file by 11.'],
]
// What came back under Sam's question.
const REPLIES: Line[] = [
  ['lee', 0, '9:19', 'The paper boats. You can read it from across the street.'],
  ['sam', 0, '9:22', 'I like the boats too. The lettering looks like a notice.'],
  ['lee', 0, '9:33', 'Then it’s up to you, Jo.'],
]

/** What becomes of a message sent in the sample: it goes at once, after a moment, or not at all. */
export type SampleSend = 'now' | 'slow' | 'fail'
/** A file of a sample message, by the words of that message; `alone` when it has none of its own. */
export type SampleFile = { of: string; alone?: boolean; name: string; type: string; bytes: Uint8Array }

/**
 * Atlas with a #design channel one can open, read and write in: Jo (you), Sam and Lee plan a poster for a Saturday
 * workshop, with replies under Sam's question (atlasReplies.tsx). `readers`: the Group says who can read its channels, or
 * cannot just now. `reactions`: people react to messages. `files`: messages have these, and one can send some. In memory,
 * for the browser walkthrough and UI tests only.
 */
export function atlasChat({ send = 'now', now = new Date(), readers, reactions = false, files }: { send?: SampleSend; now?: Date; readers?: 'yes' | 'told' | 'unknown'; reactions?: boolean; files?: SampleFile[] } = {}) {
  const preview = atlasPreview()
  const { group, groups, channels } = preview
  // One Group, with its people's places in the story.
  groups.splice(1)
  group.myMemberId = 'jo'
  group.revision = '7'
  group.members = [
    { memberId: 'jo', name: 'Jo', role: 'owner' },
    { memberId: 'sam', name: 'Sam', role: 'admin' },
    { memberId: 'lee', name: 'Lee', role: 'member' },
    ...(readers ? [{ memberId: 'kim', name: 'Kim', role: 'member' as const }] : []),
  ]
  // Two Group bots in #design, with their looks as the wire carries them, when the sample says who reads it.
  group.bots = readers ? [
    { botId: 'scout', name: 'Scout', ownerMemberId: 'sam', online: false }, { botId: 'notes', name: 'Notes', ownerMemberId: 'kim', online: false },
  ] : []
  for (const channel of [...channels, ...group.channels]) {
    if (channel.channelId === 'd') channel.name = 'design'
    channel.unread = 0
  }
  for (const channel of channels) Object.assign(channel, { memberIds: channel.isGeneral ? [] : ['jo', 'lee', 'sam'], botIds: group.bots.map(bot => bot.botId) })

  const told = (channelId: string, lines: Line[], first = 1): SampleMessage[] => lines.map(([memberId, day, time, text], index) => {
    const [hours, minutes] = time.split(':').map(Number)
    const at = new Date(now.getFullYear(), now.getMonth(), now.getDate() + day, hours, minutes)
    return { messageId: `${channelId}-${index + first}`, sequence: String(index + first), memberId, text, committed: at.getTime() }
  })
  // What is written here comes after the story, also when the sample is opened before that time of day.
  const early = Math.max(0, new Date(now.getFullYear(), now.getMonth(), now.getDate(), 9, 40).getTime() - now.getTime())
  const clock = () => Date.now() + early

  // Each conversation's messages, and those written here by their client message ID. The replies are a conversation of
  // their own beside the channels, which starts with the message they are under.
  const talk = told('d', TALK)
  const parent = talk.find(message => message.text === QUESTION)!
  const thread = `d:${parent.messageId}`
  const logs = new Map([
    ['d', { messages: talk, receipts: new Map<string, SampleMessage>() }],
    [thread, { messages: [{ ...parent, sequence: '1' }, ...told(thread, REPLIES, 2)], receipts: new Map<string, SampleMessage>() }],
  ])
  const logOf = (channelId: string) => {
    if (!logs.has(channelId)) logs.set(channelId, { messages: [], receipts: new Map() })
    return logs.get(channelId)!
  }
  /** The clock of a message that is written or changed here: later than all of the story. */
  let changes = 100
  /** Writes one of Jo's messages, once for each client message ID. */
  function write(channelId: string, clientMessageId: string, text: string, extra?: Pick<SampleMessage, 'replyTo' | 'mentions' | 'files' | 'fallback'>) {
    const { messages, receipts } = logOf(channelId)
    let message = receipts.get(clientMessageId)
    if (!message) {
      const sequence = String(messages.length + 1)
      message = { messageId: `${channelId}-${sequence}`, sequence, clock: String(++changes), memberId: 'jo', text, committed: clock(), ...extra }
      messages.push(message)
      receipts.set(clientMessageId, message)
    }
    return message
  }

  const sending: { send: SampleSend; upload: SampleSend } = { send, upload: 'now' }
  let changed: ((event: Changed) => void) | undefined
  const watchers = new Set<() => void>()
  // Whether each reply also goes to the channel, as asked when it was first sent: Retry keeps it.
  const alsoFor = new Map<string, boolean>()
  let state = { count: REPLIES.length, people: [...new Set(REPLIES.map(([memberId]) => memberId))], also: false }
  function update(next: Partial<typeof state>) {
    state = { ...state, ...next }
    for (const watcher of [...watchers]) watcher()
  }
  const replies = {
    channelId: thread,
    parent,
    state: () => state,
    watch: (watcher: () => void) => { watchers.add(watcher); return () => { watchers.delete(watcher) } },
    setAlso: (also: boolean) => update({ also }),
  }

  // Scout is Sam's bot, and Kim is not in #design but owns Notes, which is. `told`: the phone hears of changes.
  const audience = (channelId: string): GroupAudience => ({
    version: Number(group.revision), everyone: channelId !== 'd', laterReadEarlier: true,
    readers: [
      { memberId: 'jo', name: 'Jo', why: 'you' }, { memberId: 'sam', name: 'Sam', why: 'member' }, { memberId: 'lee', name: 'Lee', why: 'member' },
      { memberId: 'kim', name: 'Kim', ...(channelId === 'd' ? { why: 'bot_owner', botId: 'notes' } as const : { why: 'member' } as const) },
    ],
    bots: [{ botId: 'scout', name: 'Scout' }, { botId: 'notes', name: 'Notes' }],
  })

  if (reactions) {
    talk[4]!.reactions = [{ emoji: '❤️', memberIds: ['sam', 'lee'] }, { emoji: '🎉', memberIds: ['jo'] }]
    talk[7]!.reactions = [{ emoji: '👍', memberIds: ['jo', 'sam'] }]
  }

  // The bytes of every file, by their hash, and what goes up now. `sending.upload`: what becomes of the next pieces.
  const stored = new Map<string, Uint8Array>()
  const hex = (bytes: Uint8Array) => Array.from(sha256(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
  for (const { of, alone, name, type, bytes } of files ?? []) {
    const message = talk.find(({ text }) => text === of)!, hash = hex(bytes)
    stored.set(hash, bytes)
    message.files = [...message.files ?? [], { index: message.files?.length ?? 0, name, type, size: String(bytes.length), sha256: hash }]
    if (alone) message.fallback = true
  }
  const uploads = new Map<string, Input<'groups.files.begin'> & { had: number[] }>()
  const upTo = (uploadId: string) => {
    const { had, size } = uploads.get(uploadId)!
    return { uploadId, offset: String(had.length), complete: had.length === Number(size) }
  }

  const request = async (method: Method, input: Input<Method>) => {
    if (files && method === 'groups.files.begin') {
      const about = input as Input<'groups.files.begin'>
      if (!uploads.has(about.sha256)) uploads.set(about.sha256, { ...about, had: [] })
      return upTo(about.sha256)
    }
    if (files && method === 'groups.files.part') {
      const { uploadId, data } = input as Input<'groups.files.part'>, { had, size } = uploads.get(uploadId)!
      if (sending.upload === 'slow') await new Promise(resolve => setTimeout(resolve, 700))
      if (sending.upload === 'fail' && had.length * 2 > Number(size)) throw { code: 'timeout' }
      for (const byte of base64ToBytes(data)) had.push(byte)
      if (had.length === Number(size)) stored.set(uploadId, Uint8Array.from(had))
      return upTo(uploadId)
    }
    if (files && method === 'groups.files.read') {
      const { messageId, index, offset, channelId } = input as Input<'groups.files.read'>
      const file = logOf(channelId).messages.find(message => message.messageId === messageId)!.files![index]!
      const bytes = stored.get(file.sha256)!, at = Number(offset)
      return { offset, size: file.size, sha256: file.sha256, data: bytesToBase64(bytes.subarray(at, at + FILE_PIECE)), more: at + FILE_PIECE < bytes.length }
    }
    if (method === 'groups.react') {
      const { messageId, emoji, on, ...place } = input as Input<'groups.react'>
      const message = logOf(place.channelId).messages.find(one => one.messageId === messageId)!, others = message.reactions ?? []
      const memberIds = [...others.find(one => one.emoji === emoji)?.memberIds.filter(id => id !== 'jo') ?? [], ...on ? ['jo'] : []]
      message.reactions = (others.some(one => one.emoji === emoji) ? others : [...others, { emoji, memberIds }])
        .map(one => (one.emoji === emoji ? { emoji, memberIds } : one)).filter(one => one.memberIds.length)
      message.clock = String(++changes)
      return { ...place, message: structuredClone(whole(message)) }
    }
    if (method === 'groups.messages.read') {
      const { groupId, channelId, sequence } = input as Input<'groups.messages.read'>
      return { groupId, channelId, maxRead: sequence, unread: 0 }
    }
    if (method === 'groups.features') return { methods: [...readers ? ['groups.audience'] : [], ...files ? FILE_METHODS : []] }
    if (method === 'groups.audience') {
      if (readers === 'unknown') throw { code: 'cannot_check' }
      return audience((input as Input<'groups.audience'>).channelId)
    }
    if (method === 'groups.open' || method === 'groups.history') {
      const { groupId, channelId, before } = input as Input<'groups.history'>
      const known = logOf(channelId).messages
      const page = before ? known.filter(message => BigInt(message.sequence) < BigInt(before)).slice(-12) : known
      return structuredClone(wholePage({ groupId, channelId, head: known.at(-1)?.sequence ?? '0', messages: page }))
    }
    if (method === 'groups.send') {
      const { groupId, channelId, clientMessageId, text, mentions, files: sent } = input as Input<'groups.send'>
      if (channelId === thread && !alsoFor.has(clientMessageId)) {
        alsoFor.set(clientMessageId, state.also)
        update({ also: false })
      }
      if (sending.send === 'fail') throw { code: 'timeout' }
      if (sending.send === 'slow') await new Promise(resolve => setTimeout(resolve, 5000))
      const message = write(channelId, clientMessageId, text || 'Sent a file. Update Mousse to see it.', {
        mentions, ...(text ? {} : { fallback: true }),
        ...(sent ? { files: sent.map((id, index) => { const { name, type, size } = uploads.get(id)!; return { index, name, type, size, sha256: id } }) } : {}),
      })
      if (channelId === thread) {
        const written = logOf(thread).messages.slice(1)
        update({ count: written.length, people: [...new Set(written.map(reply => reply.memberId))] })
        if (alsoFor.get(clientMessageId)) {
          // The channel under the replies is told of it, as of any message.
          changed?.(cameLive({ groupId, channelId: 'd' }, write('d', clientMessageId, text, { replyTo: parent.messageId })))
        }
      }
      return { groupId, channelId, clientMessageId, messageId: message.messageId, sequence: message.sequence }
    }
    return preview.session.request(method, input)
  }
  const watch: Session['watch'] = async (groupId, channelIds) => {
    changed?.({ groupId, reason: 'coverage', channels: channelIds.map(channelId => ({ channelId, place: 'live', head: '0' })) })
  }
  const session: Session = { ...preview.session, chat: true, request: request as Request, ...(readers && readers !== 'told' ? {} : { watch }) }
  const source: GroupsSource = { session: async () => session, listen: async change => { changed = change; return () => { changed = undefined } } }
  return { session, source, group, replies, sending }
}
