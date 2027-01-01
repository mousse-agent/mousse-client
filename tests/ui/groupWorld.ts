// Groups as their server holds them, with made-up people and one memory for all of them: what each call and live update
// looks like. The desktop's tests have the same one.
import type { ChannelMessage, ExpiredMessage, HistoryInput, MessagesEvent, Page, Request, Watched } from '../../src/ui/groups/contract'

const hex = (numbers: Iterable<number>) => [...numbers].map(n => n.toString(16).padStart(8, '0')).join('')
export const newId = () => hex(crypto.getRandomValues(new Uint32Array(4)))
/** A stable made-up ID for a name. */
export const idOf = (name: string) =>
  hex([1, 2, 3, 4].map(seed => [...name].reduce((sum, letter) => Math.imul(sum ^ letter.codePointAt(0)!, 0x01000193) >>> 0, Math.imul(0x811c9dc5, seed) >>> 0)))
export const refuse = (code: string) => Object.assign(new Error(code), { code })
type Loose = Record<string, unknown>
const without = <T extends object>(object: T, ...keys: string[]) => Object.fromEntries(Object.entries(object).filter(([key, value]) => !keys.includes(key) && value !== undefined)) as Loose

/** A message as it is written down there. */
export type Kept = Omit<ChannelMessage, 'sequence' | 'clock' | 'replies' | 'answer' | 'question'> & {
  sequence: number; clock: number
  answer?: { version: string; by: string; at: number; replyId?: string; replyVersion?: string }
  question?: { messageId: string; version: string }
}
export type KeptChannel = {
  channelId: string; name: string; isGeneral: boolean; adminsOnly: boolean; clock: number; head: number; floor: number
  messages: Kept[]; done: Record<string, string>; sent: Record<string, { same: string; receipt: Loose }>
  read: Record<string, Record<string, { to: number; at: number }>>; muted: string[]
}
export type KeptGroup = {
  groupId: string; name: string; revision: number; retentionDays: number
  members: { memberId: string; name: string; role: 'owner' | 'admin' | 'member' }[]
  bots: { botId: string; name: string; ownerMemberId: string; online: boolean; look?: string }[]
  channels: KeptChannel[]
  /** Its server is too old for the app, or the app for it (`app`). */
  old?: boolean | 'app'
}
type Change = { group: KeptGroup; channel: KeptChannel } & ({ reason: 'messages'; records: Kept[] } | { reason: 'reset' } | { reason: 'read'; me: string; list: string })

export const newChannel = (channelId: string, name: string): KeptChannel => ({
  channelId, name, isGeneral: name === 'general', adminsOnly: false, clock: 0, head: 0, floor: 0, messages: [], done: {}, sent: {}, read: {}, muted: [],
})

/** Several Groups as their server holds them. */
export class World {
  era = newId()
  groups: KeptGroup[] = []
  readonly now: () => number
  private readonly most: number
  private readonly listeners = new Set<(change: Change) => void>()

  /** `now`: the time, for tests that move it. `page`: the most messages of one page. */
  constructor({ now = Date.now, page = 40 }: { now?: () => number; page?: number } = {}) {
    this.now = now
    this.most = page
  }

  addGroup({ name, people, bots = [], channels = ['general'], retentionDays = 0 }: { name: string; people: string[]; bots?: { name: string; owner?: string }[]; channels?: string[]; retentionDays?: number }) {
    const group: KeptGroup = {
      groupId: idOf('group ' + name), name, revision: 1, retentionDays,
      members: people.map((one, at) => ({ memberId: idOf(one), name: one, role: at ? 'member' : 'owner' })),
      bots: bots.map(({ name, owner = people[0]! }) => ({ botId: idOf('bot ' + name), name, ownerMemberId: idOf(owner), online: true })),
      channels: channels.map(channel => newChannel(idOf(`${name} #${channel}`), channel)),
    }
    this.groups.push(group)
    return group
  }

