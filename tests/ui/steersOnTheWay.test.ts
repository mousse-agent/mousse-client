// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ChatItem, ComputerSession, QueuedMessage, SteerWait } from '../../src/connection/types'
import { landedSteers, placeMessages, replyTakesSteer, STEER_SETTLE_MS, steerOnTheWay, steerRowKey, steerWaitWords, withSteersOnTheWay, type SteerOnTheWay } from '../../src/ui/lib/steersOnTheWay'
import { useThreadQueue } from '../../src/ui/hooks/useThreadQueue'
import { toChatItem } from '../../src/connection/timelineItems'

const steerLanded = (steer: SteerOnTheWay, items: readonly ChatItem[]) => landedSteers([steer], items).has(steer.key)

const at = Date.parse('2026-12-13T23:15:00Z')
const thread: ChatItem[] = [
  { id: 'u1', role: 'user', kind: 'message', text: 'Is there a temporary free mail service', createdAt: at, status: 'done' },
  { id: 'a1', role: 'assistant', kind: 'message', text: 'Looking.', createdAt: at + 5000, status: 'streaming' },
]
const queued = (id: string, content: string, state = 'pending'): QueuedMessage => ({ id, content, enqueuedAt: at, intent: 'normal', state })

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

  it('draws a steer the agent has as a message of the reply, before those that still wait, which say what for', () => {
    const steers = ['q1', 'q2', 'q3'].map((id) => steerOnTheWay(`item:${id}`, `Steer ${id}`, thread, { itemId: id }))
    const drawn = (turn: Parameters<typeof withSteersOnTheWay>[2]) => withSteersOnTheWay(thread, steers, turn).slice(thread.length).map((item) => [item.text, !!item.steering, item.steerWait])
    // Before the computer says anything of them.
    expect(drawn({})).toEqual([['Steer q1', true, undefined], ['Steer q2', true, undefined], ['Steer q3', true, undefined]])
    expect(drawn({ steersTaken: ['q2'], steerWait: { messageIds: ['q1'], kind: 'compaction', tools: [] } }))
      .toEqual([['Steer q2', false, undefined], ['Steer q1', true, { messageIds: ['q1'], kind: 'compaction', tools: [] }], ['Steer q3', true, undefined]])
    const words = (kind: SteerWait['kind'], tools: string[] = [], detail?: string) => steerWaitWords({ messageIds: ['q1'], kind, tools: tools.map((name) => ({ name, ...(detail ? { detail } : {}) })) })
    expect([words('tool', ['Bash']), words('tool', ['Bash'], 'npm test'), words('tool', ['Bash', 'Read'], 'npm test'), words('tool', ['']), words('approval'), words('turn_end')])
      .toEqual(['Waiting for Bash', 'Waiting for Bash: npm test', 'Waiting for 2 tools', 'Waiting for a tool', 'Waiting for your answer', 'Waiting for turn to end'])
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
    const place = (sent: SteerOnTheWay[], listed: QueuedMessage[]) => {
      const { queue, reply } = placeMessages({ listed, sent, hidden: new Map(), rows: thread, takesSteer: true })
      return { queue: queue.map((item) => item.id), reply: reply.map((steer) => steer.key) }
    }
    // The newest waiting message with the composer steer's words, and the one sent now.
    expect(place([composer, sentNow], items)).toEqual({ queue: ['q0', 'q1', 'q4'], reply: ['composer:1', 'item:q2'] })
    // The message that waited before the steer stays in view, whatever it says.
    expect(place([composer], waiting)).toEqual({ queue: ['q0'], reply: ['composer:1'] })
  })

  it('moves a queued message past the message shown next to it, keeping a message moving into the reply in place', async () => {
    const list = [queued('a', 'First'), queued('s', 'Steering in', 'steering'), queued('b', 'Second')]
    const reorderQueue = vi.fn(async () => undefined)
    const session = { nodeId: 'n', listQueue: async () => list.map((item) => ({ ...item })), reorderQueue } as unknown as ComputerSession
    const viewed = { items: thread, takesSteer: true, queue: list }
    const { result } = renderHook(() => useThreadQueue(session, 't', true, null, viewed))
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
    const viewed = { items: thread, takesSteer: true, queue: [item] }
    const hook = renderHook(({ threadId }) => useThreadQueue(session, threadId, true, null, viewed), { initialProps: { threadId: 'a' } })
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
    const steerQueued = vi.fn(() => new Promise<void>(() => undefined))
    const session = { nodeId: 'node', listQueue: vi.fn(async () => [queued('q', 'Go on')]), steerQueued, state: () => 'open' } as unknown as ComputerSession
    const viewing = (state?: string) => ({ viewed: { items: thread, takesSteer: true, queue: [queued('q', 'Go on', state)] } })
    const hook = renderHook(({ viewed }) => useThreadQueue(session, 't', true, null, viewed), { initialProps: viewing() })
    await waitFor(() => expect(hook.result.current.items.map((entry) => entry.id)).toEqual(['q']))
    // An earlier try: seen moving into the reply, then put back in the queue.
    hook.rerender(viewing('steering'))
    expect(hook.result.current.items).toEqual([])
    hook.rerender(viewing())
    await waitFor(() => expect(hook.result.current.items.map((entry) => entry.id)).toEqual(['q']))

    act(() => hook.result.current.steer('q'))
    await act(async () => { await Promise.resolve() })
    expect(hook.result.current.steersOnTheWay?.map((steer) => steer.key)).toEqual(['item:q'])
  })
})

