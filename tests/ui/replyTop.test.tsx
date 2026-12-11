import { afterEach, describe, expect, it, vi } from 'vitest'
import { REPLY_GAP, replyTop } from '../../src/ui/lib/replyTop'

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

  it('leaves a reply that is not drawn yet to the end', () => {
    const { scroller, reply } = view({ top: 2500, height: 4000, at: 3000, tall: 0 })
    expect(replyTop(scroller, reply)).toBeUndefined()
  })
})
