// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { botChatCache } from '../../src/connection/botChatCache'
import type { BotChatMessage } from '../../src/connection/bots'
import { FollowedBot, type BotChatShown } from '../../src/connection/followedBot'
import { REJOIN_MAX_PAGES } from '../../src/connection/gapReader'
import { memoryThreadCacheBackend } from '../../src/connection/threadCache'
import { NetError } from '../../src/net/errors'
import type { LiveBatch } from '../../src/net/live'

const at = '2026-12-20T10:00:00.000Z'
const said = (seq: number, id = `m${seq}`) => ({ seq, id, at, author: 'bot', kind: 'text', text: id, chips: [] }) as unknown as BotChatMessage
const run = (from: number, to: number, id?: (seq: number) => string) => Array.from({ length: to - from + 1 }, (_, n) => said(from + n, id?.(from + n)))
const ids = (messages: readonly BotChatMessage[]) => messages.map((message) => message.id)

/** A computer with a bot's chat, and a phone that follows it. `cut`: how many messages of a page fit one reply. */
function follow({ cut = 100, saved = botChatCache(memoryThreadCacheBackend()).scope('acct', 'studio') } = {}) {
  let chat: BotChatMessage[] = []
  const page = (limit: number, before = Infinity) => chat.filter((message) => message.seq < before).slice(-Math.min(limit, cut))
  const read = vi.fn(async (before: number) => ({ messages: page(100, before) }))
  const bot = new FollowedBot('b1', saved, read)
  const shown: BotChatShown[] = []
  bot.add((next) => shown.push(next))
  const row = () => ({ id: 'b1', name: 'Scout', state: 'idle', stateText: '', unread: 0, createdAt: at, ...(chat.length ? { last: { text: chat.at(-1)!.text, at, author: 'bot' } } : {}) })
  const apply = (batch: object) => bot.apply({ at: { run: 'r', seq: 1 }, ...batch } as unknown as LiveBatch)
  return {
    bot, read, shown, saved, page,
    has: (messages: BotChatMessage[]) => { chat = messages },
    /** The view starts over: the bot's row and its newest page. */
    full: () => apply({ full: { bot: row(), page: { messages: page(50) } } }),
    changed: () => apply({ changes: [{ type: 'bots.changed', data: { botId: 'b1', bot: row() } }] }),
    now: () => ids(shown.at(-1)!.messages ?? []),
    kept: async () => { await vi.advanceTimersByTimeAsync(1_000); return ids(saved.peek('b1')?.messages ?? []) },
  }
}
const settle = () => vi.advanceTimersByTimeAsync(0)

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('a bot chat that went on for long while the phone was away', () => {
  it('keeps what it shows, and reads the messages between', async () => {
    const { has, full, read, shown, now } = follow()
    has(run(1, 60))
    full()
    const held = ids(run(11, 60))
    expect(now()).toEqual(held)
    has(run(1, 300))
    full()
    // Both parts show at once, and what the reader had stays all along.
    expect(now()).toEqual([...held, ...ids(run(251, 300))])
    expect(shown.at(-1)).toMatchObject({ missing: true })
    await settle()
    expect(now()).toEqual(ids(run(11, 300)))
    expect(shown.at(-1)).not.toHaveProperty('missing')
    expect(shown.at(-1)!.hasMore).toBe(true)
    expect(shown.slice(1).every((chat) => held.every((id) => ids(chat.messages!).includes(id)))).toBe(true)
    expect(read.mock.calls).toEqual([[251], [151]])
  })

  it('does so too when long messages make every page short', async () => {
    const { has, full, now } = follow({ cut: 7 })
    has(run(1, 10))
    full()
    has(run(1, 40))
    full()
    await settle()
    expect(now()).toEqual(ids(run(4, 40)))
  })

  it('goes on with it after the link dropped, and saves only the newer part meanwhile', async () => {
    const { has, full, read, now, kept } = follow()
    has(run(1, 60))
    full()
    has(run(1, 200))
    read.mockRejectedValueOnce(new NetError('peer_offline'))
    full()
    await settle()
    expect(now()).toContain('m20')
    expect(await kept()).toEqual(ids(run(151, 200)))
    has(run(1, 201))
    full()
    await settle()
    expect(now()).toEqual(ids(run(11, 201)))
  })

  it('takes older messages only once it is whole', async () => {
    const { bot, has, full, now, page } = follow()
    has(run(1, 60))
    full()
    has(run(1, 200))
    full()
    expect(await bot.loadOlder(async (before) => ({ messages: page(50, before) }))).toBe(true)
    expect(now()).toEqual(ids(run(1, 200)))
  })

  it('drops the failure of an older page asked for before the chat was cleared', async () => {
    const { bot, has, full } = follow()
    has(run(1, 60))
    full()
    let fail!: (reason: Error) => void
    const asked = bot.loadOlder(() => new Promise((_resolve, reject) => { fail = reject }))
    await settle()
    has([])
    full()
    fail(new Error('offline'))
    await expect(asked).resolves.toBe(false)
  })

  it.each([
    ['the computer refuses the pages', async () => { throw new Error('No') }],
    ['there are too many', async (before: number) => ({ messages: [said(before - 1)] })],
  ])('shows only what the computer gave when %s', async (_why, older) => {
    const { has, full, read, now, kept } = follow()
    has(run(1, 60))
    full()
    read.mockImplementation(older)
    has(run(1, 300))
    full()
    await settle()
    expect(now()).not.toContain('m20')
    expect(now().slice(-50)).toEqual(ids(run(251, 300)))
    expect(read.mock.calls.length).toBeLessThanOrEqual(REJOIN_MAX_PAGES)
    expect(await kept()).not.toContain('m20')
  })
})

