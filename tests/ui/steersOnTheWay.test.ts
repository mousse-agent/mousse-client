// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ChatItem, ComputerSession, QueuedMessage } from '../../src/connection/types'
import { landedSteers, queueItemsOnTheWay, replyTakesSteer, STEER_SETTLE_MS, steerOnTheWay, withSteersOnTheWay, type SteerOnTheWay } from '../../src/ui/lib/steersOnTheWay'
import { useThreadQueue } from '../../src/ui/hooks/useThreadQueue'

const steerLanded = (steer: SteerOnTheWay, items: readonly ChatItem[]) => landedSteers([steer], items).has(steer.key)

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
    const steer = steerOnTheWay('item:q1', 'Go on', [before, ...thread], { itemId: 'q1' })
    expect(steerLanded(steer, [before, ...thread])).toBe(false)
    expect(steerLanded(steer, [before, ...thread, { ...before, id: 'u3', steered: true, steerItemId: 'q1' }])).toBe(true)
  })

  it('is not settled by an older page with the same words, and one copy settles one steer', () => {
    const steer = steerOnTheWay('composer:1', 'Go on', thread)
    const older: ChatItem = { id: 'old', role: 'user', kind: 'message', text: 'Go on', createdAt: at - 60_000, status: 'done' }
    expect(steerLanded(steer, [older, ...thread])).toBe(false)

    // Two steers with the same words: the copy naming q1 is q1's, and the next copy is q2's.
    const first = steerOnTheWay('item:q1', 'Go on', thread, { itemId: 'q1' })
    const second = steerOnTheWay('item:q2', 'Go on', thread, { itemId: 'q2' })
    const copy = (id: string, steerItemId?: string): ChatItem =>
      ({ id, role: 'user', kind: 'message', text: 'Go on', createdAt: at + 6000, status: 'done', steered: true, ...(steerItemId ? { steerItemId } : {}) })
    expect([...landedSteers([first, second], [...thread, copy('c1', 'q1')])]).toEqual(['item:q1'])
    expect([...landedSteers([first, second], [...thread, copy('c1', 'q1'), copy('c2', 'q2')])].sort()).toEqual(['item:q1', 'item:q2'])
    // An older computer names no item: each copy settles one steer, in the order they were sent.
    const typed = [steerOnTheWay('composer:a', 'Go on', thread), steerOnTheWay('composer:b', 'Go on', thread)]
    expect([...landedSteers(typed, [...thread, copy('c1')])]).toEqual(['composer:a'])
  })

  it('is not settled by an earlier try’s copy of the same queue item still in the thread when it is sent again', () => {
    const earlier: ChatItem = { id: 'c-old', role: 'user', kind: 'message', text: 'Use that', createdAt: at + 6000, status: 'done', steered: true, steerItemId: 'q9' }
    const again = steerOnTheWay('item:q9', 'Use the cached one', [...thread, earlier], { itemId: 'q9' })
    expect(steerLanded(again, [...thread, earlier])).toBe(false)
    const copy: ChatItem = { ...earlier, id: 'c-new', createdAt: at + 9000 }
    expect(steerLanded(again, [...thread, earlier, copy])).toBe(true)
  })

  it('hides the queued messages a steer drawn in the reply stands for, never one that was already waiting', () => {
    const waiting = [queued('q0', 'Use that')]
    const composer = steerOnTheWay('composer:1', 'Use that', thread, { queued: waiting })
    const sentNow = steerOnTheWay('item:q2', 'Later', thread, { itemId: 'q2' })
    const items = [...waiting, queued('q1', 'Use that'), queued('q2', 'Later'), queued('q3', 'Use that'), queued('q4', 'Other')]
    // The newest waiting message with the composer steer's words, and the one sent now.
    expect([...queueItemsOnTheWay([composer, sentNow], items)].sort()).toEqual(['q2', 'q3'])
    // The message that waited before the steer stays in view, whatever it says.
    expect([...queueItemsOnTheWay([composer], waiting)]).toEqual([])
  })

  it('moves a queued message past the message shown next to it, keeping a message moving into the reply in place', async () => {
    const list = [queued('a', 'First'), queued('s', 'Steering in', 'steering'), queued('b', 'Second')]
    const reorderQueue = vi.fn(async () => undefined)
    const session = { nodeId: 'n', listQueue: async () => list.map((item) => ({ ...item })), reorderQueue } as unknown as ComputerSession
    const { result } = renderHook(() => useThreadQueue(session, 't', true, null, { items: thread, takesSteer: true }))
    await waitFor(() => expect(result.current.items.map((item) => item.id)).toEqual(['a', 'b']))
    act(() => result.current.move('b', -1))
    expect(result.current.items.map((item) => item.id)).toEqual(['b', 'a'])
    expect(reorderQueue).toHaveBeenCalledWith('t', ['b', 'a', 's'])
  })

  it('draws a steer only while the running turn takes one', () => {
    expect(replyTakesSteer(true, 'tool_running')).toBe(true)
    expect(replyTakesSteer(true, undefined)).toBe(true)
    expect(replyTakesSteer(true, 'queued')).toBe(false)
    expect(replyTakesSteer(true, 'finalizing')).toBe(false)
    expect(replyTakesSteer(false, 'streaming')).toBe(false)
  })
})

