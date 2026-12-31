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
import { BotGoneError, BotsNotSharedError, plainBotError, type ComputerBots } from '../../src/connection/bots'
import type { ComputerLists } from '../../src/connection/types'
import type { LiveState } from '../../src/net/liveReader'
import { BotReadAhead, PREFETCH_BOT_AGAIN_MS } from '../../src/connection/botReadAhead'
import { memoryThreadCacheBackend, ThreadCache } from '../../src/connection/threadCache'
import { utf8 } from '../../src/net/bytes'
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

  it('drops saved chats of another format or shape, and reads a well-formed one', async () => {
    const backend = memoryThreadCacheBackend()
    const seed = botChatCache(backend)
    for (const id of ['good', 'old-format', 'no-chips']) seed.scope('acct', 'studio').write(id, entry([1]))
    await seed.settle()
    const keyOf = (id: string) => [...backend.data.keys()].find((key) => JSON.parse(key)[2] === id)!
    const good = { format: BOT_CHAT_CACHE_FORMAT, messages: [msg(1)], hasMore: false, savedAt: 1 }
    backend.data.set(keyOf('old-format'), JSON.stringify({ ...good, format: BOT_CHAT_CACHE_FORMAT + 1 }))
    const { chips: _chips, ...noChips } = msg(1) as unknown as Record<string, unknown>
    backend.data.set(keyOf('no-chips'), JSON.stringify({ ...good, messages: [noChips] }))
    const scope = botChatCache(backend).scope('acct', 'studio')
    expect(await scope.read('good')).toEqual(entry([1]))
    expect(await scope.read('old-format')).toBeUndefined()
    expect(await scope.read('no-chips')).toBeUndefined()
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

  it('keeps only the quote location in the offline copy', () => {
    const place = { quote: 0, messageId: 'm1', part: 0, start: 4, end: 9 }
    const message = { ...msg(2), quotes: [{ ...place, before: 'Q7x ', after: ' private' }] }
    expect(savedChat({ messages: [message], hasMore: false }, undefined).messages[0]?.quotes).toEqual([place])
    expect(message.quotes[0]?.before).toBe('Q7x ')
  })

  it('adds the newest page, or starts again past a gap', () => {
    expect(withLatestPage(undefined, [msg(4), msg(5)])).toEqual({ messages: [msg(4), msg(5)], hasMore: true })
    expect(withLatestPage({ messages: [msg(3), msg(4)], hasMore: false }, [msg(4, 'edited'), msg(5)])).toEqual({ messages: [msg(3), msg(4, 'edited'), msg(5)], hasMore: false })
    expect(withLatestPage({ messages: [msg(1), msg(2)], hasMore: false }, [msg(8), msg(9)])).toEqual({ messages: [msg(8), msg(9)], hasMore: true })
  })
})

