import { describe, expect, it } from 'vitest'
import type { ChatItem } from '../../src/connection/types'
import { landedSends, sendOnTheWay, sendRows, withRowsOnTheWay, SEND_ROW_PREFIX } from '../../src/ui/lib/sendsOnTheWay'

const row = (id: string, role: ChatItem['role'], text = id, extra: Partial<ChatItem> = {}): ChatItem => ({ id, role, kind: 'message', text, createdAt: 1, status: 'done', ...extra })

describe('a thread message on its way', () => {
  const thread = [row('u1', 'user', 'Hi'), row('a1', 'assistant', 'Hello')]

  it('is drawn after the row that was newest when it was sent, so the reply that arrives first goes under it', () => {
    const send = sendOnTheWay('k', 'Add a voice picker', thread)
    expect(send).toMatchObject({ text: 'Add a voice picker', after: 'a1', known: ['u1'] })
    // The reply's first thought arrives before the computer's copy of the message.
    const items = [...thread, row('t1', 'assistant', 'Looking', { kind: 'thinking', status: 'streaming' })]
    expect(withRowsOnTheWay(items, sendRows([send], items)).map((item) => item.id)).toEqual(['u1', 'a1', `${SEND_ROW_PREFIX}k`, 't1'])
  })

  it('goes once the thread shows its copy, also when the copy’s words differ', () => {
    const send = sendOnTheWay('k', 'Add a voice picker', thread)
    expect(landedSends([send], thread).size).toBe(0)
    expect(landedSends([send], [...thread, row('u2', 'user', 'Add a voice picker')])).toEqual(new Set(['k']))
    expect(landedSends([send], [...thread, row('u2', 'user', 'Add a voice picker [Image attachment]')])).toEqual(new Set(['k']))
    expect(sendRows([send], [...thread, row('u2', 'user', 'Add a voice picker')])).toEqual([])
  })

  it('is never settled by a steer, another thread’s agent, a notice, or a message the thread already showed', () => {
    const send = sendOnTheWay('k', 'Hi', thread)
    const others = [
      row('s1', 'user', 'Hi', { steered: true }),
      row('g1', 'user', 'Hi', { agent: { threadId: 't-2', title: 'Other' } as ChatItem['agent'] }),
      row('n1', 'user', '<mousse_notice kind="x">Hi</mousse_notice>'),
    ]
    expect(landedSends([send], [...thread, ...others]).size).toBe(0)
    expect(landedSends([send], [...thread, ...others, row('u2', 'user', 'Hi')])).toEqual(new Set(['k']))
  })

  it('takes one copy each, in the order they were sent', () => {
    const first = sendOnTheWay('a', 'One', thread)
    const second = sendOnTheWay('b', 'Two', thread)
    expect(landedSends([first, second], [...thread, row('u2', 'user', 'One')])).toEqual(new Set(['a']))
    expect(landedSends([first, second], [...thread, row('u2', 'user', 'One'), row('u3', 'user', 'Two')])).toEqual(new Set(['a', 'b']))
  })

  it('is drawn last when the row it was sent after is not shown, and settled then only by its words', () => {
    const send = sendOnTheWay('k', 'Hi again', thread)
    const moved = [row('u9', 'user', 'Later'), row('a9', 'assistant', 'Sure')]
    expect(withRowsOnTheWay(moved, sendRows([send], moved)).map((item) => item.id)).toEqual(['u9', 'a9', `${SEND_ROW_PREFIX}k`])
    expect(landedSends([send], [...moved, row('u10', 'user', 'Hi again')])).toEqual(new Set(['k']))
  })

  it('in an empty thread, is the first message, and its copy is the first of the person’s', () => {
    const send = sendOnTheWay('k', 'Start', [])
    expect(send.after).toBeUndefined()
    expect(withRowsOnTheWay([], sendRows([send], [])).map((item) => item.id)).toEqual([`${SEND_ROW_PREFIX}k`])
    expect(landedSends([send], [row('u1', 'user', 'Start!')])).toEqual(new Set(['k']))
  })
})
