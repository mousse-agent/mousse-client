import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ComputerLists } from '../../src/connection/types'
import type { ListBot } from '../../src/connection/bots'
import {
  clearShareShortcuts,
  forgetShareComputer,
  noteSentTo,
  saveRecentDestinations,
  ShortcutPublisher,
  parseRecent,
  pruneRecent,
  recentDestinations,
  resetRecentDestinations,
  resolveShortcut,
  shortcutPlan,
  withSent,
  SHORTCUTS_MAX,
  type RecentDestination
} from '../../src/ui/share/shareShortcuts'
import type { ShareSource } from '../../src/ui/share/shareTargets'

const thread = (id: string, title: string, extra: Record<string, unknown> = {}) => ({ id, projectId: 'p', title, updatedAt: 1, started: true, ...extra })
const bot = (id: string, name: string) => ({ id, name, look: { colour: 'teal', accessory: 'beret' }, createdAt: '2026-12-01T00:00:00Z' }) as unknown as ListBot
const lists = (threads: ReturnType<typeof thread>[], bots: ListBot[] = [], chats: Array<{ threadId?: string }> = []): ComputerLists =>
  ({ projects: [], threads, chats, bots, status: {}, receivedAt: 1 }) as unknown as ComputerLists

const studio: ShareSource = {
  nodeId: 'node-studio',
  name: 'Studio Mac',
  complete: { threads: true, bots: true },
  lists: lists([thread('t-redesign', 'Phone app redesign'), thread('t-old', 'Old work', { settled: true }), thread('t-bot', 'Chat backing')], [bot('bot-chat', 'Chat')], [{ threadId: 't-bot' }])
}
const laptop: ShareSource = { nodeId: 'node-laptop', name: 'Laptop' }

let counter = 0
const ids = () => `s${(++counter).toString(16).padStart(16, '0')}`
const entry = (id: string, destination: RecentDestination['destination'], name = '', at = 1): RecentDestination => ({ id, destination, name, at })

afterEach(() => {
  localStorage.clear()
  resetRecentDestinations()
})

describe('the recent destinations', () => {
  it('puts the latest send first and keeps a destination’s id when it is sent to again', () => {
    let list = withSent([], { kind: 'thread', nodeId: 'node-studio', threadId: 't-redesign' }, '', 1, ids)
    list = withSent(list, { kind: 'bot', nodeId: 'node-studio', botId: 'bot-chat' }, 'Chat', 2, ids)
    const first = list[1]!.id
    list = withSent(list, { kind: 'thread', nodeId: 'node-studio', threadId: 't-redesign' }, '', 3, ids)
    expect(list.map((item) => item.destination.kind)).toEqual(['thread', 'bot'])
    expect(list[0]!.id).toBe(first)
    expect(list[0]!.at).toBe(3)
    expect(list[1]!.name).toBe('Chat')
  })

  it('keeps at most eight', () => {
    let list: RecentDestination[] = []
    for (let i = 0; i < 12; i++) list = withSent(list, { kind: 'thread', nodeId: 'n', threadId: `t${i}` }, '', i, ids)
    expect(list).toHaveLength(8)
    expect(list[0]!.destination).toEqual({ kind: 'thread', nodeId: 'n', threadId: 't11' })
  })

  it('keeps only ids and names, with opaque ids, saved on this phone', () => {
    noteSentTo({ kind: 'bot', nodeId: 'node-studio', botId: 'bot-chat' }, 'Chat')
    const saved = JSON.parse(localStorage.getItem('mousse.shareShortcuts.v1') ?? '[]') as RecentDestination[]
    expect(saved).toHaveLength(1)
    expect(Object.keys(saved[0]!).sort()).toEqual(['at', 'destination', 'id', 'name'])
    expect(saved[0]!.id).toMatch(/^s[0-9a-f]{16}$/)
    expect(saved[0]!.id).not.toContain('bot-chat')
    resetRecentDestinations()
    expect(recentDestinations()).toEqual(saved)
  })

  it('drops malformed entries when read back', () => {
    expect(parseRecent('nope')).toEqual([])
    expect(parseRecent([
      { id: 'thread-1', destination: { kind: 'thread', nodeId: 'n', threadId: 't' } },
      { id: 's0000000000000001', destination: { kind: 'file', nodeId: 'n' } },
      { id: 's0000000000000002', destination: { kind: 'bot', nodeId: 'n', botId: 'b' }, name: 'Chat', at: 5 }
    ])).toEqual([entry('s0000000000000002', { kind: 'bot', nodeId: 'n', botId: 'b' }, 'Chat', 5)])
  })
})

