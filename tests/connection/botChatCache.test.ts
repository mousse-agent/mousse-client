// Saved bot chats (botChatCache.ts) and reading recent bot chats ahead into them.
import { describe, expect, it } from 'vitest'
import {
  BOT_CHAT_CACHE_FORMAT,
  BOT_CHAT_CACHE_MESSAGES,
  botChatCache,
  savedChat,
  withLatestPage,
  type CachedBotChat,
} from '../../src/connection/botChatCache'
import type { BotChatMessage, ListBot } from '../../src/connection/bots'
import type { ComputerLists } from '../../src/connection/types'
import { PREFETCH_BOT_AGAIN_MS, RealComputerSession } from '../../src/connection/computerSession'
import { memoryThreadCacheBackend, ThreadCache } from '../../src/connection/threadCache'
import type { SessionLink } from '../../src/net/session'
import { until } from './helpers'

const msg = (seq: number, text = `m${seq}`): BotChatMessage => ({ seq, id: `m${seq}`, at: new Date(seq * 1000).toISOString(), author: 'bot', kind: 'text', text, chips: [] }) as unknown as BotChatMessage

const entry = (seqs: number[], extra: Partial<CachedBotChat> = {}): CachedBotChat => ({ messages: seqs.map((seq) => msg(seq)), hasMore: false, savedAt: 1, ...extra })

describe('saved bot chats', () => {
  it('reads a saved chat back after the app restarts, per account and computer', async () => {
    const backend = memoryThreadCacheBackend()
    const first = botChatCache(backend)
    first.scope('acct', 'studio').write('bot1', entry([1, 2], { lastAt: 'x' }))
    await first.settle()
    const restarted = botChatCache(backend)
    expect(restarted.scope('acct', 'studio').peek('bot1')).toBeUndefined()
    expect(await restarted.scope('acct', 'studio').read('bot1')).toEqual(entry([1, 2], { lastAt: 'x' }))
    expect(await restarted.scope('acct', 'other').read('bot1')).toBeUndefined()
    expect(await restarted.scope('other', 'studio').read('bot1')).toBeUndefined()
  })

  it('drops saved chats of another format or shape', async () => {
    const backend = memoryThreadCacheBackend()
    const cache = botChatCache(backend)
    cache.scope('acct', 'studio').write('bot1', entry([1]))
    await cache.settle()
    const [key] = [...backend.data.keys()]
    backend.data.set(key!, JSON.stringify({ format: BOT_CHAT_CACHE_FORMAT, messages: [{ id: 'x' }], hasMore: false, savedAt: 1 }))
    expect(await botChatCache(backend).scope('acct', 'studio').read('bot1')).toBeUndefined()
    // Thread entries are another kind: a bot chat cache never reads them.
    const threads = new ThreadCache(backend)
    expect(await threads.scope('acct', 'studio').read('bot1')).toBeUndefined()
  })

  it('keeps the newest chats within its bounds', async () => {
    const backend = memoryThreadCacheBackend()
    const cache = new ThreadCache<CachedBotChat>(backend, { kind: { format: BOT_CHAT_CACHE_FORMAT, parse: (value) => value as unknown as CachedBotChat }, maxThreads: 2 })
    const scope = cache.scope('acct', 'studio')
    for (const id of ['a', 'b', 'c']) {
      scope.write(id, entry([1]))
      await cache.settle()
    }
    expect((await cache.usage()).threads).toBe(2)
  })

  it('forgets every chat when the account signs out or the computer is removed', async () => {
    const cache = botChatCache(memoryThreadCacheBackend())
    cache.scope('acct', 'studio').write('bot1', entry([1]))
    cache.scope('acct', 'laptop').write('bot1', entry([1]))
    await cache.clearComputer('acct', 'studio')
    expect(await cache.scope('acct', 'studio').read('bot1')).toBeUndefined()
    expect(await cache.scope('acct', 'laptop').read('bot1')).toBeDefined()
    await cache.clearAccount('acct')
    expect((await cache.usage()).threads).toBe(0)
  })

  it('saves only the newest messages and notes that older ones exist', () => {
    const seqs = Array.from({ length: BOT_CHAT_CACHE_MESSAGES + 5 }, (_, index) => index + 1)
    const saved = savedChat({ messages: seqs.map((seq) => msg(seq)), hasMore: false }, 'at', 7)
    expect(saved.messages).toHaveLength(BOT_CHAT_CACHE_MESSAGES)
    expect(saved.messages[0]!.seq).toBe(6)
    expect(saved).toMatchObject({ hasMore: true, lastAt: 'at', savedAt: 7 })
    expect(savedChat({ messages: [msg(1)], hasMore: false }, undefined, 7)).toEqual({ messages: [msg(1)], hasMore: false, savedAt: 7 })
  })

  it('adds the newest page, or starts again past a gap', () => {
    expect(withLatestPage(undefined, [msg(4), msg(5)])).toEqual({ messages: [msg(4), msg(5)], hasMore: true })
    expect(withLatestPage({ messages: [msg(3), msg(4)], hasMore: false }, [msg(4, 'edited'), msg(5)])).toEqual({ messages: [msg(3), msg(4, 'edited'), msg(5)], hasMore: false })
    expect(withLatestPage({ messages: [msg(1), msg(2)], hasMore: false }, [msg(8), msg(9)])).toEqual({ messages: [msg(8), msg(9)], hasMore: true })
  })
})