describe('saved bot chats stay in step with the computer', () => {
  it('measures sizes in UTF-8 bytes', async () => {
    const backend = memoryThreadCacheBackend()
    const cache = botChatCache(backend)
    cache.scope('acct', 'studio').write('bot1', entry([1], { messages: [msg(1, 'héllo 🙂 ünïcode')] }))
    await cache.settle()
    const [text] = [...backend.data.values()]
    expect((await cache.usage()).bytes).toBe(utf8(text!).length)
    expect(utf8(text!).length).toBeGreaterThan(text!.length)
  })

  it('a read that started before a removal or clear brings nothing back', async () => {
    const backend = memoryThreadCacheBackend()
    const seed = botChatCache(backend)
    seed.scope('acct', 'studio').write('bot1', entry([1]))
    seed.scope('acct', 'studio').write('bot2', entry([1]))
    await seed.settle()
    let cache = botChatCache(backend)
    let scope = cache.scope('acct', 'studio')
    let reading = scope.read('bot1')
    scope.remove('bot1')
    expect(await reading).toBeUndefined()
    expect(scope.peek('bot1')).toBeUndefined()

    cache = botChatCache(backend)
    scope = cache.scope('acct', 'studio')
    reading = scope.read('bot2')
    void scope.clear()
    expect(await reading).toBeUndefined()
    await cache.settle()
    expect((await cache.usage()).threads).toBe(0)
  })

  it('a write removed before it reaches storage is never stored', async () => {
    const backend = memoryThreadCacheBackend()
    const cache = botChatCache(backend)
    const scope = cache.scope('acct', 'studio')
    scope.write('bot1', entry([1]))
    scope.remove('bot1')
    await cache.settle()
    expect(backend.data.size).toBe(0)
  })

  it('a chat cleared on the computer clears the copy', () => {
    expect(withLatestPage({ messages: [msg(1), msg(2)], hasMore: true }, [])).toEqual({ messages: [], hasMore: false })
  })

  it('reads the computer refusals that end access', () => {
    const refusal = (code: string, reason?: string) => Object.assign(new Error(code), { code, ...(reason ? { reason } : {}) })
    expect(plainBotError('bots.chat.list', refusal('forbidden', 'bots_off'))).toBeInstanceOf(BotsNotSharedError)
    expect(plainBotError('bots.chat.list', refusal('stream_unknown'))).toBeInstanceOf(BotGoneError)
    expect(plainBotError('bots.memory.forget', refusal('stream_unknown'))).not.toBeInstanceOf(BotGoneError)
  })
})

describe('reading recent bot chats ahead', () => {
  const bot = (id: string, at?: string): ListBot => ({ id, name: id, unread: 0, ...(at ? { last: { text: 'hi', at, author: 'bot' } } : {}) }) as unknown as ListBot
  const listsOf = (bots: ListBot[]) => ({ threads: [], bots, chats: [] }) as unknown as ComputerLists

  function setup(answer: (botId: string) => Promise<{ messages: BotChatMessage[] }> = async (botId) => ({ messages: [msg(1, `Hi from ${botId}`)] })) {
    const cache = botChatCache(memoryThreadCacheBackend())
    const scope = cache.scope('acct', 'studio')
    const asked: string[] = []
    const bots = { chat: async (botId: string) => { asked.push(botId); return answer(botId) } } as unknown as ComputerBots
    let now = 1_000_000
    const ahead = new BotReadAhead(bots, scope, () => true, () => now)
    const idle = () => until(() => !(ahead as unknown as { running: boolean }).running, 200)
    return { cache, scope, asked, ahead, idle, later: (ms: number) => (now += ms) }
  }

  it('saves the newest bot chats that changed, at most once in a while each', async () => {
    const { scope, asked, ahead, idle, later } = setup()
    scope.write('same', { ...entry([1]), lastAt: '2026-01-03T00:00:00.000Z' })
    ahead.run(listsOf([bot('old', '2026-01-01T00:00:00.000Z'), bot('new', '2026-01-04T00:00:00.000Z'), bot('same', '2026-01-03T00:00:00.000Z'), bot('quiet')]))
    await idle()
    // The two most recent: `same` has nothing newer than its saved copy; `old` and `quiet` are not among them.
    expect(asked).toEqual(['new'])
    expect(scope.peek('new')).toMatchObject({ lastAt: '2026-01-04T00:00:00.000Z', hasMore: true })
    expect(scope.peek('new')!.messages.map((message) => message.text)).toEqual(['Hi from new'])

    const changed = listsOf([bot('new', '2026-01-05T00:00:00.000Z'), bot('same', '2026-01-03T00:00:00.000Z')])
    ahead.run(changed)
    await idle()
    expect(asked).toEqual(['new'])
    later(PREFETCH_BOT_AGAIN_MS + 1)
    ahead.run(changed)
    await idle()
    expect(asked).toEqual(['new', 'new'])
    expect(scope.peek('new')?.lastAt).toBe('2026-01-05T00:00:00.000Z')
  })

  it('forgets chats of bots the live lists no longer show, but not from lists that may be out of date', async () => {
    const { cache, scope, ahead } = setup()
    scope.write('kept', entry([1], { lastAt: 'a' }))
    scope.write('gone', entry([1], { lastAt: 'a' }))
    let state: LiveState = 'catching_up'
    const listener = ahead.listener(() => state, () => listsOf([bot('kept', 'a')]))
    listener.lists(listsOf([]))
    await cache.settle()
    expect(scope.peek('kept')).toBeDefined()
    expect(scope.peek('gone')).toBeDefined()
    state = 'live'
    listener.state('live')
    await cache.settle()
    expect(scope.peek('kept')).toBeDefined()
    expect(scope.peek('gone')).toBeUndefined()
  })

  it('forgets every chat when bots are no longer shared, and a bot the computer says is gone', async () => {
    const { cache, scope, ahead, idle } = setup(async (botId) => { throw botId === 'gone' ? new BotGoneError() : new BotsNotSharedError() })
    scope.write('other', entry([1]))
    scope.write('gone', entry([1]))
    ahead.run(listsOf([bot('gone', '2026-01-02T00:00:00.000Z'), bot('other', '2026-01-01T00:00:00.000Z')]))
    await idle()
    await cache.settle()
    expect(scope.peek('gone')).toBeUndefined()
    expect(scope.peek('other')).toBeUndefined()
  })

  it('removes the copy when the computer answers an empty chat', async () => {
    const { scope, ahead, idle } = setup(async () => ({ messages: [] }))
    scope.write('cleared', entry([1, 2], { lastAt: 'a' }))
    ahead.run(listsOf([bot('cleared', '2026-01-02T00:00:00.000Z')]))
    await idle()
    expect(scope.peek('cleared')).toBeUndefined()
  })
})