describe('steers drawn by the queue hook', () => {
  const copy = (id: string, createdAt: number): ChatItem =>
    ({ id, role: 'user', kind: 'message', text: 'Go on', createdAt, status: 'done', steered: true })

  it('keeps the second of two steers with the same words until its own copy arrives', async () => {
    const session = { nodeId: 'node', listQueue: vi.fn(async () => []), state: () => 'open' } as unknown as ComputerSession
    const hook = renderHook(({ items }) => useThreadQueue(session, 't', true, null, { items, takesSteer: true }), { initialProps: { items: thread } })
    await act(async () => { await Promise.resolve() })
    let first: string | undefined
    let second: string | undefined
    act(() => { first = hook.result.current.beginSteer('Go on') })
    act(() => { second = hook.result.current.beginSteer('Go on') })
    expect(hook.result.current.steersOnTheWay?.map((steer) => steer.key)).toEqual([first, second])

    // The first copy settles one steer, and only one, on every pass.
    hook.rerender({ items: [...thread, copy('c1', at + 6000)] })
    await act(async () => { await Promise.resolve() })
    expect(hook.result.current.steersOnTheWay?.map((steer) => steer.key)).toEqual([second])
    hook.rerender({ items: [...thread, copy('c1', at + 6000)] })
    await act(async () => { await Promise.resolve() })
    expect(hook.result.current.steersOnTheWay?.map((steer) => steer.key)).toEqual([second])
    expect(withSteersOnTheWay([...thread, copy('c1', at + 6000)], hook.result.current.steersOnTheWay ?? []).filter((item) => item.steering)).toHaveLength(1)

    hook.rerender({ items: [...thread, copy('c1', at + 6000), copy('c2', at + 7000)] })
    await act(async () => { await Promise.resolve() })
    expect(hook.result.current.steersOnTheWay).toEqual([])
  })

  it('leaves a newer try alone when an older try of the same message fails after another thread was opened', async () => {
    const item = queued('q', 'Go on')
    let refuse: (cause: unknown) => void = () => undefined
    const steerQueued = vi.fn()
      .mockImplementationOnce(() => new Promise<void>((_, reject) => { refuse = reject }))
      .mockImplementationOnce(() => new Promise<void>(() => undefined))
    const session = { nodeId: 'node', listQueue: vi.fn(async () => [item]), steerQueued, state: () => 'open' } as unknown as ComputerSession
    const hook = renderHook(({ threadId }) => useThreadQueue(session, threadId, true, null, { items: thread, takesSteer: true }), { initialProps: { threadId: 'a' } })
    await waitFor(() => expect(hook.result.current.items.map((entry) => entry.id)).toEqual(['q']))
    act(() => hook.result.current.steer('q'))
    hook.rerender({ threadId: 'b' })
    hook.rerender({ threadId: 'a' })
    await waitFor(() => expect(hook.result.current.items.map((entry) => entry.id)).toEqual(['q']))
    act(() => hook.result.current.steer('q'))
    expect(hook.result.current.steersOnTheWay?.map((steer) => steer.key)).toEqual(['item:q'])
    await act(async () => { refuse(new Error('refused')); await Promise.resolve(); await Promise.resolve() })
    expect(hook.result.current.steersOnTheWay?.map((steer) => steer.key)).toEqual(['item:q'])
  })
})

