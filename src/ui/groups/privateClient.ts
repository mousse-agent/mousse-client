import type { GroupAudience, GroupPermissionCalls, GroupPermissionMethod, PrivateConversation, PrivateWith } from './groupPermissions'
import type { PrivateDraft, PrivateDraftBody } from './groupPrivateDrafts'
import { codeOf } from './problems'

type Send = <T>(method: string, input: object) => Promise<T>
/** `floor`: the last message this person may not read, for the client's use alone. */
type Listed = PrivateConversation & { partial?: boolean; floor: string }
type Kind = 'start' | 'send' | 'people'
/** What became of one change, by its ID. */
type Change = { intent: { kind: Kind; input: unknown }; conversationId: string; receipt?: unknown }
type Channels = { groupId: string; memberId: string; ownerId: string; channelIds: string[] }

/** Calls of the client below the contract, which only this file makes. */
const CHANNELS = 'groups.private.channels', STATUS = 'groups.private.status'
const CONVERSATIONS = ['groups.private.preview', 'groups.private.list', 'groups.private.open', 'groups.private.history', 'groups.private.start', 'groups.private.send', 'groups.private.people'] as const
/** They come together or not at all. */
export const PRIVATE_NATIVE: readonly string[] = [CHANNELS, STATUS, ...CONVERSATIONS]
const CONVERSATION = new Set<string>(CONVERSATIONS)
const HANDLED = new Set<string>([...CONVERSATIONS, 'groups.private.drafts.list', 'groups.private.drafts.save'])

/** Made here of the client's own calls. */
export const isPrivateCall = (method: string) => HANDLED.has(method)

const cannotCheck = { code: 'cannot_check' }
const refuse = (code = 'cannot_check'): never => { throw { code } }
function check(ok: unknown): asserts ok { if (!ok) throw cannotCheck }
const counter = (value: unknown): value is string => typeof value === 'string' && /^(0|[1-9]\d{0,18})$/.test(value)
const whole = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0
const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0

/** The same value whatever the order of its keys. One that is undefined is not there, as in what was sent. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (typeof value !== 'object' || value === null) return value
  return Object.entries(value).filter(([, item]) => item !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([key, item]) => [key, canonical(item)])
}
const alike = (a: unknown, b: unknown) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b))

/**
 * Private conversations work only with every call they are made of, from the build and from the Group (`methods`), and
 * only while the Group's live watch says at once when somebody may no longer read (`watched`). Drafts are another matter:
 * they are in this person's own stream, and offered by their own names alone.
 */
export function privatelyOffered(methods: readonly string[], built: readonly unknown[], watched: boolean): (method: string) => boolean {
  const whole = watched && PRIVATE_NATIVE.every(method => methods.includes(method) && built.includes(method))
  return method => !CONVERSATION.has(method) || whole
}

/** The readers as the contract has them: everybody by name, with this person and the Group's owner among them. */
function audienceOf({ memberId, ownerId }: Channels, value: GroupAudience, chosen?: PrivateWith): GroupAudience {
  check(value && value.unconfirmed === undefined && value.everyone === false && value.laterReadEarlier === false && Array.isArray(value.readers) && Array.isArray(value.bots))
  const people = new Set(value.readers.map(reader => reader.memberId)), bots = new Set(value.bots.map(bot => bot.botId))
  check(people.has(memberId) && people.has(ownerId) && people.size === value.readers.length && bots.size === value.bots.length)
  check(!chosen || (chosen.memberIds.every(id => people.has(id)) && chosen.botIds.length === bots.size && chosen.botIds.every(id => bots.has(id))))
  // Only what the contract names goes on, here and below: nothing else that the client says of a conversation.
  return {
    version: value.version, everyone: false, laterReadEarlier: false,
    readers: value.readers.map(({ memberId, name, why, botId }) => ({ memberId, name, why, ...(botId && { botId }) })),
    bots: value.bots.map(({ botId, name }) => ({ botId, name })),
  }
}

/**
 * The private calls of the contract, made of what the phone's client answers. It is the same client as on the desktop, and
 * this does what `src/mms/groups/private` and `runtime/private.ts` do there. Nothing is kept between calls, and an answer
 * that does not add up is none. `checkedAnswer` then checks the fields.
 */
