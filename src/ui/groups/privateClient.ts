import type { GroupAudience, GroupPermissionCalls, GroupPermissionMethod, PrivateConversation, PrivateWith } from './groupPermissions'
import type { PrivateDraft, PrivateDraftBody } from './groupPrivateDrafts'
import { codeOf } from './problems'

type Send = <T>(method: string, input: object) => Promise<T>
type Listed = PrivateConversation & { partial?: boolean }
type Kind = 'start' | 'send' | 'people'
/** What became of one change, by its ID. */
type Change = { intent: { kind: Kind; input: unknown }; conversationId: string; receipt?: unknown }
type Channels = { groupId: string; memberId: string; ownerId: string; channelIds: string[] }

/** Calls of the client below the contract, which only this file makes. */
const CHANNELS = 'groups.private.channels', STATUS = 'groups.private.status'
const READS = ['groups.private.preview', 'groups.private.list', 'groups.private.open', 'groups.private.history'] as const
const WRITES = ['groups.private.start', 'groups.private.send', 'groups.private.people'] as const
const DRAFTS = ['groups.private.drafts.list', 'groups.private.drafts.save'] as const
const HANDLED = new Set<string>([...READS, ...WRITES, ...DRAFTS])

const cannotCheck = { code: 'cannot_check' }
const refuse = (code = 'cannot_check'): never => { throw { code } }
function check(ok: unknown): asserts ok { if (!ok) throw cannotCheck }
const counter = (value: unknown): value is string => typeof value === 'string' && /^(0|[1-9]\d{0,18})$/.test(value)
const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0

/** The same value whatever the order of its keys. One that is undefined is not there, as in what was sent. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (typeof value !== 'object' || value === null) return value
  return Object.entries(value).filter(([, item]) => item !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([key, item]) => [key, canonical(item)])
}
const alike = (a: unknown, b: unknown) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b))

/** Of what both the build and the Group name: a private call only with those it is made of. */
export function privatelyOffered(methods: readonly string[], built: readonly unknown[]): (method: GroupPermissionMethod) => boolean {
  const has = (method: string) => methods.includes(method) && built.includes(method)
  return method => !HANDLED.has(method) || (has(CHANNELS) && has('groups.private.list') && (!(WRITES as readonly string[]).includes(method) || (has('groups.private.preview') && has(STATUS))))
}

/** The readers as the contract has them: everybody by name, with this person and the Group's owner among them. */
function audienceOf({ memberId, ownerId }: Channels, value: GroupAudience, chosen?: PrivateWith): GroupAudience {
  check(value && value.unconfirmed === undefined && value.everyone === false && value.laterReadEarlier === false && Array.isArray(value.readers) && Array.isArray(value.bots))
  const people = new Set(value.readers.map(reader => reader.memberId)), bots = new Set(value.bots.map(bot => bot.botId))
  check(people.has(memberId) && people.has(ownerId) && people.size === value.readers.length && bots.size === value.bots.length)
  check(!chosen || (chosen.memberIds.every(id => people.has(id)) && chosen.botIds.length === bots.size && chosen.botIds.every(id => bots.has(id))))
  return value
}

/**
 * The private calls of the contract, made of what the phone's client answers. It is the same client as on the desktop, and
 * this does what `src/mms/groups/private` and `runtime/private.ts` do there. Nothing is kept between calls, and an answer
 * that does not add up is none. `checkedAnswer` then checks the fields.
 */