describe('late work never lands after a removal or clear', () => {
  const bot = (id: string, at: string): ListBot => ({ id, name: id, unread: 0, last: { text: 'hi', at, author: 'bot' } }) as unknown as ListBot
  const listsOf = (bots: ListBot[]) => ({ threads: [], bots, chats: [] }) as unknown as ComputerLists

  for (const how of ['removed', 'cleared', 'dropped from the lists'] as const) {
    it(`drops a read-ahead answer that arrives after the bot was ${how}`, async () => {
      const backend = memoryThreadCacheBackend()
      const cache = botChatCache(backend)
      const scope = cache.scope('acct', 'studio')
      let answer!: (value: { messages: BotChatMessage[] }) => void
      const bots = { chat: () => new Promise((resolve) => (answer = resolve)) } as unknown as ComputerBots
      const ahead = new BotReadAhead(bots, scope, () => true)
      ahead.run(listsOf([bot('b1', '2026-01-02T00:00:00.000Z')]))
      await until(() => !!answer, 200)
      if (how === 'removed') scope.remove('b1')
      else if (how === 'cleared') void scope.clear()
      else ahead.run(listsOf([]))
      answer({ messages: [msg(1, 'late')] })
      await until(() => !(ahead as unknown as { running: boolean }).running, 200)
      await cache.settle()
      expect(scope.peek('b1')).toBeUndefined()
      expect(backend.data.size).toBe(0)
    })
  }

  it('a removal made while a write waits for the index wins', async () => {
    const inner = memoryThreadCacheBackend()
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const stored: string[] = []
    const backend = { ...inner, rows: async () => { await gate; return inner.rows() }, put: async (row: { key: string }, text: string) => { stored.push(row.key); await inner.put(row as never, text) } }
    const cache = botChatCache(backend)
    const scope = cache.scope('acct', 'studio')
    scope.write('b1', entry([1]))
    await new Promise((resolve) => setTimeout(resolve, 0))
    scope.remove('b1')
    const other = cache.scope('acct', 'laptop')
    other.write('b2', entry([1]))
    await new Promise((resolve) => setTimeout(resolve, 0))
    void cache.clearComputer('acct', 'laptop')
    release()
    await cache.settle()
    expect(stored).toEqual([])
    expect(inner.data.size).toBe(0)
  })
})