  group(groupId: string) {
    const group = this.groups.find(g => g.groupId === groupId)
    if (!group) throw refuse('access_denied')
    return group
  }
  channel(groupId: string, channelId: string) {
    const channel = this.group(groupId).channels.find(c => c.channelId === channelId)
    if (!channel) throw refuse('access_denied')
    return channel
  }
  /** How far the live updates of a channel have come for `me`: its changes, and what they read. */
  place(channel: KeptChannel, me: string) {
    return `${this.era}.${channel.clock}.${Math.max(0, ...Object.values(channel.read[me] ?? {}).map(read => read.at))}`
  }
  readTo(channel: KeptChannel, me: string, list = '') {
    return channel.read[me]?.[list]?.to ?? 0
  }

  /** `me` as this member sees it. */
  wire(channel: KeptChannel, record: Kept, me: string, { inner = false, sent = [] }: { inner?: boolean; sent?: readonly string[] } = {}): ChannelMessage {
    const { question, answer } = record
    const message: Loose = {
      ...without(record, 'text', 'removed', 'question', 'answer', 'clientMessageId', 'files'),
      sequence: String(record.sequence), clock: String(record.clock), ...(record.removed ? { text: '', removed: record.removed } : { text: record.text }),
      ...(!record.removed && record.files ? { files: record.files } : {}),
      ...(record.reactions?.length ? {} : { reactions: undefined }),
      ...(question ? { question: { messageId: question.messageId, ...(this.find(channel, question.messageId)?.version !== question.version ? { changed: true } : {}) } } : {}),
      ...(record.clientMessageId && record.memberId === me && sent.includes(record.clientMessageId) ? { clientMessageId: record.clientMessageId } : {}),
    }
    if (inner) return without(message) as ChannelMessage
    const replies = channel.messages.filter(m => m.parentId === record.messageId && !m.removed)
    if (replies.length) {
      const read = this.readTo(channel, me, record.messageId)
      const following = record.memberId === me || record.people?.includes(me) || replies.some(m => m.memberId === me || m.people?.includes(me))
      const unread = replies.filter(m => !m.alsoInChannel && m.sequence > read && (m.botId || m.memberId !== me)).length
      const last = replies.at(-1)!
      const writers = [...new Map(replies.map(({ memberId, botId }) => [botId ?? memberId, { memberId, ...(botId ? { botId } : {}) }] as const).reverse()).values()].slice(0, 5)
      message.replies = { count: replies.length, lastSequence: String(last.sequence), lastAt: last.committed, writers, ...(following ? { following: true, ...(unread ? { unread } : {}) } : {}) }
    }
    if (answer && !record.removed) {
      const chosen = answer.replyId && this.find(channel, answer.replyId)
      const state = !answer.replyId ? 'none' : !chosen || chosen.removed ? 'removed' : chosen.version === answer.replyVersion ? 'chosen' : 'changed'
      message.answer = {
        version: answer.version, state, ...(answer.replyId ? { by: answer.by, at: answer.at } : {}),
        ...(chosen && (state === 'chosen' || state === 'changed') ? { message: this.wire(channel, chosen, me, { inner: true }) } : {}),
      }
    }
    return without(message) as ChannelMessage
  }
  find(channel: KeptChannel, messageId: string) {
    return channel.messages.find(m => m.messageId === messageId && m.sequence > channel.floor)
  }
  /** Something about these messages changed, which moves the channel's clock and is told. */
  touch(group: KeptGroup, channel: KeptChannel, ...records: Kept[]) {
    const all = new Set<Kept | undefined>(records)
    for (const record of records) {
      if (record.parentId) all.add(this.find(channel, record.parentId))
      for (const other of channel.messages) if (other.answer?.replyId === record.messageId || other.question?.messageId === record.messageId) all.add(other)
    }
    const changed = [...all].filter(record => record !== undefined).sort((a, b) => a.sequence - b.sequence)
    channel.clock++
    for (const record of changed) record.clock = channel.clock
    this.tell({ reason: 'messages', group, channel, records: changed })
  }
  private tell(change: Change) {
    for (const listener of this.listeners) listener(change)
  }

