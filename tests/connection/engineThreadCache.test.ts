import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EngineComputerStatus, EngineComputersChangedEvent, MousseNetPluginInterface } from '../../src/net/engine/contract'
import type { SessionLink } from '../../src/net/session'
import { ENGINE_CACHE_ACCOUNT, EngineMousseConnection } from '../../src/connection/engineConnection'
import { botChatCache, type CachedBotChat } from '../../src/connection/botChatCache'
import { memoryThreadCacheBackend, ThreadCache, type CachedThread } from '../../src/connection/threadCache'
import { beginThreadOpen, markThreadOpen, resetThreadOpenTraces, threadOpenReport, threadOpenTraces } from '../../src/perf/threadOpen'
import { fakeEngine, peer } from './fakeEngine'
import { message } from './helpers'
import { FULL, READ } from '../access'
import type { Access } from '../../src/net/accessByPerson'

function plugin(computers: EngineComputerStatus[]) {
  const changed = new Set<(e: EngineComputersChangedEvent) => void>()
  const value = {
    start: vi.fn(async () => ({ bytePath: { url: 'ws://127.0.0.1:1/bytes', token: 't', port: 1 } })),
    stop: vi.fn(async () => undefined),
    listComputers: vi.fn(async () => ({ revision: 1, computers })),
    forgetComputer: vi.fn(async () => undefined),
    addListener: vi.fn(async (name: string, listener: (e: never) => void) => {
      if (name === 'computersChanged') changed.add(listener as never)
      return { remove: async () => undefined }
    }),
  }
  return { plugin: value as unknown as MousseNetPluginInterface, emit: (e: EngineComputersChangedEvent) => { for (const l of changed) l(e) } }
}

const link = () => ({
  ...FULL,
  path: 'direct', state: 'open', onStateChange: () => () => undefined, onClose: () => () => undefined, close: () => undefined,
  rpc: async () => ({}), view: () => ({ close: () => undefined }),
}) as unknown as SessionLink

const saved = (texts: string[]): CachedThread => ({
  state: { messages: texts.map((text, i) => message(`m${i}`, i % 2 ? 'assistant' : 'user', text, 1_000 + i)) },
  savedAt: 1,
})

const studio: EngineComputerStatus = { identity: 'studio', name: 'Studio', kind: 'connected' }
const attic: EngineComputerStatus = { identity: 'attic', name: 'Attic', kind: 'connected' }

beforeEach(() => void fakeEngine([peer('studio'), peer('attic')]))
afterEach(() => void vi.unstubAllGlobals())

