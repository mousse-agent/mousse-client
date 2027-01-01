// The messages of a channel while its chat is open. What this phone saved shows at once, a page brings the newest, and
// the Group's live watch keeps them from there. Pages, live changes and answers all replace a message whole (`groupCopy.ts`).
import { cachedCopy, chatKey, groupsScopeOf, savedChat } from '../../connection/groupsCache'
import { MESSAGE_IDS, SENT_IDS, isPage, type ChannelMessage, type HistoryInput, type MessagesEvent, type Page, type Request, type Watched } from './contract'
import { emptyCopy, isBehind, listOf, MAIN_LIST, raised, withEvent, withMessages, withPage, withRead, type GroupCopy } from './groupCopy'
import { codeOf, needsUpdate, noLongerRead, UNSEEN } from './problems'

/** A list of the channel on screen: its main one, or the replies to a message. */
export type ListState = {
  /** Why its newest messages could not be read (a code). */
  failed?: string
  /** The page of older messages. */
  earlier: 'idle' | 'loading' | 'failed'
  /** What was new as it was opened, or as the person came back to the app: the messages after one number, up to another. */
  news?: { after: string; to: string }
}
export type ChannelState = {
  /** What shows. None before the first page, and once the channel may no longer be read. */
  copy?: GroupCopy
  lists: ReadonlyMap<string, ListState>
  /** How often its server answered this chat. */
  answers: number
}
const IDLE: ListState = { earlier: 'idle' }
export const listState = ({ lists }: ChannelState, list = MAIN_LIST) => lists.get(list) ?? IDLE

/** Where a list is drawn. */
export type Pane = {
  /** The messages somebody looks at who does not follow the newest: they stay where they are. */
  reading(): readonly string[]
  /** What is drawn is about to change. */
  hold(): void
  /** Nothing lies over it: what comes in is read. */
  onTop(): boolean
}

type Port = {
  groupId: string
  channelId: string
  me(): string
  /** As of the list of Groups that shows now. */
  request(): Request
  /** What was written here and may have arrived, for the Group's client to look for on a page. */
  unsure(): string[]
  /** The Group's client found one of them. That is final, as a receipt is. */
  arrived(clientMessageId: string, message: ChannelMessage): void
  /** Whether a message is known to be one written here. */
  written(messageId: string): boolean
  /** Refused, as far as is known. */
  lost(): boolean
  /** A read of the channel begins, which orders it against those of every other screen. */
  begins(): number
  /** It was answered. False when a later one was refused: nothing of it may show. */
  answered(read: number): boolean
  /** It was refused. False when a later one was answered. `under`: what was saved from an earlier answer goes. */
  refused(read: number, under?: number): boolean
}
/** Whether a read is still wanted, and what orders its answer: with other reads, and with what is saved. */
type By = { wanted(): boolean; read?: number; since?: () => boolean; under?: number }

/** A page older than changes that are no longer at hand is asked for again this often. */
const TRIES = 3
/** From so many numbers before the message somebody reads their channel is read again, so there is some of it above. */
const ABOVE = 20n
/**
 * How long a read holds the next one back. The phone's own code gives one up after 30 seconds: this is for a call that
 * never comes back at all.
 */
const READ_MS = 35_000
/** How long a message of ours that came live waits for the answer to its send, before the server is asked which it is. */
const RECEIPT_MS = 1_500

const hidden = () => document.visibilityState !== 'visible'
/** The answer, or `timeout` once `ms` passed. */
function within<T>(answer: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject({ code: 'timeout' }), ms) })
  return Promise.race([answer, late]).finally(() => clearTimeout(timer))
}

