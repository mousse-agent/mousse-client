import { describe, expect, it } from 'vitest'
import { LinkDownError, unreachable } from '../../src/connection/types'
import { NetError } from '../../src/net/errors'
import { sendQuietly, triesAgain } from '../../src/ui/lib/sendQuietly'

/** A clock the attempts move on, and sleeps that only move it. */
function clock() {
  let at = 0
  return { now: () => at, sleep: async (ms: number) => { at += ms }, pass: (ms: number) => { at += ms } }
}

describe('a thread message tried again while the link drops', () => {
  it('tries a dropped send again until it goes', async () => {
    const time = clock()
    const results: Array<true | { failure: unknown }> = [{ failure: new NetError('peer_offline') }, { failure: undefined }, true]
    const firsts: boolean[] = []
    const sent = await sendQuietly(async (first) => { firsts.push(first); return results.shift()! }, time)
    expect(sent).toBe(true)
    expect(firsts).toEqual([true, false, false])
  })

  it('never tries a refusal again', async () => {
    const time = clock()
    let tries = 0
    const sent = await sendQuietly(async () => { tries++; return { failure: new NetError('too_large', 'Too large.') } }, time)
    expect(sent).toBe(false)
    expect(tries).toBe(1)
  })

  it('gives up once the link stays down past the quiet window', async () => {
    const time = clock()
    let tries = 0
    const sent = await sendQuietly(async () => { tries++; return { failure: new LinkDownError() } }, { ...time, giveUpAfterMs: 10_000 })
    expect(sent).toBe(false)
    expect(time.now()).toBeLessThanOrEqual(10_000)
    expect(tries).toBeGreaterThan(3)
  })

  it('starts the window again after an attempt that went on for a while, such as a long upload', async () => {
    const time = clock()
    const results: Array<true | { failure: unknown }> = [{ failure: new NetError('peer_offline') }, true]
    const sent = await sendQuietly(async () => {
      // Two minutes of bytes going up before the link dropped: well past the quiet window.
      if (results.length === 2) time.pass(120_000)
      return results.shift()!
    }, { ...time, giveUpAfterMs: 60_000 })
    expect(sent).toBe(true)
  })

  it('waits for the link before each later try, and counts none of that wait', async () => {
    const time = clock()
    const through: Array<string | undefined> = []
    let gates = 0
    const sent = await sendQuietly<string>(async (_first, opened) => {
      through.push(opened)
      return { failure: new NetError('peer_offline') }
    }, {
      ...time,
      giveUpAfterMs: 20_000,
      // Each wait for the link takes 8 s: longer than a long attempt, but it must not start the window again.
      gate: async () => { gates++; time.pass(8_000); return `session-${gates}` },
    })
    expect(sent).toBe(false)
    expect(through[0]).toBeUndefined()
    expect(through[1]).toBe('session-1')
    expect(time.now() - gates * 8_000).toBeLessThanOrEqual(20_000)
  })

  it('tries again when the wait for the link fails, until the window is over', async () => {
    const time = clock()
    let tries = 0
    const sent = await sendQuietly(async () => { tries++; return { failure: new NetError('peer_offline') } }, {
      ...time,
      giveUpAfterMs: 10_000,
      gate: async () => { throw new NetError('peer_offline') },
    })
    expect(sent).toBe(false)
    expect(tries).toBe(1)
  })

  it('knows a dropped link from a refusal', () => {
    expect(triesAgain(undefined)).toBe(true)
    expect(triesAgain(unreachable(new Error('x')))).toBe(true)
    expect(triesAgain(new NetError('deadline_exceeded'))).toBe(true)
    expect(triesAgain(new NetError('forbidden'))).toBe(false)
  })
})