describe('resolving a shortcut id', () => {
  const list = [
    entry('s0000000000000001', { kind: 'thread', nodeId: 'node-studio', threadId: 't-redesign' }),
    entry('s0000000000000002', { kind: 'bot', nodeId: 'node-studio', botId: 'bot-chat' }),
    entry('s0000000000000003', { kind: 'thread', nodeId: 'node-studio', threadId: 't-old' }),
    entry('s0000000000000004', { kind: 'thread', nodeId: 'node-laptop', threadId: 't-x' }),
    entry('s0000000000000005', { kind: 'thread', nodeId: 'node-gone', threadId: 't-y' }),
    entry('s0000000000000006', { kind: 'bot', nodeId: 'node-studio', botId: 'bot-removed' })
  ]
  const sources = [studio, laptop]

  it('finds a thread or bot chat it knows', () => {
    const thread = resolveShortcut('s0000000000000001', list, sources)
    expect(thread.state === 'found' && thread.row.route).toEqual({ name: 'thread', nodeId: 'node-studio', threadId: 't-redesign' })
    const chat = resolveShortcut('s0000000000000002', list, sources)
    expect(chat.state === 'found' && chat.row.route).toEqual({ name: 'bot', nodeId: 'node-studio', botId: 'bot-chat' })
  })

  it('does not know an id it never made, or one of another shape', () => {
    expect(resolveShortcut('s00000000000000ff', list, sources)).toEqual({ state: 'unknown' })
    expect(resolveShortcut('node-studio:t-redesign', list, sources)).toEqual({ state: 'unknown' })
    expect(resolveShortcut(undefined, list, sources)).toEqual({ state: 'unknown' })
  })

  it('finds archived, removed and forgotten destinations gone, and waits for lists not read yet', () => {
    expect(resolveShortcut('s0000000000000003', list, sources)).toEqual({ state: 'gone' })
    expect(resolveShortcut('s0000000000000006', list, sources)).toEqual({ state: 'gone' })
    expect(resolveShortcut('s0000000000000005', list, sources)).toEqual({ state: 'gone' })
    expect(resolveShortcut('s0000000000000004', list, sources)).toEqual({ state: 'waiting' })
  })
})

describe('keeping the shortcuts in step', () => {
  it('drops gone destinations and forgotten computers, names the rest, and keeps those still loading', () => {
    const list = [
      entry('s0000000000000001', { kind: 'thread', nodeId: 'node-studio', threadId: 't-redesign' }),
      entry('s0000000000000003', { kind: 'thread', nodeId: 'node-studio', threadId: 't-old' }, 'Old work'),
      entry('s0000000000000004', { kind: 'thread', nodeId: 'node-laptop', threadId: 't-x' }, 'Laptop work')
    ]
    const kept = pruneRecent(list, [studio, laptop])
    expect(kept.map((item) => [item.id, item.name])).toEqual([['s0000000000000001', 'Phone app redesign'], ['s0000000000000004', 'Laptop work']])
    expect(pruneRecent(kept, [studio, laptop])).toBe(kept)
    // The laptop is forgotten: its shortcuts go too.
    expect(pruneRecent(kept, [studio]).map((item) => item.id)).toEqual(['s0000000000000001'])
  })

  it('publishes the newest named few, with the bot’s look for its face', () => {
    const list = [
      entry('s0000000000000001', { kind: 'thread', nodeId: 'node-studio', threadId: 't-redesign' }, '', 5),
      entry('s0000000000000002', { kind: 'bot', nodeId: 'node-studio', botId: 'bot-chat' }, 'Chat', 9),
      entry('s0000000000000004', { kind: 'thread', nodeId: 'node-laptop', threadId: 't-x' }, '', 7),
      entry('s0000000000000003', { kind: 'thread', nodeId: 'node-studio', threadId: 't-old' }, 'Old work', 8)
    ]
    expect(shortcutPlan(list, [studio, laptop])).toEqual([
      { id: 's0000000000000002', label: 'Chat', kind: 'bot', look: { colour: 'teal', accessory: 'beret' } },
      { id: 's0000000000000001', label: 'Phone app redesign', kind: 'thread' }
    ])
    const many = Array.from({ length: 8 }, (_, i) => entry(`s${(i + 1).toString(16).padStart(16, '0')}`, { kind: 'thread', nodeId: 'node-laptop', threadId: `t${i}` }, `T${i}`, i))
    expect(shortcutPlan(many, [laptop]).map((item) => item.label)).toEqual(['T7', 'T6', 'T5', 'T4'].slice(0, SHORTCUTS_MAX))
  })
})

