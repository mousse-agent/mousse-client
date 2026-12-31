// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { botChatCache } from '../../src/connection/botChatCache'
import { BotGoneError } from '../../src/connection/bots'
import { FollowedBot, type BotChatShown } from '../../src/connection/followedBot'
import { LiveViews, VIEW_LIVE, type LiveModel } from '../../src/connection/liveViews'
import { memoryThreadCacheBackend } from '../../src/connection/threadCache'
import { NetError } from '../../src/net/errors'
import type { LiveViewHandlers } from '../../src/net/engine/client'
import type { LiveBatch, LiveChange, LivePosition, LiveSubject } from '../../src/net/live'
import type { LiveState } from '../../src/net/liveReader'
import type { SessionLink } from '../../src/net/session'

const LISTS: LiveSubject = { kind: 'lists' }

interface Opened { subject: LiveSubject; after?: LivePosition; handlers: LiveViewHandlers; closed: boolean }

/** A link that only opens views, and what it opened. */
function fakeLink() {
  const opened: Opened[] = []
  const closing = new Set<(error: Error) => void>()
  let refuse: NetError | undefined
  const link = {
    state: 'open' as 'open' | 'closed',
    onClose(listener: (error: Error) => void) { closing.add(listener); return () => closing.delete(listener) },
    view(subject: LiveSubject, handlers: LiveViewHandlers) {
      if (refuse) throw refuse
      const view: Opened = { subject, after: handlers.after(), handlers, closed: false }
      opened.push(view)
      return { close: () => { view.closed = true } }
    },
  }
  return {
    link: link as unknown as SessionLink,
    opened,
    refuse: (error?: NetError) => { refuse = error },
    close() {
      link.state = 'closed'
      for (const view of opened.filter((entry) => !entry.closed)) view.handlers.ended(new NetError('peer_offline'))
      for (const listener of closing) listener(new NetError('peer_offline'))
    },
  }
}

/** A view's model that writes down what it is told. */
class Told implements LiveModel {
  batches: Array<{ batch: LiveBatch; live: boolean }> = []
  states: LiveState[] = []
  leaves = 0
  apply(batch: LiveBatch, live: boolean) { this.batches.push({ batch, live }) }
  changed(state: LiveState) { this.states.push(state) }
  left() { this.leaves += 1 }
}