describe('a message sent now again after an earlier try came back to the queue', () => {
  it('keeps the new try drawn while the queue still lists the message as waiting', async () => {
    let listing: QueuedMessage[] = [queued('q', 'Go on')]
    const steerQueued = vi.fn(() => new Promise<void>(() => undefined))
    const session = { nodeId: 'node', listQueue: vi.fn(async () => listing), steerQueued, state: () => 'open' } as unknown as ComputerSession
    const hook = renderHook(() => useThreadQueue(session, 't', true, null, { items: thread, takesSteer: true }))
    await waitFor(() => expect(hook.result.current.items.map((entry) => entry.id)).toEqual(['q']))
    // An earlier try: seen moving into the reply, then put back in the queue.
    listing = [queued('q', 'Go on', 'steering')]
    await act(async () => { hook.result.current.refresh(); await Promise.resolve(); await Promise.resolve() })
    listing = [queued('q', 'Go on')]
    await act(async () => { hook.result.current.refresh(); await Promise.resolve(); await Promise.resolve() })
    await waitFor(() => expect(hook.result.current.items.map((entry) => entry.id)).toEqual(['q']))

    act(() => hook.result.current.steer('q'))
    await act(async () => { await Promise.resolve() })
    expect(hook.result.current.steersOnTheWay?.map((steer) => steer.key)).toEqual(['item:q'])
  })
})

