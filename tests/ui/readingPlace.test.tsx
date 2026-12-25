import { afterEach, describe, expect, it, vi } from 'vitest'
import { topRow } from '../../src/ui/lib/readingPlace'

afterEach(() => { document.body.innerHTML = '' })

describe('the message the reader sees at the top', () => {
  it('is never one of a turn above the view, whose rows hang out of its guessed height and are not measured', () => {
    document.body.innerHTML = '<div id="view"><div class="m-tl-turn" id="above"><p data-item-id="a"></p></div><div class="m-tl-turn" id="seen"><p data-item-id="b"></p></div></div>'
    const place = (selector: string, top: number, bottom: number) => {
      document.querySelector(selector)!.getBoundingClientRect = () => ({ top, bottom }) as DOMRect
    }
    place('#view', 100, 600)
    // Not drawn yet: 160 tall, while its reply is 1400 tall and reaches over the view.
    place('#above', -100, 60)
    const above = document.querySelector('[data-item-id="a"]')!
    above.getBoundingClientRect = vi.fn(() => ({ top: -80, bottom: 1320 }) as DOMRect)
    place('#seen', 80, 900)
    place('[data-item-id="b"]', 90, 880)
    expect(topRow(document.querySelector<HTMLElement>('#view')!)).toMatchObject({ id: 'b', at: 90 })
    expect(above.getBoundingClientRect).not.toHaveBeenCalled()
  })
})
