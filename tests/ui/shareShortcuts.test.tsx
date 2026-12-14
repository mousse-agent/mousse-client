import { afterEach, describe, expect, it } from 'vitest'
import type { ComputerLists } from '../../src/connection/types'
import type { ListBot } from '../../src/connection/bots'
import {
  noteSentTo,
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