  unread(channel: KeptChannel, me: string) {
    const mine = (m: Kept) => !m.botId && m.memberId === me
    const kept = channel.messages.filter(m => m.sequence > channel.floor && !m.removed)
    return {
      unread: kept.filter(m => (!m.parentId || m.alsoInChannel) && !mine(m) && m.sequence > this.readTo(channel, me)).length,
      unreadReplies: kept.filter(m => !m.parentId).reduce((sum, m) => sum + (this.wire(channel, m, me).replies?.unread ?? 0), 0),
      maxRead: String(this.readTo(channel, me)),
    }
  }
  /** The messages under which `me` has unread replies, the newest reply first. */
  repliesTo(channel: KeptChannel, me: string, most = 8) {
    const waiting = channel.messages.filter(m => !m.parentId && m.sequence > channel.floor).map(m => this.wire(channel, m, me)).filter(m => m.replies?.unread)
    return waiting.length ? waiting.sort((a, b) => Number(b.replies!.lastSequence) - Number(a.replies!.lastSequence)).slice(0, most).map(m => m.messageId) : undefined
  }
  private markRead(group: KeptGroup, channel: KeptChannel, me: string, list: string, sequence: number) {
    if (this.readTo(channel, me, list) >= sequence) return
    const read = (channel.read[me] ??= {})
    read[list] = { to: sequence, at: 1 + Math.max(0, ...Object.values(read).map(one => one.at)) }
    this.tell({ reason: 'read', group, channel, me, list })
  }

  page(channel: KeptChannel, me: string, { groupId, channelId, parentId, before, after, around, clientMessageIds: sent = [] }: HistoryInput): Page {
    let list = parentId ?? ''
    if (around) {
      const target = this.find(channel, around)
      if (!target) throw refuse('gone')
      if (!parentId && target.parentId && !target.alsoInChannel) list = target.parentId
    }
    if (list && !this.find(channel, list) && !channel.messages.some(m => m.parentId === list)) throw refuse('gone')
    const all = channel.messages.filter(m => m.sequence > channel.floor && (list ? m.parentId === list : !m.parentId || m.alsoInChannel))
    let from = 0, to = all.length
    if (before !== undefined) to = all.filter(m => m.sequence < Number(before)).length
    if (after !== undefined) from = all.filter(m => m.sequence <= Number(after)).length
    if (around) from = Math.max(0, all.findIndex(m => m.messageId === around) - this.most / 2)
    if (after !== undefined || around) to = Math.min(to, from + this.most)
    else from = Math.max(0, to - this.most)
    const records = all.slice(from, to)
    const known = new Set(records.map(m => m.messageId))
    const parents = list ? [] : [...new Set(records.flatMap(m => (m.parentId && !known.has(m.parentId) ? [m.parentId] : [])))]
    const orExpired = (messageId: string): ChannelMessage | ExpiredMessage => {
      const record = this.find(channel, messageId)
      return record ? this.wire(channel, record, me) : { messageId, expired: true }
    }
    return without({
      groupId, channelId, parentId: list || undefined, parent: list ? orExpired(list) : undefined, clock: String(channel.clock), head: String(channel.head),
      floor: channel.floor ? String(channel.floor) : undefined,
      from: String(after !== undefined ? Math.max(Number(after), channel.floor) + 1 : from ? records[0]!.sequence : channel.floor + 1),
      to: String(to < all.length && before === undefined ? records.at(-1)!.sequence : before === undefined ? channel.head : Number(before) - 1),
      older: from > 0 || undefined, newer: ((after !== undefined || !!around) && to < all.length) || undefined,
      messages: records.map(m => this.wire(channel, m, me, { sent })), parents: parents.length ? parents.map(orExpired) : undefined, maxRead: String(this.readTo(channel, me, list)),
    }) as unknown as Page
  }