describe('lists that may be cut short', () => {
  const recent = [
    entry('s0000000000000001', { kind: 'thread', nodeId: 'node-studio', threadId: 't-unpinned' }, 'Unpinned work'),
    entry('s0000000000000002', { kind: 'bot', nodeId: 'node-studio', botId: 'bot-chat' }, 'Chat')
  ]

  it('keeps a destination saved lists leave out: they hold only a few hundred threads', () => {
    const saved: ShareSource = { nodeId: 'node-studio', name: 'Studio Mac', lists: lists([thread('t-pinned', 'Pinned')], [bot('bot-chat', 'Chat')]) }
    expect(pruneRecent(recent, [saved])).toBe(recent)
    expect(resolveShortcut('s0000000000000001', recent, [saved])).toEqual({ state: 'waiting' })
    expect(shortcutPlan(recent, [saved]).map((item) => item.label)).toEqual(['Unpinned work', 'Chat'])
  })

  it('keeps bot chats while polled lists carry no bots, and drops a thread they do not list', () => {
    const polled: ShareSource = { nodeId: 'node-studio', name: 'Studio Mac', lists: lists([thread('t-pinned', 'Pinned')], []), complete: { threads: true, bots: false } }
    expect(pruneRecent(recent, [polled]).map((item) => item.id)).toEqual(['s0000000000000002'])
  })

  it('drops a thread archived even in saved lists, and anything whole live lists leave out', () => {
    const archived: ShareSource = { nodeId: 'node-studio', name: 'Studio Mac', lists: lists([thread('t-unpinned', 'Unpinned work', { settled: true })], [bot('bot-chat', 'Chat')]) }
    expect(pruneRecent(recent, [archived]).map((item) => item.id)).toEqual(['s0000000000000002'])
    const live: ShareSource = { nodeId: 'node-studio', name: 'Studio Mac', lists: lists([], []), complete: { threads: true, bots: true } }
    expect(pruneRecent(recent, [live])).toEqual([])
  })
})

describe('a partial computer list', () => {
  it('drops nothing of a computer it leaves out, and keeps its shortcuts', () => {
    const list = [
      entry('s0000000000000001', { kind: 'thread', nodeId: 'node-legacy', threadId: 't1' }, 'Laptop work'),
      entry('s0000000000000002', { kind: 'thread', nodeId: 'node-studio', threadId: 't-redesign' }, 'Phone app redesign')
    ]
    expect(pruneRecent(list, [studio], false)).toBe(list)
    expect(resolveShortcut('s0000000000000001', list, [studio], false)).toEqual({ state: 'waiting' })
    expect(shortcutPlan(list, [studio], false).map((item) => item.label)).toEqual(['Laptop work', 'Phone app redesign'])
    // A whole list without it means it was forgotten.
    expect(pruneRecent(list, [studio], true).map((item) => item.id)).toEqual(['s0000000000000002'])
  })
})

describe('sign-out and forgetting computers', () => {
  it('clears every shortcut and the recent list', async () => {
    noteSentTo({ kind: 'bot', nodeId: 'node-studio', botId: 'bot-chat' }, 'Chat')
    const published: unknown[] = []
    await clearShareShortcuts(async (shortcuts) => { published.push(shortcuts); return true })
    expect(published).toEqual([[]])
    expect(recentDestinations()).toEqual([])
    expect(localStorage.getItem('mousse.shareShortcuts.v1')).toBe('[]')
  })

  it('drops a forgotten computer’s destinations, and everything with the last computer', async () => {
    noteSentTo({ kind: 'thread', nodeId: 'node-laptop', threadId: 't1' }, 'Laptop work')
    noteSentTo({ kind: 'thread', nodeId: 'node-studio', threadId: 't2' }, 'Studio work')
    const published: unknown[] = []
    const publish = async (shortcuts: unknown) => { published.push(shortcuts); return true }
    await forgetShareComputer('node-laptop', false, publish)
    expect(recentDestinations().map((item) => item.name)).toEqual(['Studio work'])
    expect(published).toEqual([])
    await forgetShareComputer('node-studio', true, publish)
    expect(recentDestinations()).toEqual([])
    expect(published).toEqual([[]])
  })
})

describe('publishing', () => {
  const plan = [{ id: 's0000000000000001', label: 'Chat', kind: 'bot' as const }]

  it('publishes a plan once while it stands', async () => {
    const publish = vi.fn(async () => true)
    const publisher = new ShortcutPublisher(publish, async () => 'icon')
    await publisher.update(plan)
    await publisher.update(plan)
    expect(publish).toHaveBeenCalledTimes(1)
    expect(publish).toHaveBeenCalledWith([{ id: 's0000000000000001', label: 'Chat', icon: 'icon' }])
  })

  it('tries a refused plan again on the next update', async () => {
    const publish = vi.fn(async () => publish.mock.calls.length > 1)
    const publisher = new ShortcutPublisher(publish, async () => undefined)
    await publisher.update(plan)
    await publisher.update(plan)
    await publisher.update(plan)
    expect(publish).toHaveBeenCalledTimes(2)
  })

  it('never puts back a plan cleared while its icons were drawn', async () => {
    let draw: (value: string) => void = () => undefined
    const publish = vi.fn(async () => true)
    let first = true
    const publisher = new ShortcutPublisher(publish, () => {
      if (!first) return Promise.resolve('icon')
      first = false
      return new Promise<string>((resolve) => { draw = resolve })
    })
    const pending = publisher.update(plan)
    saveRecentDestinations([])
    await clearShareShortcuts(async () => true)
    draw('icon')
    await pending
    expect(publish).not.toHaveBeenCalled()
    // The share sheet holds none now, so the same plan is published again.
    await publisher.update(plan)
    expect(publish).toHaveBeenCalledTimes(1)
  })
})