describe('a late refusal from read-ahead never wipes a newer copy', () => {
  const bot = (id: string, at: string): ListBot => ({ id, name: id, unread: 0, last: { text: 'hi', at, author: 'bot' } }) as unknown as ListBot
  const listsOf = (bots: ListBot[]) => ({ threads: [], bots, chats: [] }) as unknown as ComputerLists

  for (const refusal of ['bots_off', 'gone'] as const) {
    it(`keeps a copy saved after the request started when the answer is ${refusal}`, async () => {
      const cache = botChatCache(memoryThreadCacheBackend())
      const scope = cache.scope('acct', 'studio')
      let refuse!: (error: Error) => void
      const bots = { chat: () => new Promise((_resolve, reject) => (refuse = reject)) } as unknown as ComputerBots
      const ahead = new BotReadAhead(bots, scope, () => true)
      ahead.run(listsOf([bot('b1', '2026-01-02T00:00:00.000Z')]))
      await until(() => !!refuse, 200)
      // Access came back: a request that started later saved a fresh copy meanwhile.
      scope.write('b1', entry([1, 2], { lastAt: 'fresh' }), undefined, scope.begin())
      refuse(refusal === 'bots_off' ? new BotsNotSharedError() : new BotGoneError())
      await until(() => !(ahead as unknown as { running: boolean }).running, 200)
      await cache.settle()
      expect(scope.peek('b1')?.lastAt).toBe('fresh')
    })
  }

  it('still forgets everything when nothing changed meanwhile', async () => {
    const cache = botChatCache(memoryThreadCacheBackend())
    const scope = cache.scope('acct', 'studio')
    scope.write('other', entry([1]))
    let refuse!: (error: Error) => void
    const bots = { chat: () => new Promise((_resolve, reject) => (refuse = reject)) } as unknown as ComputerBots
    const ahead = new BotReadAhead(bots, scope, () => true)
    ahead.run(listsOf([bot('b1', '2026-01-02T00:00:00.000Z'), bot('other', '2026-01-01T00:00:00.000Z')]))
    await until(() => !!refuse, 200)
    refuse(new BotsNotSharedError())
    await until(() => !(ahead as unknown as { running: boolean }).running, 200)
    await cache.settle()
    expect(scope.peek('other')).toBeUndefined()
  })
})

describe('purges count only real changes to what they purge', () => {
  const bot = (id: string, at: string): ListBot => ({ id, name: id, unread: 0, last: { text: 'hi', at, author: 'bot' } }) as unknown as ListBot
  const listsOf = (bots: ListBot[]) => ({ threads: [], bots, chats: [] }) as unknown as ComputerLists

  it('a no-op retain on another computer does not stop a bots_off purge', async () => {
    const cache = botChatCache(memoryThreadCacheBackend())
    const scope = cache.scope('acct', 'studio')
    const laptop = cache.scope('acct', 'laptop')
    scope.write('other', entry([1]))
    await cache.settle()
    let refuse!: (error: Error) => void
    const bots = { chat: () => new Promise((_resolve, reject) => (refuse = reject)) } as unknown as ComputerBots
    const ahead = new BotReadAhead(bots, scope, () => true)
    ahead.run(listsOf([bot('b1', '2026-01-02T00:00:00.000Z'), bot('other', '2026-01-01T00:00:00.000Z')]))
    await until(() => !!refuse, 200)
    await laptop.retain(() => true)
    await laptop.clear()
    refuse(new BotsNotSharedError())
    await until(() => !(ahead as unknown as { running: boolean }).running, 200)
    await cache.settle()
    expect(scope.peek('other')).toBeUndefined()
  })
})