const full = (seq: number, run = 'run-1', state: unknown = {}): LiveBatch => ({ at: { run, seq }, full: state })
const changes = (seq: number, ...list: LiveChange[]): LiveBatch => ({ at: { run: 'run-1', seq }, changes: list })
const settle = () => vi.advanceTimersByTimeAsync(0)

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('the live views of one computer', () => {
  async function following(subject = LISTS) {
    const views = new LiveViews()
    const first = fakeLink()
    views.attach(first.link)
    const { model, release } = views.follow(subject, () => new Told())
    await settle()
    return { views, first, model, release }
  }

  it('keeps what is shown through a dropped link and goes on from the last whole batch on the next one', async () => {
    const { views, first, model } = await following()
    first.opened[0]!.handlers.batch(full(3))
    first.close()
    await settle()
    // A dropped link says nothing about the computer: it catches up, it is not offline.
    expect(model.states).toEqual(['live', 'catching_up'])
    await vi.advanceTimersByTimeAsync(60_000)
    const second = fakeLink()
    views.attach(second.link)
    await settle()
    expect(second.opened).toMatchObject([{ subject: LISTS, after: { run: 'run-1', seq: 3 } }])
    second.opened[0]!.handlers.batch(changes(4, { type: 'a', data: 1 }))
    expect(model.states.at(-1)).toBe('live')
    // What it missed is not news of now; what comes next is.
    second.opened[0]!.handlers.batch(changes(5, { type: 'a', data: 2 }))
    expect(model.batches.map((entry) => entry.live)).toEqual([false, false, true])
  })

  it('is offline only by the computer’s own status, and reads again as soon as it is back', async () => {
    const { views, first, model } = await following()
    first.opened[0]!.handlers.batch(full(1))
    views.setOnline(false)
    expect(model.states.at(-1)).toBe('offline')
    expect(first.opened[0]!.closed).toBe(true)
    views.setOnline(true)
    await settle()
    expect(model.states.at(-1)).toBe('catching_up')
    expect(first.opened[1]).toMatchObject({ after: { run: 'run-1', seq: 1 } })
  })

  it('asks for the whole state when it is sent changes to something it does not have, and is not live before', async () => {
    const { first, model } = await following()
    first.opened[0]!.handlers.batch(full(3))
    first.opened[0]!.handlers.batch({ at: { run: 'run-2', seq: 4 }, changes: [{ type: 'a', data: 1 }] })
    expect(model.states.at(-1)).toBe('loading')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(first.opened[1]!.after).toBeUndefined()
    first.opened[1]!.handlers.batch(full(4, 'run-2'))
    expect(model.states.at(-1)).toBe('live')
    expect(model.batches).toHaveLength(2)
  })

  it('waits before it asks a busy computer again', async () => {
    const views = new LiveViews()
    const busy = fakeLink()
    busy.refuse(new NetError('rate_limited'))
    views.attach(busy.link)
    const { model } = views.follow(LISTS, () => new Told())
    await settle()
    busy.refuse()
    await vi.advanceTimersByTimeAsync(900)
    expect(busy.opened).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(200)
    expect(busy.opened).toHaveLength(1)
    busy.opened[0]!.handlers.batch(full(1))
    expect(model.states.at(-1)).toBe('live')
  })

  it('shares one view between screens, and never closes one that is let go of and followed again at once', async () => {
    const { views, first, model, release } = await following()
    const again = views.follow(LISTS, () => new Told())
    expect(again.model).toBe(model)
    release()
    release()
    again.release()
    const third = views.follow(LISTS, () => new Told())
    await settle()
    expect(third.model).toBe(model)
    expect(first.opened).toHaveLength(1)
    expect(first.opened[0]!.closed).toBe(false)
    expect(model.leaves).toBe(0)
  })

  it('stops reading what nobody follows, and goes on where it was for the last few', async () => {
    const views = new LiveViews()
    const { link, opened } = fakeLink()
    views.attach(link)
    const thread = (id: number): LiveSubject => ({ kind: 'thread', threadId: `t${id}` })
    const models: Told[] = []
    for (let id = 0; id < 6; id++) {
      const { model, release } = views.follow(thread(id), () => new Told())
      models.push(model)
      await settle()
      opened.at(-1)!.handlers.batch(full(7))
      release()
      await settle()
      expect(opened.at(-1)!.closed).toBe(true)
      expect(models[id]!.leaves).toBe(1)
    }
    expect(views.model(thread(5))).toBeUndefined()

    expect(views.follow(thread(5), () => new Told()).model).toBe(models[5])
    await settle()
    expect(opened.at(-1)!.after).toEqual({ run: 'run-1', seq: 7 })
    // Four are kept; the oldest starts over.
    expect(views.follow(thread(0), () => new Told()).model).not.toBe(models[0])
    await settle()
    expect(opened.at(-1)!.after).toBeUndefined()
  })

  it('asks a refused view for its whole state when it is followed again', async () => {
    const { views, first, model } = await following()
    first.opened[0]!.handlers.batch(full(3))
    first.opened[0]!.handlers.ended(new NetError('forbidden'))
    expect(model.states.at(-1)).toBe('refused')
    await vi.advanceTimersByTimeAsync(120_000)
    expect(first.opened).toHaveLength(1)
    views.follow(LISTS, () => new Told())
    await settle()
    expect(first.opened[1]!.after).toBeUndefined()
  })

  it('asks a refused view again once what this phone may do changed, and leaves one that is shown alone', async () => {
    const { views, first, model } = await following()
    const other = views.follow({ kind: 'thread', threadId: 't1' }, () => new Told())
    await settle()
    first.opened[0]!.handlers.batch(full(3))
    first.opened[1]!.handlers.ended(new NetError('forbidden'))
    expect(other.model.states.at(-1)).toBe('refused')
    views.accessChanged()
    await settle()
    expect(first.opened.map((view) => view.subject.kind)).toEqual(['lists', 'thread', 'thread'])
    first.opened[2]!.handlers.batch(full(1))
    expect(other.model.states.at(-1)).toBe('live')
    expect(model.states).toEqual(['live'])
  })

  it('tells who hears a view of its notices, and each time notices may have been missed', async () => {
    const { views, first } = await following()
    const heard: string[] = []
    const stop = views.hear(LISTS, (change) => heard.push(change.type))
    first.opened[0]!.handlers.batch(full(1))
    expect(heard).toEqual([VIEW_LIVE])
    first.opened[0]!.handlers.notice({ type: 'tasks', data: {} })
    first.opened[0]!.handlers.batch(changes(2))
    expect(heard).toEqual([VIEW_LIVE, 'tasks'])
    // A whole state in place of what a slow phone missed, or after a restart, while the view stays open.
    first.opened[0]!.handlers.batch(full(9, 'run-2'))
    expect(heard).toEqual([VIEW_LIVE, 'tasks', VIEW_LIVE])
    first.opened[0]!.handlers.ended(new NetError('internal'))
    await vi.advanceTimersByTimeAsync(1_000)
    first.opened[1]!.handlers.batch({ at: { run: 'run-2', seq: 9 }, changes: [] })
    expect(heard).toEqual([VIEW_LIVE, 'tasks', VIEW_LIVE, VIEW_LIVE])
    stop()
    first.opened[1]!.handlers.notice({ type: 'tasks', data: {} })
    expect(heard).toHaveLength(4)
  })
})