  /** What the client answers a request of `me`. */
  ask(me: string, op: string, input: Loose & { groupId?: string; channelId?: string }): unknown {
    const groupsOf = this.groups.filter(g => g.members.some(m => m.memberId === me))
    const summary = (g: KeptGroup) => ({
      groupId: g.groupId, name: g.name, revision: String(g.revision), myMemberId: me, role: g.members.find(m => m.memberId === me)!.role, membersCanAddChannels: true, membersCanInvite: true,
      channels: g.channels.map(c => ({ channelId: c.channelId, name: c.name, isGeneral: c.isGeneral, ...this.unread(c, me) })),
    })
    if (op === 'groups.list')
      return { groups: groupsOf.map(g => (g.old === 'app' ? { groupId: g.groupId, name: g.name, unreachable: 'update_required', channels: [] } : summary(g))) }
    if (!groupsOf.some(g => g.groupId === input.groupId)) throw refuse('access_denied')
    const group = this.group(input.groupId!)
    // A server from before still says what a Group is, and takes nothing new.
    if (group.old === 'app') throw refuse('update_required')
    if (group.old && !['groups.info', 'groups.channels.info', 'groups.features', 'groups.leave', 'groups.delete'].includes(op)) throw refuse('server_update_required')
    if (op === 'groups.info') return { ...summary(group), retentionDays: group.retentionDays, members: group.members, bots: group.bots }
    if (op === 'groups.features') return { groupId: input.groupId, methods: [] }
    const channel = this.channel(input.groupId!, input.channelId!)
    const place = { groupId: input.groupId!, channelId: input.channelId! }
    const byId = (messageId: string) => {
      const record = this.find(channel, messageId)
      if (!record) throw refuse('gone')
      return record
    }
    const at = this.now()
    switch (op) {
      case 'groups.channels.info':
        return {
          ...place, name: channel.name, isGeneral: channel.isGeneral, ...this.unread(channel, me), revision: String(group.revision), memberIds: group.members.map(m => m.memberId),
          botIds: group.bots.map(b => b.botId), canManage: !channel.isGeneral, adminsOnly: channel.adminsOnly, muted: channel.muted.includes(me),
        }
      case 'groups.open': {
        const { parentId = '' } = input as HistoryInput
        const page = this.page(channel, me, input as HistoryInput)
        const newest = page.messages.at(-1)
        if (newest) this.markRead(group, channel, me, parentId, Number(newest.sequence))
        return parentId ? page : without({ ...page, repliesTo: this.repliesTo(channel, me) })
      }
      case 'groups.history':
        return this.page(channel, me, input as HistoryInput)
      case 'groups.messages.get': {
        const { messageIds } = input as { messageIds: string[] }
        const found = messageIds.map(id => this.find(channel, id))
        return { ...place, clock: String(channel.clock), messages: found.flatMap(m => (m ? [this.wire(channel, m, me)] : [])), gone: messageIds.filter((_, i) => !found[i]) }
      }
      case 'groups.messages.read': {
        const { parentId: list = '', sequence } = input as { parentId?: string; sequence: string }
        this.markRead(group, channel, me, list, Number(sequence))
        const unread = list ? this.wire(channel, byId(list), me).replies?.unread ?? 0 : this.unread(channel, me).unread
        return { ...place, ...(list ? { parentId: list } : {}), maxRead: String(this.readTo(channel, me, list)), unread }
      }
      case 'groups.send': {
        const { clientMessageId, createdAt, groupId: _g, channelId: _c, mentions = [], people = [], ...rest } = input as Loose & { clientMessageId: string; createdAt?: number; text: string; parentId?: string; mentions?: string[]; people?: string[] }
        const known = channel.sent[clientMessageId], same = JSON.stringify(input)
        if (known) {
          if (known.same !== same) throw refuse('id_conflict')
          return known.receipt
        }
        if (rest.parentId && this.find(channel, rest.parentId)?.parentId) throw refuse('invalid_request')
        const record = this.write(group, channel, {
          messageId: newId(), ...rest, memberId: me, created: createdAt ?? at, committed: at, version: '0', clientMessageId,
          ...(mentions.length ? { mentions } : {}), ...(people.length ? { people } : {}),
        })
        const receipt = { ...place, ...(rest.parentId ? { parentId: rest.parentId } : {}), clientMessageId, messageId: record.messageId, sequence: String(record.sequence), created: record.created, committed: at }
        channel.sent[clientMessageId] = { same, receipt }
        return receipt
      }
      case 'groups.react': {
        const { messageId, emoji, on } = input as { messageId: string; emoji: string; on: boolean }
        const record = byId(messageId)
        if (record.removed) throw refuse('gone')
        const was = record.reactions?.find(r => r.emoji === emoji)
        if (!!was?.memberIds.includes(me) !== on) {
          const memberIds = on ? [...(was?.memberIds ?? []), me] : was!.memberIds.filter(id => id !== me)
          record.reactions = was
            ? record.reactions!.flatMap(r => (r !== was ? [r] : memberIds.length ? [{ emoji, memberIds }] : []))
            : [...record.reactions ?? [], { emoji, memberIds }]
          this.touch(group, channel, record)
        }
        return { ...place, message: this.wire(channel, record, me) }
      }
      case 'groups.messages.edit':
      case 'groups.messages.remove':
      case 'groups.messages.answer':
        return this.change(group, channel, me, op, input as Loose & { messageId: string; opId: string }, at)
      case 'groups.channels.mute':
        return {}
      default:
        throw refuse('unsupported')
    }
  }
  /** As the app asks it, for `me`. */
  request(me: string): Request {
    return (async (op: string, input: Loose) => structuredClone(this.ask(me, op, input))) as unknown as Request
  }
  /** A new message takes the channel's next number. */
  write(group: KeptGroup, channel: KeptChannel, record: Omit<Kept, 'sequence' | 'clock'>) {
    const written: Kept = Object.assign(record, { sequence: ++channel.head, clock: 0 })
    channel.messages.push(written)
    this.touch(group, channel, written)
    return written
  }
  private change(group: KeptGroup, channel: KeptChannel, me: string, op: string, input: Loose & { messageId: string; opId: string }, at: number) {
    const record = this.find(channel, input.messageId)
    if (!record) return { state: 'gone', messageId: input.messageId, reason: 'expired' }
    const saved = (state = 'saved') => ({ state, message: this.wire(channel, record, me) })
    const same = JSON.stringify(input), known = channel.done[input.opId]
    if (known) {
      if (known !== same) throw refuse('id_conflict')
      return record.removed && op !== 'groups.messages.remove' ? { state: 'gone', messageId: record.messageId, reason: 'removed' } : saved()
    }
    const mine = record.memberId === me
    if (op === 'groups.messages.remove') {
      if (!mine && group.members.find(m => m.memberId === me)!.role === 'member') throw refuse('access_denied')
      if (!record.removed) {
        for (const key of ['files', 'mentions', 'people', 'everyone', 'reactions', 'answer', 'edited', 'fallback'] as const) delete record[key]
        Object.assign(record, { text: '', removed: { by: me, at } })
        this.touch(group, channel, record)
      }
    } else {
      if (!mine || record.botId) throw refuse('access_denied')
      if (record.removed) return { state: 'gone', messageId: record.messageId, reason: 'removed' }
      if (op === 'groups.messages.edit') {
        const { seen, text, mentions, people, everyone } = input as unknown as { seen: string; text: string; mentions: string[]; people?: string[]; everyone?: 'channel' }
        if (record.version !== seen) return saved('changed')
        for (const key of ['mentions', 'people', 'everyone'] as const) delete record[key]
        Object.assign(record, { text, version: newId(), edited: at, ...(mentions.length ? { mentions } : {}), ...(people?.length ? { people } : {}), ...(everyone ? { everyone } : {}) })
      } else {
        const { seen, answer } = input as unknown as { seen: string; answer: { messageId: string; version: string } | null }
        const reply = answer ? this.find(channel, answer.messageId) : undefined
        if (answer && (!reply || reply.removed)) return { state: 'gone', messageId: answer.messageId, reason: reply ? 'removed' : 'expired' }
        if ((record.answer?.version ?? '0') !== seen || (reply && reply.version !== answer!.version)) return saved('changed')
        if (reply && reply.parentId !== record.messageId && reply.question?.messageId !== record.messageId) throw refuse('invalid_request')
        record.answer = { version: newId(), by: me, at, ...(reply ? { replyId: reply.messageId, replyVersion: reply.version } : {}) }
      }
      this.touch(group, channel, record)
    }
    channel.done[input.opId] = same
    return saved()
  }