describe('reading recent bot chats ahead', () => {
  const bot = (id: string, at?: string): ListBot => ({ id, name: id, unread: 0, ...(at ? { last: { text: 'hi', at, author: 'bot' } } : {}) }) as unknown as ListBot

  function botLink() {
    const asked: string[] = []
    const link = {
      path: 'relay',
      state: 'open',
      closeReason: undefined,
      onStateChange: () => () => undefined,
      onClose: () => () => undefined,
      close: () => undefined,
      async rpc(method: string, params: { botId?: string }) {
        if (method !== 'bots.chat.list') throw new Error(`unexpected ${method}`)
        asked.push(params.botId!)
        return { messages: [{ id: `${params.botId}-1`, seq: 1, at: '2026-01-01T00:00:00.000Z', author: 'bot', kind: 'text', text: `Hi from ${params.botId}` }] }
      },
    }
    return { link: link as unknown as SessionLink, asked }
  }

  const listsOf = (bots: ListBot[]) => ({ threads: [], bots, chats: [] }) as unknown as ComputerLists

  it('saves the newest bot chats that changed, at most once in a while each', async () => {
    const cache = botChatCache(memoryThreadCacheBackend())
    const scope = cache.scope('acct', 'studio')
    scope.write('same', { ...entry([1]), lastAt: '2026-01-03T00:00:00.000Z' })
    const { link, asked } = botLink()
    const session = new RealComputerSession({ nodeId: 'studio', leaf: link, botChatCache: scope })
    const prefetch = (lists: ComputerLists) => (session as unknown as { prefetch(lists: ComputerLists): void }).prefetch(lists)
    const bots = [bot('old', '2026-01-01T00:00:00.000Z'), bot('new', '2026-01-04T00:00:00.000Z'), bot('same', '2026-01-03T00:00:00.000Z'), bot('quiet')]
    prefetch(listsOf(bots))
    await until(() => !!scope.peek('new'), 200)
    // The two most recent: `same` has nothing newer than its saved copy; `old` and `quiet` are not among them.
    expect(asked).toEqual(['new'])
    expect(scope.peek('new')).toMatchObject({ lastAt: '2026-01-04T00:00:00.000Z', hasMore: true })
    expect(scope.peek('new')!.messages.map((message) => message.text)).toEqual(['Hi from new'])

    // A newer message soon after: within the cooldown it waits.
    await until(() => !(session as unknown as { prefetching: boolean }).prefetching, 200)
    prefetch(listsOf([bot('new', '2026-01-05T00:00:00.000Z'), bot('same', '2026-01-03T00:00:00.000Z')]))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(asked).toEqual(['new'])

    // After it, the changed chat is read again.
    const readAhead = (session as unknown as { readAhead: Map<string, number> }).readAhead
    readAhead.set('bot:new', Date.now() - PREFETCH_BOT_AGAIN_MS - 1)
    await until(() => !(session as unknown as { prefetching: boolean }).prefetching, 200)
    prefetch(listsOf([bot('new', '2026-01-05T00:00:00.000Z'), bot('same', '2026-01-03T00:00:00.000Z')]))
    await until(() => asked.length === 2, 200)
    await until(() => scope.peek('new')?.lastAt === '2026-01-05T00:00:00.000Z', 200)
    session.close()
  })
})