describe('access-loss purges win unless a later request saved a copy', () => {
  const bot = (id: string, at: string): ListBot => ({ id, name: id, unread: 0, last: { text: 'hi', at, author: 'bot' } }) as unknown as ListBot
  const listsOf = (bots: ListBot[]) => ({ threads: [], bots, chats: [] }) as unknown as ComputerLists

  async function heldRefusal(scope: ReturnType<ReturnType<typeof botChatCache>['scope']>) {
    let refuse!: (error: Error) => void
    const bots = { chat: () => new Promise((_resolve, reject) => (refuse = reject)) } as unknown as ComputerBots
    const ahead = new BotReadAhead(bots, scope, () => true)
    // Every bot is listed, so list pruning removes nothing here.
    const listed = ['kept?', 'other', 'old', 'new'].map((id) => ({ id, name: id, unread: 0 }) as unknown as ListBot)
    ahead.run(listsOf([bot('b1', '2026-01-02T00:00:00.000Z'), ...listed]))
    await until(() => !!refuse, 200)
    return { refuse, idle: () => until(() => !(ahead as unknown as { running: boolean }).running, 200) }
  }

  it('removing another bot of the same computer does not stop a bots_off purge', async () => {
    const cache = botChatCache(memoryThreadCacheBackend())
    const scope = cache.scope('acct', 'studio')
    scope.write('kept?', entry([1]))
    scope.write('other', entry([1]))
    const held = await heldRefusal(scope)
    scope.remove('other')
    held.refuse(new BotsNotSharedError())
    await held.idle()
    await cache.settle()
    expect(scope.peek('kept?')).toBeUndefined()
    expect((await cache.usage()).threads).toBe(0)
  })

  it('a write from an older request does not stop the purge; one from a later request survives it', async () => {
    const cache = botChatCache(memoryThreadCacheBackend())
    const scope = cache.scope('acct', 'studio')
    const older = scope.begin()
    const held = await heldRefusal(scope)
    scope.write('old', entry([1]), undefined, older)
    scope.write('new', entry([1]), undefined, scope.begin())
    held.refuse(new BotsNotSharedError())
    await held.idle()
    await cache.settle()
    expect(scope.peek('old')).toBeUndefined()
    expect(scope.peek('new')).toBeDefined()
  })
})

describe('answers to requests older than a refusal are withdrawn', () => {
  const bot = (id: string, at: string): ListBot => ({ id, name: id, unread: 0, last: { text: 'hi', at, author: 'bot' } }) as unknown as ListBot
  const listsOf = (bots: ListBot[]) => ({ threads: [], bots, chats: [] }) as unknown as ComputerLists

  for (const wide of [false, true])
    for (const order of ['save then refusal', 'refusal then save'] as const) {
      it(`read-ahead: ${wide ? 'computer-wide' : 'bot'} refusal, ${order}`, async () => {
        const cache = botChatCache(memoryThreadCacheBackend())
        const scope = cache.scope('acct', 'studio')
        let answer!: (value: { messages: BotChatMessage[] }) => void
        const bots = { chat: () => new Promise((resolve) => (answer = resolve)) } as unknown as ComputerBots
        const ahead = new BotReadAhead(bots, scope, () => true)
        ahead.run(listsOf([bot('b1', '2026-01-02T00:00:00.000Z')]))
        await until(() => !!answer, 200)
        // Request 1 is held. Request 2 is refused; request 3 saves a fresh copy.
        const second = scope.begin()
        const third = scope.begin()
        const save = () => scope.write('b1', entry([7], { lastAt: 'fresh' }), undefined, third)
        if (order === 'save then refusal') save()
        await scope.refused(second, wide ? undefined : 'b1')
        if (order === 'refusal then save') save()
        answer({ messages: [msg(1, 'withdrawn')] })
        await until(() => !(ahead as unknown as { running: boolean }).running, 200)
        await cache.settle()
        expect(scope.peek('b1')?.messages.map((message) => message.text)).toEqual(['m7'])
      })
    }

  it('a request started after the refusal still saves', () => {
    const scope = botChatCache(memoryThreadCacheBackend()).scope('acct', 'studio')
    const refusedRequest = scope.begin()
    void scope.refused(refusedRequest)
    const later = scope.begin()
    expect(scope.outdated(refusedRequest - 1)).toBe(true)
    expect(scope.outdated(later, 'b1')).toBe(false)
    scope.write('b1', entry([1]), undefined, later)
    expect(scope.peek('b1')).toBeDefined()
  })
})