  private at(where: string) {
    const [name, channelName] = where.split(' #')
    const group = this.groups.find(g => g.name === name)!
    return { group, channel: group.channels.find(c => c.name === channelName)! }
  }
  /** Somebody, a person or a bot by name, writes on another device, in `Group #channel`. */
  say(who: string, where: string, { text, at = this.now(), ...rest }: { text: string; at?: number } & Partial<Pick<Kept, 'messageId' | 'parentId' | 'alsoInChannel' | 'mentions' | 'people' | 'everyone' | 'question' | 'files'>>) {
    const { group, channel } = this.at(where), bot = group.bots.find(b => b.name === who)
    return this.write(group, channel, { messageId: newId(), text, memberId: bot?.ownerMemberId ?? idOf(who), ...(bot ? { botId: bot.botId } : {}), created: at, committed: at, version: '0', ...rest })
  }
  /** What a person does on another device, by their name. */
  by(who: string, where: string, op: string, input: Loose & { messageId?: string }): unknown {
    const { group, channel } = this.at(where)
    const place = { groupId: group.groupId, channelId: channel.channelId }, change = { ...place, opId: newId(), createdAt: this.now() }, me = idOf(who)
    const record = input.messageId ? this.find(channel, input.messageId) : undefined
    if (op === 'edit') return this.ask(me, 'groups.messages.edit', { ...change, seen: record!.version, mentions: [], ...input })
    if (op === 'remove') return this.ask(me, 'groups.messages.remove', { ...change, ...input })
    if (op === 'answer') return this.ask(me, 'groups.messages.answer', { ...change, seen: record!.answer?.version ?? '0', messageId: input.messageId, answer: input.reply ? { messageId: input.reply, version: this.find(channel, input.reply as string)!.version } : null })
    return this.ask(me, op, { ...place, ...input })
  }
  /** Messages up to this number are kept no longer. */
  expire(where: string, upTo: number) {
    const { group, channel } = this.at(where)
    channel.floor = upTo
    channel.clock++
    this.tell({ reason: 'reset', group, channel })
  }

