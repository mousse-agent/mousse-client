import { cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { withRelease } from '../../src/connection/threadOpening'
import type { ChatItem, ComputerSession, ThreadDisplayState } from '../../src/connection/types'
import { useThread } from '../../src/ui/hooks/useThread'

const hello: ChatItem = { id: 'm1', role: 'user', text: 'Hello', createdAt: 1 } as ChatItem

/** A session of `nodeId` whose open first shows `items` with `state`. */
function sessionOf(nodeId: string, items: ChatItem[], state: ThreadDisplayState) {
  return {
    nodeId,
    openThread: (_threadId: string, onItems: (items: ChatItem[], state?: ThreadDisplayState) => void) => {
      onItems(items, state)
      return withRelease(new Promise<() => void>(() => undefined), () => undefined)
    },
    isTurnActive: async () => false,
  } as unknown as ComputerSession
}

afterEach(cleanup)

describe('an open thread across a reconnect', () => {
  it('keeps its transcript while the new session catches up, and starts empty on another computer', async () => {
    const first = sessionOf('studio', [hello], { questions: [] })
    const { result, rerender } = renderHook(({ session }) => useThread(session, 't1'), { initialProps: { session: first } })
    await waitFor(() => expect(result.current.items.map((item) => item.text)).toEqual(['Hello']))

    const retry = () => undefined
    rerender({ session: sessionOf('studio', [], { questions: [], catchingUp: true, retry }) })
    await waitFor(() => expect(result.current.display.catchingUp).toBe(true))
    expect(result.current.items.map((item) => item.text)).toEqual(['Hello'])
    expect(result.current.display.retry).toBe(retry)

    rerender({ session: sessionOf('laptop', [], { questions: [], catchingUp: true }) })
    await waitFor(() => expect(result.current.items).toEqual([]))
  })
})