describe('a bot’s chat', () => {
  const at = '2026-12-20T10:00:00.000Z'
  const said = (seq: number, text = `m${seq}`) => ({ seq, id: `m${seq}`, at, author: 'bot', kind: 'text', text, chips: [] })
  const row = (extra: object = {}) => ({ id: 'b1', name: 'Scout', state: 'idle', stateText: 'Idle', unread: 0, createdAt: at, last: { text: 'm', at, author: 'bot' }, ...extra })
  const working = { state: 'working', chat: { activationId: 'a1' } }
  const page = (messages: object[], live?: object) => ({ bot: row(live ? working : {}), page: { messages, ...(live ? { live } : {}) }, replies: {} })
  const BOT: LiveSubject = { kind: 'bot', botId: 'b1' }

  function chat(saved = botChatCache(memoryThreadCacheBackend()).scope('acct', 'studio')) {
    const views = new LiveViews()
    const net = fakeLink()
    views.attach(net.link)
    const { model, release } = views.follow(BOT, () => new FollowedBot('b1', saved))
    let shown!: BotChatShown
    model.add((next) => (shown = next))
    return { views, ...net, model, release, saved, view: async () => { await settle(); return net.opened.at(-1)!.handlers }, texts: () => shown.messages?.map((message) => message.text), shown: () => shown }
  }

  it('shows the chat and what the bot does now, then each change', async () => {
    const { view, shown, texts } = chat()
    expect(shown()).toEqual({ hasMore: false, state: 'loading' })
    const open = await view()
    open.batch(full(1, 'run-1', page([said(1), said(2)], { activationId: 'a1', status: 'Reading mail' })))
    expect(texts()).toEqual(['m1', 'm2'])
    expect(shown()).toMatchObject({ state: 'live', bot: { state: 'working', status: 'Reading mail' } })
    open.batch(changes(3, { type: 'bots.activity', data: { botId: 'b1', activationId: 'a1', chip: { kind: 'tool', label: 'Search' }, status: 'Searching' } }, { type: 'bots.message', data: { botId: 'b1', message: said(3) } }))
    expect(texts()).toEqual(['m1', 'm2', 'm3'])
    expect(shown().bot).toMatchObject({ status: 'Searching' })
    // The turn is over: what it was doing goes with it. An edited message replaces the older text.
    open.batch(changes(5, { type: 'bots.changed', data: { bot: row() } }, { type: 'bots.message', data: { message: said(3, 'edited') } }))
    expect(shown().bot).not.toHaveProperty('status')
    expect(texts()).toEqual(['m1', 'm2', 'edited'])
  })

  it('keeps older pages in front of a newer whole state, and starts again past a gap', async () => {
    const { model, view, texts, shown } = chat()
    const open = await view()
    open.batch(full(1, 'run-1', page([said(5), said(6)])))
    const older = vi.fn(async () => ({ messages: [said(3), said(4)] as never[] }))
    const both = [model.loadOlder(older), model.loadOlder(older)]
    expect(await Promise.all(both)).toEqual([true, true])
    expect(older.mock.calls).toEqual([[5]])
    open.batch(full(1, 'run-2', page([said(6), said(7)])))
    expect(texts()).toEqual(['m3', 'm4', 'm5', 'm6', 'm7'])

    let answer!: (page: { messages: never[] }) => void
    const late = model.loadOlder(() => new Promise((resolve) => (answer = resolve)))
    open.batch(full(1, 'run-3', page([said(40), said(41)])))
    expect(texts()).toEqual(['m40', 'm41'])
    // A page asked for before the gap does not land behind it.
    answer({ messages: [said(1), said(2)] as never[] })
    expect(await late).toBe(false)
    expect(texts()).toEqual(['m40', 'm41'])
    expect(shown().hasMore).toBe(true)
  })

  it('keeps a change that came while an older page was read', async () => {
    const { model, view, texts } = chat()
    const open = await view()
    open.batch(full(1, 'run-1', page([said(5), said(6)])))
    let answer!: (page: { messages: never[] }) => void
    const older = model.loadOlder(() => new Promise((resolve) => (answer = resolve)))
    open.batch(changes(2, { type: 'bots.message', data: { botId: 'b1', message: said(4, 'm4 👍') } }))
    answer({ messages: [said(3), said(4)] as never[] })
    expect(await older).toBe(true)
    expect(texts()).toEqual(['m3', 'm4 👍', 'm5', 'm6'])
  })

  it('says why the messages shown stay old when the computer cannot give newer ones, until it does', async () => {
    const { shown, view } = chat()
    const open = await view()
    open.batch(full(1, 'run-1', page([said(1)])))
    open.ended(new NetError('internal'))
    await settle()
    expect(shown()).toMatchObject({ messages: [{ text: 'm1' }], problem: 'The computer could not read this chat.' })
    expect(shown().state).not.toBe('live')
    await vi.advanceTimersByTimeAsync(60_000)
    ;(await view()).batch(changes(1))
    expect(shown()).toMatchObject({ state: 'live' })
    expect(shown()).not.toHaveProperty('problem')
  })

  it('shows the saved chat first, saves what the computer gives, and never goes on from the saved one', async () => {
    const saved = botChatCache(memoryThreadCacheBackend()).scope('acct', 'studio')
    saved.write('b1', { messages: [said(1, 'old')] as never[], hasMore: false, savedAt: 1 })
    const { view, texts, shown, opened } = chat(saved)
    expect(texts()).toEqual(['old'])
    expect(shown()).toMatchObject({ state: 'loading' })
    expect(shown()).not.toHaveProperty('bot')
    const open = await view()
    expect(opened[0]!.after).toBeUndefined()
    // A read-ahead asked before the chat was given says nothing newer than it.
    const readAhead = saved.begin()
    open.batch(full(1, 'run-1', { ...page([said(1), said(2)]), bot: row({ last: { text: 'm2', at, author: 'bot' } }) }))
    await vi.advanceTimersByTimeAsync(1_000)
    saved.write('b1', { messages: [said(1, 'ahead')] as never[], hasMore: false, savedAt: 2 }, undefined, readAhead)
    await saved.refused(readAhead)
    expect(saved.peek('b1')).toMatchObject({ messages: [{ text: 'm1' }, { text: 'm2' }], lastAt: at })
    // Cleared on the computer: here too.
    open.batch(full(1, 'run-2', page([])))
    expect(texts()).toEqual([])
    expect(saved.peek('b1')).toBeUndefined()
  })

  it('leaves nothing of a bot that is no longer this phone’s, and says so only when it has nothing to show', async () => {
    const { view, shown, saved, close } = chat()
    saved.write('b2', { messages: [said(1)] as never[], hasMore: false, savedAt: 1 })
    const open = await view()
    open.batch(full(1, 'run-1', page([said(1)])))
    await vi.advanceTimersByTimeAsync(1_000)
    close()
    await settle()
    expect(shown()).toMatchObject({ state: 'catching_up', messages: [{ text: 'm1' }] })
    expect(shown()).not.toHaveProperty('failed')

    // A page refused for it says nothing by itself: the view ends as the computer stops giving it, and takes the chat away.
    const { view: next, shown: gone, model } = chat(saved)
    const over = await next()
    over.batch(full(1, 'run-1', page([said(1)])))
    expect(await model.loadOlder(async () => { throw new BotGoneError() })).toBe(false)
    expect(gone()).toMatchObject({ state: 'live', messages: [{ text: 'm1' }] })
    over.ended(new NetError('stream_unknown'))
    await settle()
    expect(gone()).toEqual({ hasMore: false, state: 'refused', failed: true })
    expect(saved.peek('b1')).toBeUndefined()
    expect(saved.peek('b2')).toBeDefined()

    const { view: last } = chat(saved)
    ;(await last()).ended(new NetError('forbidden'))
    await settle()
    expect(saved.peek('b2')).toBeUndefined()
  })
})
