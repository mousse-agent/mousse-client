import type { GroupAudience, GroupPermissionMethod, GroupReader, GroupRequest, Input, Method, PrivateConversation, Request } from '../../src/ui/groups/contract'
import type { PrivateDraft } from '../../src/ui/groups/groupPrivateDrafts'
import type { atlasChat } from './atlasChat'

type Sample = ReturnType<typeof atlasChat>
const PRIVATE: GroupPermissionMethod[] = ['groups.audience', 'groups.private.preview', 'groups.private.start', 'groups.private.list', 'groups.private.open',
  'groups.private.history', 'groups.private.send', 'groups.requests.list', 'groups.requests.cancel', 'groups.requests.confirm', 'groups.requests.mine', 'groups.private.people', 'groups.private.drafts.list', 'groups.private.drafts.save']

/**
 * The Atlas sample with private conversations and requests, as the contract has them. In memory, for the browser
 * walkthrough and UI tests only: nothing here decides who may read or do anything.
 */
export function atlasPrivate(sample: Sample, more: GroupPermissionMethod[] = []) {
  const { session, group } = sample
  // Lee owns the Group in this story, so every reason to read shows.
  group.role = 'member'
  for (const member of group.members) member.role = member.memberId === 'lee' ? 'owner' : 'member'
  const plain = session.request
  const name = (id: string) => group.members.find(m => m.memberId === id)?.name ?? id
  const reader = (memberId: string, why: GroupReader['why'], botId?: string): GroupReader => ({ memberId, name: name(memberId), why, ...(botId ? { botId } : {}) })
  function audience(memberIds: string[], botIds: string[], version = 1): GroupAudience {
    // The Group's owner reads it as that, also when somebody chose them.
    const readers = [reader('jo', 'you'), ...memberIds.map(id => reader(id, id === 'lee' ? 'group_owner' : 'chosen'))]
    for (const id of botIds) { const owner = group.bots.find(b => b.botId === id)!.ownerMemberId; if (!readers.some(r => r.memberId === owner)) readers.push(reader(owner, 'bot_owner', id)) }
    if (!readers.some(r => r.memberId === 'lee')) readers.push(reader('lee', 'group_owner'))
    return { version, everyone: false, laterReadEarlier: false, readers, bots: botIds.map(botId => ({ botId, name: group.bots.find(b => b.botId === botId)!.name })) }
  }
  type Said = { messageId: string; sequence: string; memberId: string; botId?: string; text: string; mentions?: string[] }
  const conversations = new Map<string, { conversation: PrivateConversation; messages: Said[]; receipts: Map<string, Said> }>()
  function add(conversationId: string, under: string | undefined, botIds: string[], memberIds: string[], said: Omit<Said, 'messageId' | 'sequence'>[], unread = 0) {
    const messages = said.map((one, i) => ({ ...one, messageId: `${conversationId}-${i + 1}`, sequence: String(i + 1) }))
    conversations.set(conversationId, { messages, receipts: new Map(), conversation: {
      groupId: group.groupId, channelId: 'd', conversationId, ...(under ? { under } : {}), startedBy: 'jo', audience: audience(memberIds, botIds),
      head: String(messages.length), count: messages.length, unread,
    } })
  }
  add('p1', 'd-7', ['scout'], [], [
    { memberId: 'jo', text: 'What did the print shop charge us last time?', mentions: ['scout'] },
    { memberId: 'sam', botId: 'scout', text: '48 euros for twenty A3 posters, in September.' },
  ], 1)
  const requests: GroupRequest[] = []
  const state = { fail: undefined as string | undefined, added: undefined as string | undefined, addedBot: undefined as string | undefined, lose: undefined as Method | undefined, version: 1 }
  const calls: { method: Method; input: unknown }[] = []
  /** Kept drafts, as the service keeps them: an edit replaces the version it names, and nothing else. */
  const drafts: PrivateDraft[] = []
  const edits = new Map<string, string>()
  const live = (memberIds: string[], botIds: string[]) => audience([...memberIds, ...(state.added ? [state.added] : [])], state.addedBot ? [...botIds, state.addedBot] : botIds, state.version)

  const request = (async (method: Method, input: Input<Method>) => {
    calls.push({ method, input })
    const channel = input as { groupId: string; channelId: string; conversationId?: string }
    switch (method) {
      case 'groups.features': return { methods: [...PRIVATE, ...more, ...(await plain('groups.features', input as Input<'groups.features'>)).methods.filter(one => one.startsWith('groups.files.'))] }
      case 'groups.audience': {
        const one = channel.conversationId && conversations.get(channel.conversationId)
        // The version of a channel is the Group's revision, of a private conversation its own.
        return one ? one.conversation.audience : plain('groups.audience', input as Input<'groups.audience'>)
      }
      case 'groups.private.preview': { const { memberIds, botIds } = input as Input<'groups.private.preview'>; return live(memberIds, botIds) }
      case 'groups.private.list': return { conversations: [...conversations.values()].filter(o => channel.channelId === undefined || o.conversation.channelId === channel.channelId).map(({ conversation, messages }) => ({
        ...conversation, count: messages.length, repliers: messages.filter((one, i) => messages.findIndex(other => (other.botId ?? other.memberId) === (one.botId ?? one.memberId)) === i).map(one => ({ memberId: one.memberId, ...(one.botId ? { botId: one.botId } : {}) })), last: messages.at(-1) && { memberId: messages.at(-1)!.memberId, botId: messages.at(-1)!.botId, text: messages.at(-1)!.text } })) }
      case 'groups.private.start': {
        const start = input as Input<'groups.private.start'>
        if (state.fail) throw { code: state.fail }
        if (start.audienceVersion !== state.version) throw { code: 'readers_changed' }
        const id = `p-${start.clientMessageId}`
        if (!conversations.has(id)) add(id, start.under, start.botIds, start.memberIds, [{ memberId: 'jo', text: start.text, mentions: start.mentions }])
        const { conversation, messages } = conversations.get(id)!
        return { conversation, receipt: { groupId: group.groupId, channelId: 'd', clientMessageId: start.clientMessageId, messageId: messages[0]!.messageId, sequence: '1' } }
      }
      case 'groups.private.open': {
        const one = conversations.get(channel.conversationId!)
        if (!one) throw { code: 'not_available' }
        one.conversation.unread = 0
        return { groupId: group.groupId, channelId: 'd', head: String(one.messages.length), messages: structuredClone(one.messages) }
      }
      case 'groups.private.send': {
        const { conversationId, clientMessageId, text, mentions } = input as Input<'groups.private.send'>
        const one = conversations.get(conversationId)
        if (!one) throw { code: 'not_available' }
        if (state.fail) throw { code: state.fail }
        let said = one.receipts.get(clientMessageId)
        if (!said) {
          const sequence = String(one.messages.length + 1)
          said = { messageId: `${conversationId}-${sequence}`, sequence, memberId: 'jo', text, mentions }
          one.messages.push(said)
          one.receipts.set(clientMessageId, said)
        }
        return { groupId: group.groupId, channelId: 'd', clientMessageId, messageId: said.messageId, sequence: said.sequence }
      }
      case 'groups.private.people': {
        const { conversationId, memberIds, botIds, audienceVersion } = input as Input<'groups.private.people'>
        const { conversation } = conversations.get(conversationId)!
        if (audienceVersion !== conversation.audience.version) throw { code: 'readers_changed' }
        const { readers, bots, version } = conversation.audience
        conversation.audience = audience([...readers.filter(r => r.why === 'chosen').map(r => r.memberId), ...memberIds], [...bots.map(b => b.botId), ...botIds], version + 1)
        return conversation.audience
      }
      case 'groups.private.drafts.list': return structuredClone({ drafts })
      case 'groups.private.drafts.save': {
        const { opId, replaces, draft } = input as Input<'groups.private.drafts.save'>, same = JSON.stringify(input)
        if (edits.has(opId) && edits.get(opId) !== same) throw { code: 'id_conflict' }
        if (!edits.has(opId)) {
          edits.set(opId, same)
          const at = drafts.findIndex(one => one.id === replaces)
          if (at >= 0) drafts.splice(at, 1)
          if (draft) drafts.push({ id: opId, draft })
        }
        if (state.lose === method) throw { code: 'timeout' }
        return structuredClone({ drafts })
      }
      case 'groups.requests.list': return { requests: requests.filter(r => r.channelId === channel.channelId) }
      case 'groups.requests.cancel':
      case 'groups.requests.confirm':
      case 'groups.requests.mine': {
        const { requestId } = input as { requestId: string }
        const at = requests.findIndex(r => r.requestId === requestId)
        requests[at] = { ...requests[at]!, state: method === 'groups.requests.cancel' ? 'cancelled' : 'working', notice: undefined, confirm: undefined, can: [] }
        return {}
      }
      default: return plain(method, input)
    }
  }) as Request
  Object.assign(session, { request })
  return { ...sample, request, conversations, requests, state, calls, audience, add, drafts }
}
/** A request under one of the sample's messages. */
export const asked = (more: Partial<GroupRequest>): GroupRequest => ({
  groupId: 'atlas', channelId: 'd', requestId: `r-${more.messageId}`, version: 1, messageId: 'd-5', botId: 'scout', askerId: 'jo', state: 'notice', can: [], ...more,
})
