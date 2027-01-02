import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { REPLY_GAP, replyTop } from '../../src/ui/lib/replyTop'
import { useFollowEnd, type NewestRow } from '../../src/ui/hooks/useFollowEnd'

/** A view 500 tall at `top` over `height` of content, its header 60 tall, holding a reply at `at` that is `tall`. */
function view(options: { top: number; height: number; at: number; tall: number }) {
  const scroller = document.createElement('div')
  Object.defineProperty(scroller, 'scrollHeight', { value: options.height })
  Object.defineProperty(scroller, 'clientHeight', { value: 500 })
  Object.defineProperty(scroller, 'scrollTop', { value: options.top })
  const reply = scroller.appendChild(document.createElement('article'))
  reply.getBoundingClientRect = () => ({ top: options.at - options.top, height: options.tall }) as DOMRect
  vi.spyOn(window, 'getComputedStyle').mockImplementation(() => ({ scrollPaddingTop: '60px' }) as CSSStyleDeclaration)
  return { scroller, reply }
}

describe('where a view goes to show a new reply', () => {
  afterEach(() => vi.restoreAllMocks())

  it('puts the top of a reply taller than the view just under the header', () => {
    const { scroller, reply } = view({ top: 2500, height: 4000, at: 3000, tall: 1000 })
    expect(replyTop(scroller, reply)).toBe(3000 - 60 - REPLY_GAP)
  })

  it('leaves a reply that fits to the end, where it shows whole', () => {
    const { scroller, reply } = view({ top: 2500, height: 3300, at: 3000, tall: 300 })
    expect(replyTop(scroller, reply)).toBeUndefined()
  })

  it('leaves to the end a reply that overruns it by no more than the slack, which would read as the end', () => {
    const { scroller, reply } = view({ top: 2500, height: 3460, at: 3000, tall: 460 })
    expect(replyTop(scroller, reply)).toBe(3000 - 60 - REPLY_GAP)
    expect(replyTop(scroller, reply, 60)).toBeUndefined()
  })

  it('counts from where the reply and the end will be while the rows still glide to them', () => {
    // Drawn 24 px under its place, which makes the view's scroll height 24 px longer than it ends.
    const { scroller, reply } = view({ top: 2500, height: 4024, at: 3024, tall: 1000 })
    expect(replyTop(scroller, reply, 0, { end: 3500, below: 24 })).toBe(3000 - 60 - REPLY_GAP)
    expect(replyTop(scroller, reply, 0, { end: 2900, below: 24 })).toBeUndefined()
  })

  it('leaves a reply that is not drawn yet to the end', () => {
    const { scroller, reply } = view({ top: 2500, height: 4000, at: 3000, tall: 0 })
    expect(replyTop(scroller, reply)).toBeUndefined()
  })
})

describe('following the end stops on a new reply', () => {
  afterEach(() => vi.restoreAllMocks())

  /** A view 500 tall over `height` of content, with the newest row set by the test and a reply box at 3000. */
  function follow() {
    const scroller = document.createElement('div')
    const content = scroller.appendChild(document.createElement('div'))
    const state = { height: 1000, top: 0, newest: undefined as NewestRow | undefined }
    Object.defineProperty(scroller, 'scrollHeight', { get: () => state.height })
    Object.defineProperty(scroller, 'clientHeight', { value: 500 })
    Object.defineProperty(scroller, 'scrollTop', {
      get: () => state.top,
      set: (value: number) => { state.top = Math.max(0, Math.min(value, state.height - 500)) },
    })
    const reply = content.appendChild(document.createElement('article'))
    reply.getBoundingClientRect = () => ({ top: 3000 - state.top, height: state.height - 3000 }) as DOMRect
    const { result } = renderHook(() => useFollowEnd({ current: scroller }, { current: content }, () => state.newest))
    return { state, reply, result }
  }

  it('stops on the first reply of a thread sent into while empty, though the message and reply come together', () => {
    const { state, reply, result } = follow()
    act(() => result.current.toEnd())
    state.height = 4000
    state.newest = { id: 'reply-1', reply }
    act(() => result.current.land())
    expect(state.top).toBe(3000 - REPLY_GAP)
    expect(result.current.away).toBe(true)
  })

  it('does not stop on a reply of history that comes after the view starts following an empty thread', () => {
    const { state, reply, result } = follow()
    act(() => result.current.setFollowing(true))
    state.height = 4000
    state.newest = { id: 'reply-1', reply }
    act(() => result.current.land())
    expect(state.top).toBe(3500)
    expect(result.current.away).toBe(false)
  })

  it('opens another conversation at the end, though the last one set where its new replies start', () => {
    const { state, reply, result } = follow()
    state.height = 1000
    state.newest = { id: 'a-last' }
    act(() => result.current.land())
    // Another thread: its rows are not here yet, then its history comes with a tall reply at the end.
    act(() => result.current.restart())
    state.newest = undefined
    act(() => result.current.land())
    state.height = 4000
    state.newest = { id: 'b-last', reply }
    act(() => result.current.land())
    expect(state.top).toBe(3500)
    expect(result.current.away).toBe(false)
  })

  it('does not stop on a reply that was there when the view opened', () => {
    const { state, reply, result } = follow()
    state.height = 4000
    state.newest = { id: 'reply-1', reply }
    act(() => result.current.land())
    expect(state.top).toBe(3500)
    expect(result.current.away).toBe(false)
  })
})