export function privateClient(send: Send) {
  async function group(groupId: string): Promise<Channels> {
    const found = await send<Channels>(CHANNELS, { groupId })
    check(found?.groupId === groupId && text(found.memberId) && text(found.ownerId))
    check(Array.isArray(found.channelIds) && found.channelIds.every(text) && new Set(found.channelIds).size === found.channelIds.length)
    return found
  }
  async function inChannel(own: Channels, channelId: string): Promise<PrivateConversation[]> {
    if (!own.channelIds.includes(channelId)) refuse('not_available')
    const { groupId } = own
    const answer = await send<{ conversations: Listed[]; partial?: boolean; next?: unknown }>('groups.private.list', { groupId, channelId })
    // A part of them would make every count wrong.
    check(answer && Array.isArray(answer.conversations) && !answer.partial && answer.next === undefined)
    return answer.conversations.map(({ partial, last, ...one }) => {
      check(!partial && one.groupId === groupId && one.channelId === channelId && text(one.conversationId))
      check(counter(one.head) && Number.isSafeInteger(one.count) && one.unread <= one.count && BigInt(one.count) <= BigInt(one.head))
      audienceOf(own, one.audience)
      // Who wrote last, never the words: the row has no place for them.
      return { ...one, ...(last && { last: { memberId: last.memberId, ...(last.botId && { botId: last.botId }), text: '' } }) }
    })
  }
  async function list(own: Channels, channelId?: string) {
    const all: PrivateConversation[] = []
    for (const one of channelId === undefined ? own.channelIds : [channelId]) all.push(...await inChannel(own, one))
    check(new Set(all.map(one => one.conversationId)).size === all.length)
    return all
  }
  async function conversation(own: Channels, conversationId: string, channelId?: string): Promise<PrivateConversation> {
    const found = (await list(own, channelId)).find(one => one.conversationId === conversationId)
    return found ?? refuse('not_available')
  }

  async function read(method: 'groups.private.open' | 'groups.private.history', input: { groupId: string; conversationId: string; after?: string; before?: string }) {
    const own = await group(input.groupId)
    const place = await conversation(own, input.conversationId)
    type Page = GroupPermissionCalls['groups.private.open'][1]
    const answer = await send<{ conversationId: string; audienceVersion: number; excludedThrough: string; page: Page }>(method, input)
    check(answer && answer.conversationId === place.conversationId && answer.audienceVersion === place.audience.version && counter(answer.excludedThrough))
    const { page } = answer
    check(page && page.groupId === place.groupId && page.channelId === place.channelId && counter(page.head) && counter(page.floor ?? '0') && Array.isArray(page.messages))
    const head = BigInt(place.head), floor = BigInt(page.floor ?? '0')
    // Nothing from before this person could read here, and not the channel's message it hangs under.
    check(floor >= BigInt(answer.excludedThrough) && page.messages.every(one => counter(one.sequence) && BigInt(one.sequence) > floor && one.messageId !== place.under))
    if (input.before !== undefined) {
      const end = BigInt(input.before) - 1n
      check(page.head === place.head && end <= head && (page.messages.length > 0 || end <= floor))
    } else if (input.after === undefined) check(page.head === place.head)
    else check(BigInt(page.head) <= head && (page.messages.length > 0 || BigInt(page.head) >= head))
    // Somebody came or went, or a message arrived, while it was read. Reading it changes only what is unread.
    const latest = await conversation(own, place.conversationId, place.channelId)
    check(alike({ ...latest, unread: 0 }, { ...place, unread: 0 }))
    return page
  }

  /** One change, at most once: what became of its ID is asked before it goes, and again when no answer came. */
  async function change(kind: Kind, input: PrivateChangeInput): Promise<{ own: Channels; done: Change }> {
    const own = await group(input.groupId)
    const opId = 'opId' in input ? input.opId : input.clientMessageId
    const lookup = () => send<Change | null>(STATUS, { groupId: input.groupId, opId })
    let done = await lookup()
    if (done === null) {
      const { audience, botIds } = 'conversationId' in input
        ? await conversation(own, input.conversationId).then(({ audience }) => ({ audience, botIds: audience.bots.map(bot => bot.botId) }))
        : await preview(own, input).then(audience => ({ audience, botIds: input.botIds }))
      if (audience.version !== input.audienceVersion) refuse('readers_changed')
      if ('mentions' in input && !input.mentions.every(id => botIds.includes(id))) refuse('not_available')
      try {
        done = await send<Change>(`groups.private.${kind}`, input)
      } catch (reason) {
        if (!['unavailable', 'timeout', 'unknown', 'offline'].includes(codeOf(reason))) throw reason
        // It may have gone all the same. Not known still, the person may send it again under the same ID.
        done = await lookup().catch(() => null)
        if (!done) throw reason
      }
    }
    check(done && done.intent)
    if (done.intent.kind !== kind || !alike(done.intent.input, input)) refuse('id_conflict')
    check(text(done.conversationId) && (!('conversationId' in input) || done.conversationId === input.conversationId))
    return { own, done }
  }
  const preview = async (own: Channels, { groupId, channelId, under, memberIds, botIds }: GroupPermissionCalls['groups.private.preview'][0]) =>
    audienceOf(own, await send<GroupAudience>('groups.private.preview', { groupId, channelId, ...(under ? { under } : {}), memberIds, botIds }), { memberIds, botIds })
  /** The change was made: whatever cannot be read of it now is no word that it was not. */
  const made = <T>(answer: Promise<T>) => answer.catch((): never => refuse('unknown'))

  type In<M extends GroupPermissionMethod> = GroupPermissionCalls[M][0]
  type PrivateChangeInput = In<'groups.private.start'> | In<'groups.private.send'> | In<'groups.private.people'>
  return {
    handles: (method: string) => HANDLED.has(method),
    /** Who reads one conversation. */
    async audience({ groupId, channelId, conversationId }: { groupId: string; channelId: string; conversationId: string }) {
      return (await conversation(await group(groupId), conversationId, channelId)).audience
    },
    async request(method: string, asked: object): Promise<unknown> {
      switch (method) {
        case 'groups.private.preview': {
          const input = asked as In<typeof method>
          return preview(await group(input.groupId), input)
        }
        case 'groups.private.list': {
          const input = asked as In<typeof method>
          return { conversations: await list(await group(input.groupId), input.channelId) }
        }
        case 'groups.private.open':
        case 'groups.private.history': return read(method, asked as In<typeof method>)
        case 'groups.private.start': {
          const input = asked as In<typeof method>
          const { own, done } = await change('start', input)
          return made(conversation(own, done.conversationId, input.channelId).then(started => {
            check(done.receipt && started.under === input.under && started.startedBy === own.memberId)
            return { conversation: started, receipt: done.receipt }
          }))
        }
        case 'groups.private.send': return (await change('send', asked as In<typeof method>)).done.receipt ?? refuse('unknown')
        case 'groups.private.people': {
          const input = asked as In<typeof method>
          const { own } = await change('people', input)
          return (await made(conversation(own, input.conversationId))).audience
        }
        case 'groups.private.drafts.list':
        case 'groups.private.drafts.save': {
          const input = asked as In<typeof method>
          const { edits } = await send<{ edits: unknown }>(method, input)
          return { drafts: draftsOf(input, edits, 'opId' in input ? input : undefined) }
        }
        default: return refuse('not_available')
      }
    },
  }
}