export function privateClient(send: Send) {
  async function group(groupId: string): Promise<Own> {
    const found = await send<Channels>(CHANNELS, { groupId })
    check(found?.groupId === groupId && text(found.memberId) && text(found.ownerId))
    check(Array.isArray(found.channelIds) && found.channelIds.every(text) && new Set(found.channelIds).size === found.channelIds.length)
    const { memberId, ownerId, channelIds } = found
    return { groupId, memberId, ownerId, channelIds, floors: new Map() }
  }
  /** By conversation, where this person's reading starts: the same through the whole of one call. */
  type Own = Channels & { floors: Map<string, string> }
  async function inChannel(own: Own, channelId: string): Promise<PrivateConversation[]> {
    if (!own.channelIds.includes(channelId)) refuse('not_available')
    const { groupId } = own
    const answer = await send<{ conversations: Listed[]; partial?: boolean; next?: unknown }>('groups.private.list', { groupId, channelId })
    // A part of them would make every count wrong.
    check(answer && Array.isArray(answer.conversations) && !answer.partial && answer.next === undefined)
    return answer.conversations.map(one => {
      const { conversationId, startedBy, under, head, count, unread, floor, repliers, last, readsFrom } = one
      check(!one.partial && one.groupId === groupId && one.channelId === channelId && text(conversationId))
      // `count` is the server's, `floor` this device's: opening skips what it can't decrypt and raises the floor, not the count.
      check(counter(head) && counter(floor) && whole(count) && whole(unread) && unread <= count && BigInt(count) <= BigInt(head) && BigInt(floor) <= BigInt(head))
      const before = own.floors.get(conversationId)
      // Within one call the floor may rise, never fall: nothing hidden comes back.
      check(before === undefined || BigInt(floor) >= BigInt(before))
      own.floors.set(conversationId, floor)
      return {
        groupId, channelId, conversationId, startedBy, head, count, unread, audience: audienceOf(own, one.audience),
        ...(under !== undefined && { under }),
        ...(repliers && { repliers: repliers.map(({ memberId, botId }) => ({ memberId, ...(botId && { botId }) })) }),
        // Who wrote last, never the words: the row has no place for them.
        ...(last && { last: { memberId: last.memberId, ...(last.botId && { botId: last.botId }), text: '' } }),
        ...(readsFrom && { readsFrom: { reason: readsFrom.reason, at: readsFrom.at } }),
      }
    })
  }
  async function list(own: Own, channelId?: string) {
    const all: PrivateConversation[] = []
    for (const one of channelId === undefined ? own.channelIds : [channelId]) all.push(...await inChannel(own, one))
    check(new Set(all.map(one => one.conversationId)).size === all.length)
    return all
  }
  async function conversation(own: Own, conversationId: string, channelId?: string): Promise<PrivateConversation> {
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
    const head = BigInt(place.head), listed = BigInt(own.floors.get(place.conversationId)!)
    // The page's floor may be above the list's: earlier messages this device can't decrypt are skipped, not failed.
    const floor = [BigInt(page.floor ?? '0'), BigInt(answer.excludedThrough), listed].reduce((a, b) => (a > b ? a : b))
    // Nothing from before this person could read here, as the page and as the list say it, and not the channel's message
    // it hangs under.
    check(BigInt(page.floor ?? '0') >= listed && page.messages.every(one => counter(one.sequence) && BigInt(one.sequence) > floor && one.messageId !== place.under))
    if (input.before !== undefined) {
      const end = BigInt(input.before) - 1n
      check(page.head === place.head && end <= head && (page.messages.length > 0 || end <= floor))
    } else if (input.after === undefined) check(page.head === place.head)
    else check(BigInt(page.head) <= head && (page.messages.length > 0 || BigInt(page.head) >= head))
    // Somebody came or went, or a message arrived, while it was read. Reading it changes only what is unread.
    const latest = await conversation(own, place.conversationId, place.channelId)
    // Only a floor that rose may leave fewer messages counted.
    const rose = BigInt(own.floors.get(place.conversationId)!) > listed
    check(alike({ ...latest, unread: 0, count: 0 }, { ...place, unread: 0, count: 0 }) && (rose ? latest.count <= place.count : latest.count === place.count))
    return page
  }

  /** One change, at most once: what became of its ID is asked before it goes, and again when no answer came. */
  async function change(kind: Kind, input: PrivateChangeInput): Promise<{ own: Own; done: Change }> {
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
  const preview = async (own: Own, { groupId, channelId, under, memberIds, botIds }: GroupPermissionCalls['groups.private.preview'][0]) =>
    audienceOf(own, await send<GroupAudience>('groups.private.preview', { groupId, channelId, ...(under ? { under } : {}), memberIds, botIds }), { memberIds, botIds })
  /** The change was made: whatever cannot be read of it now is no word that it was not. */
  const made = <T>(answer: Promise<T>) => answer.catch((): never => refuse('unknown'))

  type In<M extends GroupPermissionMethod> = GroupPermissionCalls[M][0]
  type PrivateChangeInput = In<'groups.private.start'> | In<'groups.private.send'> | In<'groups.private.people'>
  return {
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