export function createChannelHistory(port: Port) {
  const { groupId, channelId } = port, at = { groupId, channelId }, key = chatKey(groupId, channelId)
  const cache = () => groupsScopeOf(port.request())
  const listeners = new Set<() => void>()
  let state: ChannelState = { copy: port.lost() ? undefined : cachedCopy(cache()?.peek(key)), lists: new Map(), answers: 0 }
  const panes = new Map<string, Pane>()
  /** Changes may have been missed since `copy`: the next page takes its place. */
  let stale = false
  /** Where the live updates are. `told`: what they said since `from`, for a page that is still to come. */
  let line: { place: string; from: string; told: MessagesEvent[] } | undefined
  /** The last live word, where a message of ours came whose send got no answer yet. It would stand there twice. */
  let unsettled: Extract<MessagesEvent, { reason: 'messages' }> | undefined
  /** Messages up to this one are gone. Nothing lifts it, not a server either that has them back from a backup. */
  let floor: string | undefined
  /** Another one once the channel was lost: what was asked for before that shows nothing. */
  let turn = 0
  let closed = false
  let ready: (() => void) | undefined

  function set(next: Partial<ChannelState>) {
    if ('copy' in next && next.copy !== state.copy) hold()
    state = { ...state, ...next }
    for (const listener of [...listeners]) listener()
  }
  const hold = () => { for (const pane of panes.values()) pane.hold() }
  const withList = (list: string, next: Partial<ListState>) => new Map(state.lists).set(list, { ...listState(state, list), ...next })
  const setList = (list: string, next: Partial<ListState>) => set({ lists: withList(list, next) })
  function show(next: GroupCopy, { since = cache()?.mark(key), under = cache()?.begin() }: Partial<By> = {}, more?: Partial<ChannelState>) {
    const copy = raised(next, floor), scope = cache()
    floor = copy.floor
    set({ copy, ...more })
    // One that is about to be replaced is of no use later, unless nothing better was saved.
    if (scope && under !== undefined && !scope.outdated(under) && (!stale || copy.place === undefined)) scope.write(key, savedChat(copy, Date.now()), since, under)
  }

  /** Whether the channel keeps itself up to date. */
  const live = () => !!line && !stale && state.copy?.place !== undefined

  /** The messages that can be a send of ours without an answer, as far as can be told here. The client says which one. */
  function doubtful(messages: readonly ChannelMessage[]) {
    const { copy } = state
    return port.unsure().length ? messages.filter(m => m.memberId === port.me() && !m.botId && !port.written(m.messageId)
      && !(copy && BigInt(m.sequence) <= BigInt(copy.head))) : []
  }
  /** Shows what waited for a send to be answered. */
  function settle() {
    const last = unsettled
    unsettled = undefined
    if (last && state.copy && !stale) show(withEvent(state.copy, { ...last, messages: [] }))
  }
  function applied(copy: GroupCopy, event: MessagesEvent): GroupCopy {
    if (event.reason !== 'messages' || event.more) return withEvent(copy, event)
    const waits = doubtful([...copy.arriving ?? [], ...event.messages]).length > 0
    if (waits && !unsettled) setTimeout(() => { if (unsettled) void open() }, RECEIPT_MS)
    unsettled = waits ? event : undefined
    return withEvent(copy, waits ? { ...event, more: true } : event)
  }

  /**
   * One page. The Group's client is asked which messages on it are sends of ours without an answer, so none shows beside
   * itself. Those it had no word on, as they began meanwhile, are looked at again.
   */
  async function ask(method: 'groups.open' | 'groups.history', input: Omit<HistoryInput, 'groupId' | 'channelId'>, wanted: () => boolean): Promise<Page> {
    const asked = new Set<string>(), unasked = () => port.unsure().filter(id => !asked.has(id)).slice(0, SENT_IDS)
    async function once(method: 'groups.open' | 'groups.history', input: Omit<HistoryInput, 'groupId' | 'channelId'>, clientMessageIds: string[]) {
      for (const id of clientMessageIds) asked.add(id)
      const page = await port.request()(method, { ...at, ...input, ...(clientMessageIds.length ? { clientMessageIds } : {}) })
      if (!isPage(page, at) || page.parentId !== input.parentId) throw { code: 'unreadable' }
      const messages = page.messages.map(({ clientMessageId, ...message }) => {
        if (clientMessageId !== undefined && wanted()) port.arrived(clientMessageId, message)
        return message
      })
      return { ...page, messages }
    }
    const page = await once(method, input, unasked())
    for (let rest = unasked(); rest.length && wanted(); rest = unasked()) {
      const again = doubtful(page.messages)
      if (!again.length) break
      const from = BigInt(again[0]!.sequence)
      for (let before = BigInt(again.at(-1)!.sequence) + 1n; before > from && wanted();) {
        const { from: first, older } = await once('groups.history', { ...(input.parentId ? { parentId: input.parentId } : {}), before: String(before) }, rest)
        if (!older) break
        before = BigInt(first)
      }
    }
    return page
  }
  /** The number a reader further up is at, when that is among the older messages that this lacks. */
  function above(copy: GroupCopy): bigint | undefined {
    const list = copy.lists.get(MAIN_LIST), known = state.copy?.messages
    const numbers = (panes.get(MAIN_LIST)?.reading() ?? []).flatMap(id => { const message = known?.get(id); return message ? [BigInt(message.sequence)] : [] })
    const first = numbers.reduce<bigint | undefined>((least, number) => (least === undefined || number < least ? number : least), undefined)
    return first !== undefined && list?.older && first < BigInt(list.from) ? first : undefined
  }
  /** What is new in a list up to `to`: from where this person had read it, until they read on. Replies are only for who follows them (`isNew`). */
  function newsOf(list: string, to: string, read = '0', isNew = false): ListState['news'] {
    const { news } = listState(state, list)
    if (news) return news.after === read && BigInt(to) > BigInt(news.to) ? { ...news, to } : news
    return isNew ? { after: read, to } : undefined
  }
  /** Reads a page and shows it with the rest. `anew`: in place of the rest. Undefined when nothing of it may show. */
  async function add(method: 'groups.open' | 'groups.history', { anew, ...asked }: { parentId?: string; before?: string; after?: string; anew?: true }, by: By): Promise<Page | undefined> {
    const list = asked.parentId ?? MAIN_LIST
    for (let tries = 0; tries < TRIES; tries++) {
      const from = line
      const page = await ask(method, asked, by.wanted)
      if (!by.wanted() || (by.read !== undefined && !port.answered(by.read))) return undefined
      const newest = anew || (asked.before === undefined && asked.after === undefined)
      // While nothing is told live, only a page can say that the server went back to an earlier state.
      const known = !anew && !stale && state.copy && (line || !newest || !isBehind(state.copy, page)) ? state.copy : undefined
      // The channel starts over meanwhile, with its newest page. This one belongs to what was there.
      if (!known && (!newest || list !== MAIN_LIST)) return page
      // Its updates began while it was read: what changed between the two was not told.
      const missed = !known && from !== line
      let copy = withPage(known ?? emptyCopy(line && !missed ? { place: line.from } : {}), page, asked)
      if (!copy) continue
      // The reader is further up than this reaches: from there on all of it is read first, and nothing moves for them.
      const reading = newest && !anew && list === MAIN_LIST ? above(copy) : undefined
      if (reading !== undefined) {
        let next = await add('groups.history', { after: String(reading > ABOVE ? reading - ABOVE : 0n), anew: true }, by)
        while (next?.newer) next = await add('groups.history', { after: next.to }, by)
        if (!next) return undefined
        continue
      }
      if (!known && line && !missed) {
        const { told } = line
        line = { place: line.place, from: line.place, told: [] }
        for (const event of told) copy = applied(copy, event)
      }
      // As it stood before this: that it is read now can be told live before the page is here.
      const { parent, maxRead } = page, isNew = asked.parentId ? !!parent && 'replies' in parent && !!parent.replies?.unread : maxRead !== undefined
      const now: Partial<ListState> = newest ? { failed: undefined, news: newsOf(list, copy.head, maxRead, isNew) } : {}
      if (method === 'groups.open') copy = withRead(copy, { maxRead: page.messages.at(-1)?.sequence ?? '0', ...(asked.parentId ? { parentId: list, unread: 0 } : {}) })
      stale = missed
      show(copy, by, { answers: state.answers + 1, lists: withList(list, now) })
      if (newest) settle()
      if (missed) again = true
      return page
    }
    throw { code: 'unavailable' }
  }

  let running: Promise<void> | undefined, again = false, asker: Request | undefined
  /** An older page was refused: none is asked for until the channel's newest one says what became of the access. */
  let held = false
  /** Reads the newest messages. What asks for that while it is done has it done once more. */
  function open(): Promise<void> {
    again = true
    return running ??= (async () => {
      while (again && !closed) {
        again = false
        await readNewest()
      }
      running = undefined
    })()
  }
  async function readNewest() {
    asker = port.request()
    const scope = cache(), mine = turn, read = port.begins()
    let late = false
    const by = { wanted: () => !closed && mine === turn && !late, read, since: scope?.mark(key), under: scope?.begin() }
    // That an update is missing stays said until there is an answer: the line over the chat does not come and go.
    const { failed } = listState(state)
    if (failed && !needsUpdate(failed)) setList(MAIN_LIST, { failed: undefined })
    try {
      await within(add('groups.open', {}, by), READ_MS)
      held = false
    } catch (reason) {
      const code = codeOf(reason)
      // Also once the chat closed: nothing saved stays then, and posting stops.
      if (noLongerRead(code) && !port.refused(read, by.under)) return void (again = true)
      if (closed || (mine !== turn && !noLongerRead(code))) return
      // The return to the app reads it.
      if (code !== UNSEEN) setList(MAIN_LIST, { failed: code })
    } finally {
      late = true
      ready?.()
    }
    seen()
    // Nobody tells of what came under a message meanwhile.
    if (!live()) for (const list of panes.keys()) if (list !== MAIN_LIST) void readReplies(list)
    void complete()
  }
  const reading = new Set<string>()
  /** Reads the newest replies to a message. While the channel starts over they wait for its page, which has them read. */
  async function readReplies(parentId: string) {
    if (closed || hidden() || stale || !state.copy || reading.has(parentId)) return
    const mine = turn, wanted = () => !closed && mine === turn
    reading.add(parentId)
    if (listState(state, parentId).failed) setList(parentId, { failed: undefined })
    try {
      await within(add('groups.open', { parentId }, { wanted }), READ_MS)
      // The server went back to an earlier state: the channel starts over.
      if (wanted() && !stale && !state.copy.lists.has(parentId)) void open()
    } catch (reason) {
      const code = codeOf(reason)
      if (!wanted() || code === UNSEEN) return
      setList(parentId, { failed: code })
      // It decides nothing by itself, as a later read may have been allowed: the channel's newest page says so.
      if (noLongerRead(code)) void open()
    } finally {
      reading.delete(parentId)
    }
    seen()
    void complete()
  }

  /** What somebody can see now is read: messages of others that came live, and replies that are not here yet. */
  function seen() {
    for (const [list, pane] of panes) if (pane.onTop()) void seenIn(list)
  }
  const marking = new Set<string>()
  /** Opening a list says so itself. */
  async function seenIn(list: string): Promise<void> {
    const { copy } = state, stretch = copy?.lists.get(list), mine = turn, of = list === MAIN_LIST ? {} : { parentId: list }
    if (list !== MAIN_LIST && !stretch?.live && !listState(state, list).failed) return readReplies(list)
    const newest = copy && listOf(copy, list).filter(m => m.botId || m.memberId !== port.me()).at(-1)?.sequence
    if (closed || marking.has(list) || stale || hidden() || !stretch?.live || !newest || BigInt(newest) <= BigInt(stretch.maxRead ?? '0')) return
    marking.add(list)
    try {
      const { maxRead, unread } = await port.request()('groups.messages.read', { ...at, ...of, sequence: newest })
      if (mine === turn && state.copy) show(withRead(withRead(state.copy, { ...of, maxRead: newest }), { ...of, maxRead, ...(list === MAIN_LIST ? {} : { unread }) }))
    } catch {
      // It stays unread until the next message, or until the list shows again.
      return
    } finally {
      marking.delete(list)
    }
    // Another one came meanwhile.
    if (panes.get(list)?.onTop()) return seenIn(list)
  }
  /** How far each list on screen was read as the person left the app. */
  const left = new Map<string, string | undefined>()
  const completing = new Set<string>()
  /** A live message that did not fit shows as far as it came, and is read whole. */
  async function complete() {
    const stateOf = (m: ChannelMessage) => m.messageId + m.clock
    const parts = [...state.copy?.messages.values() ?? []].filter(m => m.partial && !completing.has(stateOf(m))).slice(-MESSAGE_IDS)
    if (!parts.length) return
    for (const part of parts) completing.add(stateOf(part))
    await port.request()('groups.messages.get', { ...at, messageIds: parts.map(m => m.messageId) }).then(({ messages }) => put(messages), () => {})
    for (const part of parts) completing.delete(stateOf(part))
  }
  /** Messages an answer brought, each as it stands now. */
  function put(messages: readonly ChannelMessage[]) {
    if (!closed && state.copy) show(withMessages(state.copy, messages))
  }

  const history = {
    /** A list is on screen, from now until the returned function is called. */
    show(list: string, pane: Pane) {
      panes.set(list, pane)
      const { copy } = state, stretch = copy?.lists.get(list)
      // The channel's own list is read by its page. Replies that are here already are read as they show.
      if (list !== MAIN_LIST && live() && stretch?.live) {
        setList(list, { news: newsOf(list, copy!.head, stretch.maxRead, !!copy!.messages.get(list)?.replies?.unread) })
        seen()
      } else if (list !== MAIN_LIST) void readReplies(list)
      return () => {
        panes.delete(list)
        const lists = new Map(state.lists)
        if (lists.delete(list)) set({ lists })
      }
    },
    hold,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    state: () => state,
    /**
     * Reads what the phone saved, and the newest messages. `known` is called once it is clear from where the live
     * updates go on.
     */
    start(known: () => void) {
      closed = false
      ready = () => { ready = undefined; if (!closed) known() }
      const scope = cache(), mine = turn
      if (state.copy || !scope || port.lost()) ready()
      else void scope.read(key).then(entry => {
        const copy = cachedCopy(entry)
        // The server was faster.
        if (copy && !closed && !state.copy && mine === turn && !port.lost()) set({ copy })
      }, () => {}).then(() => ready?.())
      void open()
    },
    /** From where the live updates of this channel go on. Nothing: from now. */
    place: () => state.copy?.place ?? '',
    /** The live watch is up, and tells of this channel from here on. One that shows another place missed some. */
    covered({ place, head, floor: upTo, reset }: Watched) {
      const goesOn = !reset && line?.place === place, was = stale, { copy } = state
      if (!goesOn) line = { place, from: place, told: [] }
      stale = !!copy && (was || !!reset || !(goesOn ? copy.place !== undefined : copy.place === place))
      if (copy && !stale && raised(copy, upTo) !== copy) show(raised(copy, upTo))
      // One that waits for its page from this place already gets it. A lost channel that is told of is allowed again.
      if ((stale && !(was && goesOn)) || listState(state).failed || (!copy && !running)) void open()
      // What came while the person was away is told now.
      if (state.copy) for (const list of panes.keys()) if (listState(state, list).news) setList(list, { news: newsOf(list, head, state.copy.lists.get(list)?.maxRead) })
    },
    /** What happened to its messages, told live. */
    heard(event: MessagesEvent) {
      if (!line || closed) return
      line.place = event.place
      if (stale || state.copy?.place === undefined) return void line.told.push(event)
      line.from = event.place
      show(applied(state.copy, event))
      seen()
      void complete()
    },
    /** A send was answered, or taken back. */
    settled() { if (unsettled && !doubtful(state.copy?.arriving ?? []).length) settle() },
    /** Reads the newest messages of a list. Replies wait for a channel that starts over. */
    open: (list = MAIN_LIST) => (list === MAIN_LIST || stale || !state.copy ? open() : readReplies(list)),
    live,
    /** The list of Groups was read anew: what failed is asked again, and what nobody keeps up to date. */
    refresh() {
      for (const list of panes.keys()) if (list !== MAIN_LIST && listState(state, list).failed) void readReplies(list)
      if (live() && !listState(state).failed) seen()
      else if (!running) void open()
      // The one on its way was asked for an earlier list. It may be all that is needed.
      else if (asker !== port.request()) void running.then(() => { if (!closed && asker !== port.request()) history.refresh() })
    },
    seen,
    /** The person leaves the app, or is back. */
    away(now: boolean) {
      if (now) {
        left.clear()
        for (const [list, pane] of panes) if (pane.onTop()) left.set(list, state.copy?.lists.get(list)?.maxRead)
        return
      }
      for (const [list, after] of left) if (panes.has(list)) setList(list, { news: after === undefined || !state.copy ? undefined : { after, to: state.copy.head } })
      left.clear()
      seen()
    },
    put,
    /** Reads the page before the oldest message shown. One at a time, and only while the channel's server answers. */
    async earlier(list = MAIN_LIST): Promise<void> {
      const stretch = state.copy?.lists.get(list), mine = turn
      if (closed || !stretch?.older || !state.answers || held || listState(state, list).earlier === 'loading' || hidden()) return
      const wanted = () => !closed && mine === turn
      setList(list, { earlier: 'loading' })
      let next: ListState['earlier'] = 'idle'
      try {
        await within(add('groups.history', { ...(list === MAIN_LIST ? {} : { parentId: list }), before: stretch.from }, { wanted }), READ_MS)
      } catch (reason) {
        if (!wanted()) return
        // It decides nothing by itself, as a later read may have been allowed: the newest page says so.
        held = noLongerRead(codeOf(reason))
        if (held) void open()
        else if (!hidden()) next = 'failed'
      }
      if (wanted()) setList(list, { earlier: next })
    },
    /** Reads back in a list until this message is here, or can't be. */
    async find(list: string, messageId: string): Promise<void> {
      for (let from: string | undefined; ;) {
        const stretch = state.copy?.lists.get(list)
        if (closed || !stretch?.older || stretch.from === from || listOf(state.copy!, list).some(message => message.messageId === messageId)) return
        from = stretch.from
        await history.earlier(list)
      }
    },
    /** Access was lost: nothing read stays or comes back. */
    lose() {
      turn++
      stale = held = false
      unsettled = undefined
      if (line) line = { place: line.place, from: line.place, told: [] }
      set({ copy: undefined, lists: new Map() })
    },
    /** The chat closed, or the person signed out: nothing on its way shows or is saved any more. */
    close() {
      closed = true
      set({ lists: new Map([...state.lists].map(([list, one]) => [list, one.earlier === 'loading' ? { ...one, earlier: 'idle' as const } : one])) })
    },
  }
  return history
}
export type ChannelHistory = ReturnType<typeof createChannelHistory>