describe('CodeRabbit follow-ups', () => {
  const bot = (id: string, at: string): ListBot => ({ id, name: id, unread: 0, last: { text: 'hi', at, author: 'bot' } }) as unknown as ListBot
  const listsOf = (bots: ListBot[]) => ({ threads: [], bots, chats: [] }) as unknown as ComputerLists

  it('reads lists that arrived during a batch once it is done', async () => {
    const cache = botChatCache(memoryThreadCacheBackend())
    const scope = cache.scope('acct', 'studio')
    const answers: Array<(value: { messages: BotChatMessage[] }) => void> = []
    const asked: string[] = []
    const bots = { chat: (botId: string) => { asked.push(botId); return new Promise((resolve) => answers.push(resolve)) } } as unknown as ComputerBots
    const ahead = new BotReadAhead(bots, scope, () => true)
    ahead.run(listsOf([bot('a', '2026-01-01T00:00:00.000Z')]))
    await until(() => answers.length === 1, 200)
    ahead.run(listsOf([bot('a', '2026-01-01T00:00:00.000Z'), bot('b', '2026-01-02T00:00:00.000Z')]))
    answers[0]!({ messages: [msg(1)] })
    await until(() => asked.includes('b'), 200)
    answers[1]!({ messages: [msg(1)] })
    await until(() => !!scope.peek('b'), 200)
  })

  it('an earlier read-ahead answer never replaces a copy saved from a later request', async () => {
    const cache = botChatCache(memoryThreadCacheBackend())
    const scope = cache.scope('acct', 'studio')
    let answer!: (value: { messages: BotChatMessage[] }) => void
    const bots = { chat: () => new Promise((resolve) => (answer = resolve)) } as unknown as ComputerBots
    const ahead = new BotReadAhead(bots, scope, () => true)
    ahead.run(listsOf([bot('b1', '2026-01-02T00:00:00.000Z')]))
    await until(() => !!answer, 200)
    scope.write('b1', entry([1], { messages: [msg(1, 'answered')] }), undefined, scope.begin())
    answer({ messages: [msg(1, 'still open')] })
    await until(() => !(ahead as unknown as { running: boolean }).running, 200)
    expect(scope.peek('b1')?.messages[0]?.text).toBe('answered')
  })

  it('a computer-wide refusal fixes the copies it keeps when it arrives', async () => {
    const backend = memoryThreadCacheBackend()
    const cache = botChatCache(backend)
    const scope = cache.scope('acct', 'studio')
    scope.write('b1', entry([1]))
    await cache.settle()
    const refusedRequest = scope.begin()
    void scope.refused(refusedRequest)
    // Saved after the refusal, from a later request, before the queued deletion runs: the old row still goes.
    scope.write('b1', entry([2]), undefined, scope.begin())
    await cache.settle()
    expect(scope.peek('b1')?.messages[0]?.seq).toBe(2)
  })

  it('a read started while a purge waits does not bring the old row back', async () => {
    const inner = memoryThreadCacheBackend()
    const seed = botChatCache(inner)
    seed.scope('acct', 'studio').write('b1', entry([1]))
    await seed.settle()
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const backend = { ...inner, delete: async (keys: string[]) => { await gate; return inner.delete(keys) } }
    const cache = botChatCache(backend)
    const scope = cache.scope('acct', 'studio')
    void scope.clear()
    expect(await scope.read('b1')).toBeUndefined()
    expect(scope.peek('b1')).toBeUndefined()
    release()
    await cache.settle()
    expect(inner.data.size).toBe(0)
  })
})
