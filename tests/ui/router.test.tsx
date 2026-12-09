import { describe, expect, it } from 'vitest'
import { act, render } from '@testing-library/react'
import { RouterProvider, useRouter, type Route } from '../../src/ui/state/router'

function harness(initial: Route[]) {
  const seen: { router?: ReturnType<typeof useRouter> } = {}
  function Probe() {
    seen.router = useRouter()
    return null
  }
  render(<RouterProvider initial={initial}><Probe /></RouterProvider>)
  return seen
}

describe('the router', () => {
  it('unwinds a page only while the route it was for is still on top', () => {
    const linked = { host: 'github.com', nameWithOwner: 'o/r', number: 7, url: 'https://github.com/o/r/pull/7' }
    const thread: Route = { name: 'thread', nodeId: 'n', threadId: 't' }
    const opening: Route = { ...thread, panel: 'pullRequest', pullRequest: linked }
    const seen = harness([{ name: 'home' }, thread, opening])
    const isOpening = (route: Route) => route.name === 'thread' && route.pullRequest === linked
    const page = (route: Route) => route.name === 'thread' && Boolean(route.panel)
    // Another panel took its place: a late answer for the opening leaves it.
    act(() => seen.router!.replace({ ...thread, panel: 'files' }))
    act(() => seen.router!.unwindIfTop(isOpening, page))
    expect(seen.router!.route).toEqual({ ...thread, panel: 'files' })
    // The same pull request opened anew is another opening.
    act(() => seen.router!.replace({ ...thread, panel: 'pullRequest', pullRequest: { ...linked } }))
    act(() => seen.router!.unwindIfTop(isOpening, page))
    expect(seen.router!.stack).toHaveLength(3)
    // Still on top: its page closes, back to the thread.
    act(() => seen.router!.replace(opening))
    act(() => seen.router!.unwindIfTop(isOpening, page))
    expect(seen.router!.stack).toEqual([{ name: 'home' }, thread])
  })
})