type Edit = { groupId: string; channelId: string; opId: string; replaces: string | null; draft: PrivateDraftBody | null }
/**
 * The drafts that a channel's edits leave. The client gives them in the order they were made, also across devices. One that
 * replaces something not there, or two under one ID, make the whole of it unknown: none is dropped or guessed.
 */
function draftsOf(place: { groupId: string; channelId: string }, edits: unknown, saved?: Edit): PrivateDraft[] {
  check(Array.isArray(edits))
  const seen = new Map<string, Edit>(), active = new Map<string, PrivateDraft>()
  for (const edit of edits as Edit[]) {
    check(edit && edit.groupId === place.groupId && edit.channelId === place.channelId && text(edit.opId) && (edit.replaces === null || text(edit.replaces)) && edit.draft !== undefined)
    const before = seen.get(edit.opId)
    if (before) {
      check(alike(before, edit))
      continue
    }
    if (edit.replaces !== null) {
      check(seen.get(edit.replaces)?.draft)
      active.delete(edit.replaces)
    } else check(edit.draft)
    seen.set(edit.opId, edit)
    if (edit.draft) active.set(edit.opId, { id: edit.opId, draft: edit.draft })
  }
  check(!saved || alike(seen.get(saved.opId), saved))
  return [...active.values()]
}