  /** The live updates of these channels for `me`, from the places they were left at. Gives the watch's answer. */
  watch(me: string, { groupId, channelIds, places = {} }: { groupId: string; channelIds: string[]; places?: Record<string, string> }, deliver: (event: MessagesEvent) => void) {
    const group = this.group(groupId)
    if (group.old) throw refuse(group.old === 'app' ? 'update_required' : 'server_update_required')
    const watched = channelIds.map(id => this.channel(groupId, id))
    const of = (channel: KeptChannel) => ({ groupId, channelId: channel.channelId, place: this.place(channel, me) })
    const changed = (channel: KeptChannel, records: Kept[]): MessagesEvent => ({ ...of(channel), reason: 'messages', clock: String(channel.clock), messages: records.map(m => this.wire(channel, m, me)) })
    const read = (channel: KeptChannel, list: string): MessagesEvent => ({
      ...of(channel), reason: 'read', maxRead: String(this.readTo(channel, me, list)),
      ...(list ? { parentId: list, unread: this.wire(channel, this.find(channel, list)!, me).replies?.unread ?? 0 } : {}),
    })
    const listener = (change: Change) => {
      const { channel } = change
      if (change.group !== group || !watched.includes(channel)) return
      if (change.reason === 'messages') deliver(structuredClone(changed(channel, change.records)))
      else if (change.reason === 'reset') deliver({ ...of(channel), reason: 'reset', cause: 'floor', floor: String(channel.floor) })
      else if (change.me === me) deliver(read(channel, change.list))
    }
    this.listeners.add(listener)
    const missed: MessagesEvent[] = []
    const channels = watched.map((channel): Watched => {
      const [era, clock, reads] = (places[channel.channelId] ?? '').split('.')
      const reset = !!era && era !== this.era
      if (era && !reset) {
        const later = channel.messages.filter(m => m.clock > Number(clock) && m.sequence > channel.floor)
        // The place of each covers only what was told by then: the app can stop in between.
        const upTo = (told: string | number) => `${era}.${channel.clock}.${told}`
        if (later.length) missed.push({ ...structuredClone(changed(channel, later)), place: upTo(reads!) })
        for (const [list, { at }] of Object.entries(channel.read[me] ?? {}).sort(([, a], [, b]) => a.at - b.at))
          if (at > Number(reads) && (!list || this.find(channel, list))) missed.push({ ...read(channel, list), place: upTo(at) })
      }
      // Where its events go on: from the place asked with, unless there is none, or it is of another life of the server.
      const from = era && !reset ? places[channel.channelId]! : this.place(channel, me)
      return { channelId: channel.channelId, place: from, head: String(channel.head), maxRead: this.unread(channel, me).maxRead, ...(channel.floor ? { floor: String(channel.floor) } : {}), ...(reset ? { reset: true } : {}) }
    })
    return { ack: { groupId, channels, revision: String(group.revision) }, missed, stop: () => { this.listeners.delete(listener) } }
  }
}
