import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { RealComputerSession } from '../../src/connection/computerSession'
import { LiveViews } from '../../src/connection/liveViews'
import { useThread } from '../../src/ui/hooks/useThread'
import { fakeComputer, message } from '../connection/helpers'

/** A link to `nodeId`, whose live views go on over the next one. */
function linkTo(nodeId: string, views = new LiveViews()) {
  const remote = fakeComputer()
  return { remote, views, session: new RealComputerSession({ nodeId, leaf: remote.link, views }) }
}

afterEach(cleanup)

describe('an open thread across a reconnect', () => {
  it('keeps its transcript while it catches up and goes on from there, and starts empty on another computer', async () => {
    const first = linkTo('studio')
    const { result, rerender } = renderHook(({ session }) => useThread(session, 't1'), { initialProps: { session: first.session } })
    const texts = () => result.current.items.map((item) => item.text)
    expect(result.current.loading).toBe(true)
    const view = await first.remote.view('thread')
    act(() => view.full({ messages: [message('m1', 'user', 'Hello')] }))
    await waitFor(() => expect(texts()).toEqual(['Hello']))
    expect(result.current.loading).toBe(false)

    act(() => first.remote.drop())
    await waitFor(() => expect(result.current.display.live).toBe('catching_up'))
    expect(texts()).toEqual(['Hello'])

    const second = linkTo('studio', first.views)
    rerender({ session: second.session })
    const again = await second.remote.view('thread')
    expect(again.after).toEqual({ run: 'run-1', seq: 0 })
    expect(texts()).toEqual(['Hello'])
    act(() => again.send({ type: 'thread.message', data: { threadId: 't1', message: message('m2', 'assistant', 'Hi', 2_000) } }))
    await waitFor(() => expect(texts()).toEqual(['Hello', 'Hi']))
    expect(result.current.display.live).toBeUndefined()

    rerender({ session: linkTo('laptop').session })
    await waitFor(() => expect(result.current.items).toEqual([]))
    expect(result.current.loading).toBe(true)
  })
})
