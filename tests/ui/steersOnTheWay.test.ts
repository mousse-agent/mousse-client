import { describe, expect, it } from 'vitest'
import type { ChatItem, QueuedMessage } from '../../src/connection/types'
import { queueItemsOnTheWay, replyTakesSteer, steerLanded, steerOnTheWay, withSteersOnTheWay } from '../../src/ui/lib/steersOnTheWay'

const at = Date.parse('2026-12-13T23:15:00Z')
const thread: ChatItem[] = [
  { id: 'u1', role: 'user', kind: 'message', text: 'Is there a temporary free mail service', createdAt: at, status: 'done' },
  { id: 'a1', role: 'assistant', kind: 'message', text: 'Looking.', createdAt: at + 5000, status: 'streaming' },
]
const queued = (id: string, content: string, state = 'pending'): QueuedMessage => ({ id, content, imageCount: 0, enqueuedAt: at, intent: 'normal', state })

describe('steers on their way', () => {
  it('draws a steer last in the thread, as a steered message marked steering, until its copy lands', () => {
    const steer = steerOnTheWay('composer:1', '  U can use ', thread)
    const shown = withSteersOnTheWay(thread, [steer])
    expect(shown.slice(0, 2)).toEqual(thread)
    expect(shown[2]).toMatchObject({ role: 'user', text: 'U can use', steered: true, steering: true })
    expect(shown[2].id.startsWith('pending:')).toBe(true)
    expect(shown[2].createdAt).toBeGreaterThan(at + 5000)

    // Its copy, with the same words, takes its place.
    const copy: ChatItem = { id: 'u2', role: 'user', kind: 'message', text: 'U can use', createdAt: at + 6000, status: 'done', steered: true }
    expect(steerLanded(steer, [...thread, copy])).toBe(true)
    expect(withSteersOnTheWay([...thread, copy], [steer])).toEqual([...thread, copy])
    // Nothing to draw: the same rows.
    expect(withSteersOnTheWay(thread, [])).toBe(thread)
  })

  it('knows a copy by the queue item it names, and an earlier message with the same words is not it', () => {
    const before: ChatItem = { id: 'u0', role: 'user', kind: 'message', text: 'Go on', createdAt: at - 1000, status: 'done' }
    const steer = steerOnTheWay('item:q1', 'Go on', [before, ...thread], 'q1')
    expect(steerLanded(steer, [before, ...thread])).toBe(false)
    expect(steerLanded(steer, [before, ...thread, { ...before, id: 'u3', steered: true, steerItemId: 'q1' }])).toBe(true)
  })

  it('hides the queued messages a steer drawn in the reply stands for', () => {
    const composer = steerOnTheWay('composer:1', 'Use that', thread)
    const sentNow = steerOnTheWay('item:q2', 'Later', thread, 'q2')
    const items = [queued('q1', 'Use that'), queued('q2', 'Later'), queued('q3', 'Use that'), queued('q4', 'Other')]
    // The newest waiting message with the composer steer's words, and the one sent now.
    expect([...queueItemsOnTheWay([composer, sentNow], items)].sort()).toEqual(['q2', 'q3'])
  })

  it('draws a steer only while the running turn takes one', () => {
    expect(replyTakesSteer(true, 'tool_running')).toBe(true)
    expect(replyTakesSteer(true, undefined)).toBe(true)
    expect(replyTakesSteer(true, 'queued')).toBe(false)
    expect(replyTakesSteer(true, 'finalizing')).toBe(false)
    expect(replyTakesSteer(false, 'streaming')).toBe(false)
  })
})
