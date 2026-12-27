import type { Input, Message, Method, Request, Session } from '../../src/ui/groups/contract'
import { atlasPreview } from './atlasPreview'

/** A sample message with a time. Only samples have one: the messages Spaces sends carry none. */
export type SampleMessage = Message & { at?: string }

// Who, on which day (0 is today), at what time, and what they wrote. The desktop's sample tells the same story.
const TALK: [memberId: string, day: number, time: string, text: string][] = [
  ['sam', -1, '16:20', 'The room for Saturday’s workshop is booked, 10 to 4.'],
  ['jo', -1, '16:32', 'Great. I’ll draw two posters tonight.'],
  ['jo', -1, '16:33', 'One with the big lettering, one with the paper boats.'],
  ['lee', -1, '16:41', 'I can print them on Friday, before noon.'],
  ['jo', 0, '9:02', 'Both posters are in the shared folder.'],
  ['sam', 0, '9:14', 'They look lovely.'],
  ['sam', 0, '9:14', 'Which poster should we use for Saturday?'],
  ['lee', 0, '9:17', 'The paper boats. You can read it from across the street.'],
  ['lee', 0, '9:31', 'I checked with the print shop too. A3 is fine, and they need the file by 11.'],
]

/** What becomes of a message sent in the sample: it goes at once, after a moment, or not at all. */
export type SampleSend = 'now' | 'slow' | 'fail'

/**
 * Atlas with a #design channel one can open, read and write in: Jo (you), Sam and Lee plan a poster for a Saturday
 * workshop. `dated: false` leaves the times out, as real Groups have none. In memory, for the browser walkthrough and
 * UI tests only.
 */
export function atlasChat({ dated = true, send = 'now', now = new Date() }: { dated?: boolean; send?: SampleSend; now?: Date } = {}) {
  const preview = atlasPreview()
  const { group, groups, channels } = preview
  // One Group, with its people's places in the story.
  groups.splice(1)
  group.myMemberId = 'jo'
  group.members = [
    { memberId: 'jo', name: 'Jo', role: 'owner' },
    { memberId: 'sam', name: 'Sam', role: 'admin' },
    { memberId: 'lee', name: 'Lee', role: 'member' },
  ]
  group.bots = []
  for (const channel of [...channels, ...group.channels]) {
    if (channel.channelId === 'd') channel.name = 'design'
    channel.unread = 0
  }
  for (const channel of channels) Object.assign(channel, { memberIds: channel.isGeneral ? [] : ['jo', 'lee', 'sam'], botIds: [] })

  const talk: SampleMessage[] = TALK.map(([memberId, day, time, text], index) => {
    const [hours, minutes] = time.split(':').map(Number)
    const at = new Date(now.getFullYear(), now.getMonth(), now.getDate() + day, hours, minutes)
    return { messageId: `d-${index + 1}`, sequence: String(index + 1), memberId, text, ...(dated ? { at: at.toISOString() } : {}) }
  })
  // Each channel's messages, and those written here by their client message ID.
  const logs = new Map([['d', { messages: talk, receipts: new Map<string, SampleMessage>() }]])
  const logOf = (channelId: string) => {
    if (!logs.has(channelId)) logs.set(channelId, { messages: [], receipts: new Map() })
    return logs.get(channelId)!
  }

  const request = async (method: Method, input: Input<Method>) => {
    if (method === 'groups.open' || method === 'groups.history') {
      const { groupId, channelId, before } = input as Input<'groups.history'>
      const known = logOf(channelId).messages
      const page = before ? known.filter(message => BigInt(message.sequence) < BigInt(before)).slice(-12) : known
      return structuredClone({ groupId, channelId, head: known.at(-1)?.sequence ?? '0', messages: page })
    }
    if (method === 'groups.send') {
      const { groupId, channelId, clientMessageId, text } = input as Input<'groups.send'>
      if (send === 'fail') throw { code: 'timeout' }
      if (send === 'slow') await new Promise(resolve => setTimeout(resolve, 5000))
      const { messages, receipts } = logOf(channelId)
      let message = receipts.get(clientMessageId)
      if (!message) {
        const sequence = String(messages.length + 1)
        message = { messageId: `${channelId}-${sequence}`, sequence, memberId: 'jo', text, ...(dated ? { at: new Date().toISOString() } : {}) }
        messages.push(message)
        receipts.set(clientMessageId, message)
      }
      return { groupId, channelId, clientMessageId, messageId: message.messageId, sequence: message.sequence }
    }
    return preview.session.request(method, input)
  }
  const session: Session = { ...preview.session, chat: true, request: request as Request }
  return { session, group }
}
