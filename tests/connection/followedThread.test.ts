// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { FollowedThread } from '../../src/connection/followedThread'
import { REJOIN_MAX_PAGES } from '../../src/connection/gapReader'
import { NetError } from '../../src/net/errors'

const all = Array.from({ length: 40 }, (_, n) => ({ id: `m${n}`, threadId: 't1', role: 'assistant', content: `reply ${n}`, timestamp: 1_000 + n }))
/** Messages `from` to `to` (left out), as the computer gives them. */
const part = (from: number, to: number) => ({ messages: all.slice(from, to), ...(from ? { earlier: { before: `m${from}`, count: from } } : {}) })
const idsOf = (from: number, to: number) => all.slice(from, to).map((entry) => entry.id)

function follow(older: (before: string) => Promise<unknown>) {
  const read = vi.fn(older)
  const thread = new FollowedThread('t1', undefined, read)
  const shown: string[][] = []
  thread.add((items) => shown.push(items.map((item) => item.id).filter((id) => id !== 'local-earlier')))
  const full = (from: number, to: number) => thread.apply({ full: part(from, to) } as Parameters<FollowedThread['apply']>[0])
  return { read, shown, full }
}

describe('a thread that went on for long while the phone was away', () => {
  it('keeps what it shows, and reads the messages between', async () => {
    const { read, shown, full } = follow(async (before) => part(Math.max(0, Number(before.slice(1)) - 10), Number(before.slice(1))))
    full(2, 6)
    full(30, 40)
    expect(shown.at(-1)).toEqual([...idsOf(2, 6), ...idsOf(30, 40)])
    await vi.waitFor(() => expect(shown.at(-1)).toEqual(idsOf(0, 40)))
    // What the reader had was on screen all along.
    expect(shown.slice(1).every((ids) => ids.includes('m3'))).toBe(true)
    expect(read.mock.calls.map(([before]) => before)).toEqual(['m30', 'm20', 'm10'])
  })

  it('goes on with it after the link dropped', async () => {
    let down = true
    const { read, shown, full } = follow(async (before) => {
      if (down) throw new NetError('peer_offline')
      return part(5, Number(before.slice(1)))
    })
    full(2, 6)
    full(30, 39)
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1))
    await Promise.resolve()
    expect(shown.at(-1)).toContain('m3')
    down = false
    await new Promise((done) => setTimeout(done, 0))
    full(30, 40)
    await vi.waitFor(() => expect(shown.at(-1)).toEqual(idsOf(2, 40)))
  })

  it.each([
    ['the computer refuses them', async () => { throw new Error('No') }],
    ['there are too many', async (before: string) => ({ messages: [{ ...all[0]!, id: `x${before}` }], earlier: { before: `x${before}`, count: 9 } })],
  ])('shows only what the computer gave when %s', async (_why, older) => {
    const { read, shown, full } = follow(older)
    full(2, 6)
    full(30, 40)
    await vi.waitFor(() => expect(shown.at(-1)).not.toContain('m3'))
    expect(shown.at(-1)!.slice(-10)).toEqual(idsOf(30, 40))
    expect(read.mock.calls.length).toBeLessThanOrEqual(REJOIN_MAX_PAGES)
  })
})