describe('engine connection saved threads', () => {
  it('keeps bot messages across sessions only for the paired computer and drops late saves after removal', async () => {
    const chats = botChatCache(memoryThreadCacheBackend())
    const page: CachedBotChat = {
      messages: [{ id: 'm1', seq: 1, at: new Date(0).toISOString(), author: 'bot', kind: 'text', text: 'Already loaded', chips: [] }],
      hasMore: false, savedAt: 1,
    }
    chats.scope(ENGINE_CACHE_ACCOUNT, 'gone').write('bot', page)
    const { plugin: p, emit } = plugin([studio, attic])
    let onAccess!: (access: Access | undefined) => void
    const openSessionLink = async (): Promise<SessionLink> => {
      const closed = new Set<() => void>()
      return {
        ...link(),
        onClose(fn) { closed.add(fn as () => void); return () => { closed.delete(fn as () => void) } },
        onAccessChange(fn) { onAccess = fn; return () => undefined },
        close: () => { for (const fn of [...closed]) fn() },
      }
    }
    const conn = new EngineMousseConnection({ plugin: p, openSessionLink, botChatCache: chats })
    await conn.start()
    const first = await conn.openComputer('studio')
    const held = first.bots!.saved
    expect(held).toBeDefined()
    held!.write('bot', page)
    first.close()
    const next = await conn.openComputer('studio')
    expect(next).not.toBe(first)
    expect(next.bots!.saved!.peek('bot')).toEqual(page)
    const other = (await conn.openComputer('attic')).bots!.saved!
    expect(await other.read('bot')).toBeUndefined()
    const request = other.begin()
    other.write('bot', page)
    onAccess(READ.access)
    other.write('bot', page, undefined, request)
    expect(await other.read('bot')).toBeUndefined()
    expect(await chats.scope(ENGINE_CACHE_ACCOUNT, 'gone').read('bot')).toBeUndefined()
    emit({ revision: 2, computers: [attic, { ...studio, kind: 'removed' }] })
    held!.write('bot', page)
    await chats.settle()
    expect(held!.peek('bot')).toBeUndefined()
    expect(await chats.scope(ENGINE_CACHE_ACCOUNT, 'studio').read('bot')).toBeUndefined()
  })

  it('gives sessions a saved-thread scope and draws a saved copy before any session opens', async () => {
    const cache = new ThreadCache(memoryThreadCacheBackend())
    cache.scope(ENGINE_CACHE_ACCOUNT, 'studio').write('t1', saved(['Hi', 'Hello']))
    const { plugin: p } = plugin([studio])
    const conn = new EngineMousseConnection({ plugin: p, openSessionLink: async () => link(), threadCache: cache })
    await conn.start()
    // Held in memory: the items come back at once, not as a promise, so the first frame has them.
    const items = conn.savedThread('studio', 't1')
    expect(Array.isArray(items)).toBe(true)
    expect((items as { text: string }[]).map((item) => item.text)).toEqual(['Hi', 'Hello'])
    expect(conn.savedThread('studio', 'nothing')).toBeInstanceOf(Promise)
    expect(await conn.savedThread('studio', 'nothing')).toBeUndefined()
    // An unpaired computer shows nothing saved.
    expect(conn.savedThread('elsewhere', 't1')).toBeUndefined()
  })

  it('reads a saved copy from storage after a restart', async () => {
    const backend = memoryThreadCacheBackend()
    const before = new ThreadCache(backend)
    before.scope(ENGINE_CACHE_ACCOUNT, 'studio').write('t1', saved(['From disk']))
    await before.settle()
    const { plugin: p } = plugin([studio])
    const conn = new EngineMousseConnection({ plugin: p, openSessionLink: async () => link(), threadCache: new ThreadCache(backend) })
    await conn.start()
    const items = await conn.savedThread('studio', 't1')
    expect(items?.map((item) => item.text)).toEqual(['From disk'])
  })

  it('forgets a computer\'s saved threads when it is forgotten, removed, or no longer listed', async () => {
    const backend = memoryThreadCacheBackend()
    const cache = new ThreadCache(backend)
    for (const node of ['studio', 'attic', 'gone']) cache.scope(ENGINE_CACHE_ACCOUNT, node).write('t1', saved([node]))
    await cache.settle()
    const { plugin: p, emit } = plugin([studio, attic])
    const conn = new EngineMousseConnection({ plugin: p, openSessionLink: async () => link(), threadCache: cache })
    await conn.start()
    await cache.settle()
    // Not in the engine's list: dropped at start.
    expect(await cache.scope(ENGINE_CACHE_ACCOUNT, 'gone').read('t1')).toBeUndefined()

    emit({ revision: 2, computers: [studio, { ...attic, kind: 'removed' }] })
    await cache.settle()
    expect(await cache.scope(ENGINE_CACHE_ACCOUNT, 'attic').read('t1')).toBeUndefined()
    expect(await cache.scope(ENGINE_CACHE_ACCOUNT, 'studio').read('t1')).toBeDefined()

    await conn.forgetComputer('studio')
    await cache.settle()
    expect(await cache.scope(ENGINE_CACHE_ACCOUNT, 'studio').read('t1')).toBeUndefined()
    expect(await cache.usage()).toEqual({ threads: 0, bytes: 0 })
  })

  it('keeps nothing when the cache is turned off', async () => {
    const { plugin: p } = plugin([studio])
    const conn = new EngineMousseConnection({ plugin: p, openSessionLink: async () => link(), threadCache: null })
    await conn.start()
    expect(conn.savedThread('studio', 't1')).toBeUndefined()
  })
})

describe('thread open timings', () => {
  it('records each step once per open, from the tap, for the speed log', () => {
    resetThreadOpenTraces()
    markThreadOpen('t1', 'route')
    expect(threadOpenTraces()).toEqual([])
    beginThreadOpen('t1')
    markThreadOpen('t1', 'route')
    markThreadOpen('t1', 'saved', 'saved')
    markThreadOpen('t1', 'saved', 'computer')
    markThreadOpen('t1', 'answered')
    const [trace] = threadOpenTraces()
    expect(Object.keys(trace!.steps)).toEqual(['route', 'saved', 'answered'])
    expect(trace!.source).toBe('saved')
    expect(threadOpenReport()[0]).toMatch(/^js thread\.open t1 saved route=\d+ms/)
  })
})