describe('a steer the reply has and has not read yet, which the computer still lists (`claimed`)', () => {
  const steer = (id: string, content: string, state: string, extra: Partial<QueuedMessage> = {}): QueuedMessage => ({ ...queued(id, content, state), intent: 'steer', ...extra })
  /** The queue as the thread's live view has it, and the thread with what is drawn at the end of its reply. */
  const open = (first: QueuedMessage[], extra: Partial<ComputerSession> = {}) => {
    const computer = { listing: first }
    const session = { nodeId: 'node', listQueue: vi.fn(async () => computer.listing), state: () => 'open', ...extra } as unknown as ComputerSession
    let last = { items: thread, takesSteer: true, active: true }
    const hook = renderHook((props) => {
      last = props
      const { items, takesSteer, active } = props
      return useThreadQueue(session, 't', active, null, { items, takesSteer, queue: computer.listing })
    }, { initialProps: last })
    const lists = (next: QueuedMessage[]) => act(async () => { computer.listing = next; hook.rerender(last); await Promise.resolve(); await Promise.resolve() })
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

  it('shows under the agent that sent it, with its words alone', async () => {
    const { hook } = open([{ ...steer('q1', '[Message from an agent in thread "Build" (t9), not from the user.]\n\nUse the new port.\n[End of message from an agent]', 'claimed'), agent: { threadId: 't9', title: 'Build' }, agentWords: 'Use the new port.' }])
    await waitFor(() => expect(hook.result.current.steersOnTheWay).toHaveLength(1))
    expect(withSteersOnTheWay(thread, hook.result.current.steersOnTheWay).at(-1)).toMatchObject({ text: 'Use the new port.', agent: { threadId: 't9', title: 'Build' }, steering: true })
  })

  it("shows under the agent that sent it from the moment it is sent now, never with the header around its words", async () => {
    const { hook } = open([{ ...queued('q1', '[Message from an agent in thread "Build" (t9), not from the user.]\n\nUse the new port.\n[End of message from an agent]'), agent: { threadId: 't9', title: 'Build' }, agentWords: 'Use the new port.' }], { steerQueued: vi.fn(async () => undefined) })
    await waitFor(() => expect(hook.result.current.items).toHaveLength(1))
    act(() => hook.result.current.steer('q1'))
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

  it('shows in the queue while no reply takes it, and when there is nothing of it to draw', async () => {
    const { hook, waiting, inReply } = open([steer('q1', 'Bruh', 'claimed'), steer('q2', '', 'claimed')])
    await waitFor(() => expect(waiting()).toEqual(['']))
    expect(inReply()).toEqual(['Bruh'])
    hook.rerender({ items: thread, takesSteer: false, active: false })
    expect(waiting()).toEqual(['Bruh', ''])
    expect(inReply()).toEqual([])
  })

  const shot = { name: 'shot.png', mimeType: 'image/png' }
  const file = '[Attached files: notes.pdf (/tmp/mousse-attachments/t/1-notes.pdf)]'

  it('shows its pictures and files, with words or without, and never the words pictures alone carry for the agent', async () => {
    const { hook, waiting } = open([
      steer('q1', '[Image attachment]', 'steering', { images: [shot] }),
      steer('q2', 'Like this', 'claimed', { images: [shot] }),
      steer('q3', `[Image attachment]\n\n${file}`, 'steering', { images: [shot] }),
      steer('q4', file, 'steering'),
    ])
    await waitFor(() => expect(hook.result.current.steersOnTheWay).toHaveLength(4))
    expect(waiting()).toEqual([])
    const rows = withSteersOnTheWay(thread, hook.result.current.steersOnTheWay).slice(thread.length)
    expect(rows.map(({ text, images, files, queueItemId }) => [text, images?.map((image) => image.name), files?.map((entry) => entry.name), queueItemId])).toEqual([
      ['', ['shot.png'], undefined, 'q1'],
      ['Like this', ['shot.png'], undefined, 'q2'],
      ['', ['shot.png'], ['notes.pdf'], 'q3'],
      ['', undefined, ['notes.pdf'], 'q4'],
    ])
    // The computer's copy says the same, and takes the row's place as the same row.
    const copy = toChatItem({ id: 'q1', role: 'user', content: '[Image attachment]', images: [shot], timestamp: new Date(at).toISOString(), steered: true })!
    expect(copy).toMatchObject({ text: '', images: [shot] })
    expect(steerRowKey(rows[0].id)).toBe(steerRowKey(copy.id))
  })

  it('without words, is settled only by a copy with its picture when an older computer names no message', () => {
    const steer = steerOnTheWay('item:q1', '[Image attachment]', thread, { itemId: 'q1', images: [shot] })
    const copy: ChatItem = { id: 'u9', role: 'user', kind: 'message', text: '', createdAt: at + 6000, status: 'done', steered: true }
    expect(steerLanded(steer, [...thread, { ...copy, files: [{ name: 'notes.pdf' }] }])).toBe(false)
    expect(steerLanded(steer, [...thread, { ...copy, images: [shot] }])).toBe(true)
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

  /** Types a steer; the computer answers that the reply took it once it lists `listed`. */
  const typed = async ({ hook, lists }: ReturnType<typeof open>, text: string, listed: QueuedMessage[]) => {
    let key: string | undefined
    act(() => { key = hook.result.current.beginSteer(text) })
    await lists(listed)
    act(() => hook.result.current.endSteer(key!, true))
    // The composer reads the queue once more after each send.
    await act(async () => { hook.result.current.refresh(); await Promise.resolve(); await Promise.resolve() })
  }

  it('shows two messages with the same words as two, until each is read', async () => {
    const view = open([])
    await settle()
    const first = steer('q1', 'continue', 'claimed')
    const second = steer('q2', 'continue', 'claimed')
    await typed(view, 'continue', [first])
    await typed(view, 'continue', [first, second])
    expect([view.inReply(), view.waiting()]).toEqual([['continue', 'continue'], []])

    const read: ChatItem[] = [...thread, { id: 'q1', role: 'user', kind: 'message', text: 'continue', createdAt: at + 6000, status: 'done', steered: true }]
    view.hook.rerender({ items: read, takesSteer: true, active: true })
    await settle()
    expect([view.inReply(read), view.waiting()]).toEqual([['continue'], []])
    await view.lists([second])
    expect([view.inReply(read), view.waiting()]).toEqual([['continue'], []])
  })

  it('shows two with the same words sent before the computer lists either', async () => {
    const view = open([])
    await settle()
    let keys: Array<string | undefined> = []
    act(() => { keys = [view.hook.result.current.beginSteer('continue')] })
    act(() => { keys.push(view.hook.result.current.beginSteer('continue')) })
    act(() => view.hook.result.current.endSteer(keys[0]!, true))
    await view.lists([steer('q1', 'continue', 'claimed')])
    expect([view.inReply(), view.waiting()]).toEqual([['continue', 'continue'], []])
    act(() => view.hook.result.current.endSteer(keys[1]!, true))
    await view.lists([steer('q1', 'continue', 'claimed'), steer('q2', 'continue', 'claimed')])
    expect([view.inReply(), view.waiting()]).toEqual([['continue', 'continue'], []])
  })

  it('shows in the queue once its delivery is uncertain, sent now or typed', async () => {
    const sentNow = open([queued('q1', 'Bruh')], { steerQueued: vi.fn(async () => undefined) })
    await waitFor(() => expect(sentNow.waiting()).toEqual(['Bruh']))
    act(() => sentNow.hook.result.current.steer('q1'))
    await sentNow.lists([steer('q1', 'Bruh', 'claimed')])
    await sentNow.lists([steer('q1', 'Bruh', 'uncertain')])
    expect([sentNow.inReply(), sentNow.waiting()]).toEqual([[], ['Bruh']])
    sentNow.hook.rerender({ items: thread, takesSteer: false, active: false })
    await settle()
    expect([sentNow.inReply(), sentNow.waiting()]).toEqual([[], ['Bruh']])

    const view = open([])
    await settle()
    await typed(view, 'Bruh', [steer('q1', 'Bruh', 'claimed')])
    await view.lists([steer('q1', 'Bruh', 'uncertain')])
    expect([view.inReply(), view.waiting()]).toEqual([[], ['Bruh']])
  })

  it('is sent again or removed as the computer asks for a message whose delivery is uncertain', async () => {
    const resolveUncertain = vi.fn(async () => undefined)
    const steerQueued = vi.fn(async () => undefined)
    const removeQueued = vi.fn(async () => undefined)
    const { hook, lists, waiting, inReply } = open([steer('q1', 'Bruh', 'uncertain'), steer('q2', 'Other', 'uncertain')], { resolveUncertain, steerQueued, removeQueued })
    await waitFor(() => expect(waiting()).toEqual(['Bruh', 'Other']))
    act(() => hook.result.current.steer('q1'))
    // It goes as a turn of its own, so it never says it joins the reply.
    expect([inReply(), waiting()]).toEqual([[], ['Bruh', 'Other']])
    await lists([queued('q1', 'Bruh'), steer('q2', 'Other', 'uncertain')])
    act(() => hook.result.current.remove('q2'))
    await lists([queued('q1', 'Bruh')])
    expect(resolveUncertain.mock.calls).toEqual([['t', 'q1', 'resend'], ['t', 'q2', 'dismiss']])
    expect(steerQueued).not.toHaveBeenCalled()
    expect(removeQueued).not.toHaveBeenCalled()
    expect(waiting()).toEqual(['Bruh'])
  })

  it('keeps the order they were sent in, from here and from another device', async () => {
    const view = open([])
    await settle()
    await typed(view, 'Mine', [steer('q1', 'Mine', 'claimed')])
    await view.lists([steer('q1', 'Mine', 'claimed'), steer('q2', 'Theirs', 'claimed')])
    expect(view.inReply()).toEqual(['Mine', 'Theirs'])
    await typed(view, 'Mine again', [steer('q1', 'Mine', 'claimed'), steer('q2', 'Theirs', 'claimed'), steer('q3', 'Mine again', 'claimed')])
    expect(view.inReply()).toEqual(['Mine', 'Theirs', 'Mine again'])
  })

  it('keeps the order they were sent in when a message queued before is sent now after a typed one', async () => {
    const view = open([queued('q1', 'Queued first')], { steerQueued: vi.fn(async () => undefined) })
    await settle()
    await typed(view, 'Typed', [queued('q1', 'Queued first'), steer('q2', 'Typed', 'claimed')])
    act(() => view.hook.result.current.steer('q1'))
    await view.lists([steer('q1', 'Queued first', 'claimed'), steer('q2', 'Typed', 'claimed')])
    expect([view.inReply(), view.waiting()]).toEqual([['Typed', 'Queued first'], []])
  })

  it('keeps that order with a message another device sent, whichever was queued first', async () => {
    // Theirs is in the reply already when the older queued message is sent now from here.
    const mine = open([queued('q1', 'Queued first'), steer('q2', 'Theirs', 'claimed')], { steerQueued: vi.fn(async () => undefined) })
    await waitFor(() => expect(mine.inReply()).toEqual(['Theirs']))
    act(() => mine.hook.result.current.steer('q1'))
    expect(mine.inReply()).toEqual(['Theirs', 'Queued first'])
    await mine.lists([steer('q1', 'Queued first', 'claimed'), steer('q2', 'Theirs', 'claimed'), steer('q3', 'Theirs again', 'claimed')])
    expect(mine.inReply()).toEqual(['Theirs', 'Queued first', 'Theirs again'])

    // They send an older queued message now, after one typed here.
    const view = open([queued('q1', 'Queued first')])
    await settle()
    await typed(view, 'Typed', [queued('q1', 'Queued first'), steer('q2', 'Typed', 'claimed')])
    await view.lists([steer('q1', 'Queued first', 'claimed'), steer('q2', 'Typed', 'claimed')])
    expect(view.inReply()).toEqual(['Typed', 'Queued first'])
  })

  it('shows in the queue as soon as the computer lists a typed one as waiting, though the thread still runs', async () => {
    const view = open([])
    await settle()
    await typed(view, 'Bruh', [steer('q1', 'Bruh', 'claimed')])
    await view.lists([queued('q1', 'Bruh')])
    expect([view.inReply(), view.waiting()]).toEqual([[], ['Bruh']])
    // Taken, but only to go next: the reply was stopping.
    const next = open([])
    await settle()
    await typed(next, 'Bruh', [queued('q1', 'Bruh')])
    expect([next.inReply(), next.waiting()]).toEqual([[], ['Bruh']])
  })

  it('shows once when it starts the next turn, before the queue is read again', async () => {
    const turn: ChatItem[] = [...thread, { id: 'u7', role: 'user', kind: 'message', text: 'Bruh', createdAt: at + 9000, status: 'done', queueItemId: 'q1' }]
    const theirs = open([steer('q1', 'Bruh', 'claimed')])
    await waitFor(() => expect(theirs.inReply()).toEqual(['Bruh']))
    theirs.hook.rerender({ items: turn, takesSteer: true, active: true })
    expect([theirs.inReply(turn), theirs.waiting()]).toEqual([[], []])

    const view = open([])
    await settle()
    await typed(view, 'Bruh', [steer('q1', 'Bruh', 'claimed')])
    view.hook.rerender({ items: turn, takesSteer: true, active: true })
    await settle()
    expect([view.inReply(turn), view.waiting()]).toEqual([[], []])
    // Put back in the queue first, it is the turn's too.
    const back = open([queued('q1', 'Bruh')])
    await waitFor(() => expect(back.waiting()).toEqual(['Bruh']))
    back.hook.rerender({ items: turn, takesSteer: true, active: true })
    expect([back.inReply(turn), back.waiting()]).toEqual([[], []])
  })

  it('stays in the reply while the queue cannot be read', async () => {
    vi.useFakeTimers()
    try {
      const listQueue = vi.fn(async (): Promise<QueuedMessage[]> => [])
      const view = open([], { listQueue })
      await settle()
      listQueue.mockRejectedValue(new Error('offline'))
      let key: string | undefined
      act(() => { key = view.hook.result.current.beginSteer('Bruh') })
      act(() => view.hook.result.current.endSteer(key!, true))
      await act(async () => { await vi.advanceTimersByTimeAsync(STEER_SETTLE_MS * 2) })
      expect(view.inReply()).toEqual(['Bruh'])
      // The view is back, and it is gone from the queue with no copy in the thread: it goes after a while.
      await view.lists([])
      expect(view.inReply()).toEqual(['Bruh'])
      await act(async () => { await vi.advanceTimersByTimeAsync(STEER_SETTLE_MS) })
      expect(view.inReply()).toEqual([])
    } finally {
      vi.useRealTimers()
    }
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