describe('a steer the reply has and has not read yet, which the computer still lists (`claimed`)', () => {
  const steer = (id: string, content: string, state: string, extra: Partial<QueuedMessage> = {}): QueuedMessage => ({ ...queued(id, content, state), intent: 'steer', ...extra })
  /** The queue as the computer lists it, and the thread with what is drawn at the end of its reply. */
  const open = (first: QueuedMessage[], extra: Partial<ComputerSession> = {}) => {
    const computer = { listing: first }
    const session = { nodeId: 'node', listQueue: vi.fn(async () => computer.listing), state: () => 'open', ...extra } as unknown as ComputerSession
    const hook = renderHook(({ items, takesSteer, active }) => useThreadQueue(session, 't', active, null, { items, takesSteer }), { initialProps: { items: thread, takesSteer: true, active: true } })
    const lists = (next: QueuedMessage[]) => act(async () => { computer.listing = next; hook.result.current.refresh(); await Promise.resolve(); await Promise.resolve() })
    const waiting = () => hook.result.current.items.map((item) => item.content)
    const inReply = (items: ChatItem[] = thread) => withSteersOnTheWay(items, hook.result.current.steersOnTheWay).filter((item) => item.steering).map((item) => item.text)
    return { hook, lists, waiting, inReply }
  }
  const settle = () => act(async () => { await Promise.resolve(); await Promise.resolve() })

  it('shows once, in the reply, when it was typed here', async () => {
    const { hook, lists, waiting, inReply } = open([])
    await settle()
    let key: string | undefined
    act(() => { key = hook.result.current.beginSteer('Bruh') })
    await lists([steer('q1', 'Bruh', 'claimed')])
    act(() => hook.result.current.endSteer(key!, true))
    expect(inReply()).toEqual(['Bruh'])
    expect(waiting()).toEqual([])

    // Read: the computer writes its copy under the queued message's id. A list read before that changes nothing.
    const read: ChatItem[] = [...thread, { id: 'q1', role: 'user', kind: 'message', text: 'Bruh', createdAt: at + 6000, status: 'done', steered: true }]
    hook.rerender({ items: read, takesSteer: true, active: true })
    await settle()
    expect(inReply(read)).toEqual([])
    expect(waiting()).toEqual([])
    // Nor once the reply ends with that old list still here.
    hook.rerender({ items: read, takesSteer: false, active: false })
    expect(waiting()).toEqual([])
  })

  it('stays in the reply as long as it waits there, however long that is', async () => {
    vi.useFakeTimers()
    try {
      const { hook, lists, waiting, inReply } = open([])
      await settle()
      let key: string | undefined
      act(() => { key = hook.result.current.beginSteer('Bruh') })
      await lists([steer('q1', 'Bruh', 'claimed')])
      act(() => hook.result.current.endSteer(key!, true))
      await act(async () => { await vi.advanceTimersByTimeAsync(STEER_SETTLE_MS + 1000) })
      expect(inReply()).toEqual(['Bruh'])
      expect(waiting()).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows in the reply when it was sent from another device', async () => {
    const { waiting, inReply } = open([steer('q1', 'From the desk', 'claimed'), steer('q2', 'And this', 'steering'), queued('q3', 'Later')])
    await waitFor(() => expect(waiting()).toEqual(['Later']))
    expect(inReply()).toEqual(['From the desk', 'And this'])
  })

  it('shows under the agent that sent it, without the header around its words', async () => {
    const { hook } = open([steer('q1', '[Message from an agent in thread "Build" (t9), not from the user.]\n\nUse the new port.\n[End of message from an agent]', 'claimed')])
    await waitFor(() => expect(hook.result.current.steersOnTheWay).toHaveLength(1))
    expect(withSteersOnTheWay(thread, hook.result.current.steersOnTheWay).at(-1)).toMatchObject({ text: 'Use the new port.', agent: { threadId: 't9', title: 'Build' }, steering: true })
  })

  it('shows in the queue again when the reply did not read it', async () => {
    const { hook, lists, waiting, inReply } = open([queued('q1', 'Bruh')], { steerQueued: vi.fn(async () => undefined) })
    await waitFor(() => expect(waiting()).toEqual(['Bruh']))
    act(() => hook.result.current.steer('q1'))
    await lists([steer('q1', 'Bruh', 'claimed')])
    expect([inReply(), waiting()]).toEqual([['Bruh'], []])
    await lists([queued('q1', 'Bruh')])
    await settle()
    expect([inReply(), waiting()]).toEqual([[], ['Bruh']])
  })

  it('shows in the queue while no reply takes it, and when the reply cannot draw it', async () => {
    const { hook, waiting, inReply } = open([steer('q1', 'Bruh', 'claimed'), steer('q2', '', 'claimed', { imageCount: 1 })])
    await waitFor(() => expect(waiting()).toEqual(['']))
    expect(inReply()).toEqual(['Bruh'])
    hook.rerender({ items: thread, takesSteer: false, active: false })
    expect(waiting()).toEqual(['Bruh', ''])
    expect(inReply()).toEqual([])
  })

  it('leaves a claimed message that is no steer in the queue', async () => {
    const { waiting, inReply } = open([queued('q1', 'Next turn', 'claimed')])
    await waitFor(() => expect(waiting()).toEqual(['Next turn']))
    expect(inReply()).toEqual([])
  })

  it('is one message with the copy an older computer writes as it takes it', async () => {
    const copy: ChatItem = { id: 'u9', role: 'user', kind: 'message', text: 'Bruh', createdAt: at + 1000, status: 'done', steered: true }
    const named = open([steer('q1', 'Bruh', 'steering')])
    named.hook.rerender({ items: [...thread, { ...copy, steerItemId: 'q1' }], takesSteer: true, active: true })
    await settle()
    expect([named.inReply([...thread, { ...copy, steerItemId: 'q1' }]), named.waiting()]).toEqual([[], []])
    const unnamed = open([steer('q1', 'Bruh', 'steering')])
    unnamed.hook.rerender({ items: [...thread, copy], takesSteer: true, active: true })
    await settle()
    expect([unnamed.inReply([...thread, copy]), unnamed.waiting()]).toEqual([[], []])
  })

  it('is left out of the order sent to the computer, which refuses it there', async () => {
    const reorderQueue = vi.fn(async () => undefined)
    const { hook, waiting } = open([steer('q1', 'Bruh', 'claimed'), queued('a', 'First'), queued('b', 'Second')], { reorderQueue })
    await waitFor(() => expect(waiting()).toEqual(['First', 'Second']))
    act(() => hook.result.current.move('b', -1))
    expect(waiting()).toEqual(['Second', 'First'])
    expect(reorderQueue).toHaveBeenCalledWith('t', ['b', 'a'])
  })
})