describe('a message sent from here', () => {
  it('stays when a page read before it comes after it, until the view brings it', () => {
    const { bot, has, full, now } = follow()
    has(run(1, 3))
    full()
    bot.put([said(4, 'sent')])
    full()
    expect(now()).toEqual(['m1', 'm2', 'm3', 'sent'])
    // Another page as old, and then the one that has it.
    full()
    expect(now()).toEqual(['m1', 'm2', 'm3', 'sent'])
    has([...run(1, 3), said(4, 'sent'), said(5)])
    full()
    expect(now()).toEqual(['m1', 'm2', 'm3', 'sent', 'm5'])
  })
})

describe('a bot chat cleared on the computer', () => {
  it.each([
    ['a few new messages', 3],
    ['more than a page of them', 180],
  ])('leaves none of the deleted messages after %s', async (_what, count) => {
    const { has, full, now, kept } = follow()
    has(run(1, 60))
    full()
    expect(await kept()).toContain('m20')
    const after = run(61, 60 + count)
    has(after)
    full()
    await settle()
    expect(now()).toEqual(ids(after))
    expect(await kept()).toEqual(ids(after).slice(-100))
  })

  it('takes an old message for none of the new ones when the numbers start again', async () => {
    const { has, full, now, kept } = follow()
    has(run(1, 60))
    full()
    const again = run(1, 180, (seq) => `new${seq}`)
    has(again)
    full()
    expect(now()).toEqual([...ids(run(11, 60)), ...ids(again.slice(-50))])
    await settle()
    expect(now()).toEqual(ids(again))
    // Also when the new page has the very numbers held.
    const third = run(1, 60, (seq) => `third${seq}`)
    has(third)
    full()
    await settle()
    expect(now()).toEqual(ids(third))
    expect(await kept()).toEqual(ids(third))
  })

  it('is not taken for the same chat by a message sent from here since', async () => {
    const { bot, has, full, now } = follow()
    has(run(1, 60))
    full()
    bot.changed('catching_up')
    const sent = said(61, 'sent')
    has([sent])
    bot.put([sent])
    full()
    await settle()
    expect(now()).toEqual(['sent'])
  })

  it('goes at once while the phone is connected', async () => {
    const { has, full, changed, now, kept, read } = follow()
    has(run(1, 60))
    full()
    expect(await kept()).toHaveLength(50)
    has([])
    changed()
    expect(now()).toEqual([])
    expect(await kept()).toEqual([])
    expect(read).not.toHaveBeenCalled()
  })
})
