import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { attachOverscrollStretch, MAX_STRETCH, pulseFor, RELEASE_MS, stretchFor, stretchRuns } from '../../src/ui/lib/overscroll'
import { installMatchMedia } from './helpers'

/** A list box 500 tall holding 2000 of content, scrolled to `top`, with one child that stretches. */
function list(top: number, content = 2000) {
  const box = document.createElement('div')
  box.setAttribute('data-overscroll', '')
  const child = document.createElement('div')
  const row = document.createElement('p')
  child.append(row)
  box.append(child)
  document.body.append(box)
  let scrollTop = top
  Object.defineProperty(box, 'scrollTop', { get: () => scrollTop, set: (value: number) => { scrollTop = value } })
  Object.defineProperty(box, 'clientHeight', { value: 500 })
  Object.defineProperty(box, 'scrollHeight', { value: content })
  box.getBoundingClientRect = () => ({ top: 0, bottom: 500, left: 0, right: 300, width: 300, height: 500, x: 0, y: 0 }) as DOMRect
  child.getBoundingClientRect = () => ({ top: -scrollTop, bottom: content - scrollTop, left: 0, right: 300, width: 300, height: content, x: 0, y: -scrollTop }) as DOMRect
  return { box, child, row, scrollTo: (value: number) => { scrollTop = value } }
}

let clock = 0
/** A one-finger touch at `x`, `y` (jsdom has no Touch), 16 ms after the one before. */
function touch(type: string, target: Element, x: number, y: number, lifted = false) {
  clock += 16
  const point = { identifier: 1, clientX: x, clientY: y, target }
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'touches', { value: lifted ? [] : [point] })
  Object.defineProperty(event, 'changedTouches', { value: [point] })
  target.dispatchEvent(event)
}

/** A finger dragged from `from` to `to` in steps of 10, held down. */
function drag(target: Element, from: [number, number], to: [number, number]) {
  touch('touchstart', target, ...from)
  const steps = Math.max(1, Math.ceil(Math.hypot(to[0] - from[0], to[1] - from[1]) / 10))
  for (let step = 1; step <= steps; step += 1) {
    touch('touchmove', target, from[0] + ((to[0] - from[0]) * step) / steps, from[1] + ((to[1] - from[1]) * step) / steps)
  }
}

const scaleOf = (element: HTMLElement) => Number(/scaleY\(([\d.]+)\)/.exec(element.style.transform)?.[1] ?? 1)

let played: { element: Element; frames: Keyframe[]; ms: number }[] = []
let detach: () => void = () => undefined
const attach = (platform = 'android') => { detach = attachOverscrollStretch(document, { platform, now: () => clock, frame: (run) => run() }) }

beforeEach(() => {
  installMatchMedia()
  played = []
  Object.defineProperty(HTMLElement.prototype, 'animate', {
    configurable: true,
    writable: true,
    value: function animate(this: Element, frames: Keyframe[], options: KeyframeAnimationOptions) {
      played.push({ element: this, frames, ms: Number(options.duration) })
      return { id: '', cancel: () => undefined } as unknown as Animation
    },
  })
})
afterEach(() => {
  detach()
  document.body.replaceChildren()
  delete (HTMLElement.prototype as Partial<HTMLElement>).animate
})

describe('the resistance curve', () => {
  it('starts at nothing, grows ever more slowly, and never passes the most', () => {
    expect(stretchFor(0, 500)).toBe(0)
    expect(stretchFor(-20, 500)).toBe(0)
    const steps = [25, 50, 100, 200, 400, 800, 4000].map((pull) => stretchFor(pull, 500))
    for (let index = 1; index < steps.length; index += 1) {
      expect(steps[index]!).toBeGreaterThan(steps[index - 1]!)
      expect(steps[index]!).toBeLessThan(MAX_STRETCH)
    }
    // Each further 100 px adds less than the 100 before it.
    expect(stretchFor(200, 500) - stretchFor(100, 500)).toBeLessThan(stretchFor(100, 500))
    // About two thirds of the most at a pull of 40% of the box.
    expect(stretchFor(200, 500)).toBeCloseTo(MAX_STRETCH * (1 - Math.exp(-1)), 5)
  })

  it('pulses a fling by its speed, fading as it slows, and not a slow coast', () => {
    expect(pulseFor(0.3, 0)).toBe(0)
    expect(pulseFor(2, 0)).toBeGreaterThan(pulseFor(1, 0))
    expect(pulseFor(2, 300)).toBeLessThan(pulseFor(2, 0))
    expect(pulseFor(50, 0)).toBe(MAX_STRETCH)
    expect(pulseFor(2, 5000)).toBe(0)
  })
})

describe('the stretch on Android', () => {
  it('starts only at the edge the finger pulls past, pinned at that edge', () => {
    attach()
    const middle = list(600)
    drag(middle.row, [100, 100], [100, 300])
    expect(middle.child.style.transform).toBe('')
    touch('touchend', middle.row, 100, 300, true)

    const top = list(0)
    // Up at the top scrolls the list; nothing stretches.
    drag(top.row, [100, 300], [100, 200])
    expect(top.child.style.transform).toBe('')
    touch('touchend', top.row, 100, 200, true)
    top.scrollTo(0)
    drag(top.row, [100, 100], [100, 300])
    expect(scaleOf(top.child)).toBeGreaterThan(1)
    expect(scaleOf(top.child)).toBeLessThan(1 + MAX_STRETCH)
    expect(top.child.style.transformOrigin).toBe('50% 0px')
    touch('touchend', top.row, 100, 300, true)

    const bottom = list(1500)
    drag(bottom.row, [100, 400], [100, 200])
    expect(scaleOf(bottom.child)).toBeGreaterThan(1)
    // The box's bottom edge, in the content's own terms: 1500 scrolled plus 500 shown.
    expect(bottom.child.style.transformOrigin).toBe('50% 2000px')
  })

  it('follows the curve from where the edge was reached, and lets the list scroll again once pulled back', () => {
    attach()
    const { child, row } = list(0)
    drag(row, [100, 100], [100, 300])
    // The pull starts at the first move that met the edge, 10 px in from the slop.
    expect(scaleOf(child)).toBeCloseTo(1 + stretchFor(190, 500), 4)
    touch('touchmove', row, 100, 100)
    expect(child.style.transform).toBe('')
  })

  it('settles back quickly once let go, from where it was', () => {
    attach()
    const { child, row } = list(0)
    drag(row, [100, 100], [100, 400])
    const reached = scaleOf(child)
    touch('touchend', row, 100, 400, true)
    expect(child.style.transform).toBe('')
    const settle = played.find((entry) => entry.element === child)!
    expect(settle.ms).toBe(RELEASE_MS)
    expect(settle.frames[0]!.transform).toBe(`scaleY(${reached})`)
    expect(settle.frames.at(-1)!.transform).toBe('scaleY(1)')
    // No overshoot: two frames, from the stretch straight to rest.
    expect(settle.frames).toHaveLength(2)
  })

  it('pulses when a fling reaches the end', () => {
    attach()
    const { box, child, row, scrollTo } = list(800)
    // A quick flick up, 40 px a frame: the list coasts on toward its bottom.
    touch('touchstart', row, 100, 400)
    for (const y of [360, 320, 280, 240, 200]) touch('touchmove', row, 100, y)
    touch('touchend', row, 100, 200, true)
    scrollTo(1500)
    box.dispatchEvent(new Event('scroll'))
    const pulse = played.find((entry) => entry.element === child)!
    expect(pulse.frames).toHaveLength(3)
    expect(Number(/scaleY\(([\d.]+)\)/.exec(String(pulse.frames[1]!.transform))![1])).toBeGreaterThan(1)
    expect(pulse.frames[0]!.transformOrigin).toBe('50% 2000px')
  })

  it('neither stretches nor pulses at a top with older messages still to come', () => {
    attach()
    const { box, child, row, scrollTo } = list(0)
    child.setAttribute('data-more-above', '')
    drag(row, [100, 100], [100, 300])
    expect(scaleOf(child)).toBe(1)
    touch('touchend', row, 100, 300, true)
    // A fling down the list that reaches its top.
    scrollTo(800)
    touch('touchstart', row, 100, 200)
    for (const y of [240, 280, 320, 360, 400]) touch('touchmove', row, 100, y)
    touch('touchend', row, 100, 400, true)
    scrollTo(0)
    box.dispatchEvent(new Event('scroll'))
    expect(played).toHaveLength(0)
    // Once nothing more is coming, the top is an end again.
    child.removeAttribute('data-more-above')
    drag(row, [100, 100], [100, 300])
    expect(scaleOf(child)).toBeGreaterThan(1)
  })

  it('leaves sideways swipes, picked text, inner scrollers and content that fits alone', () => {
    attach()
    const sideways = list(0)
    drag(sideways.row, [100, 100], [180, 110])
    touch('touchmove', sideways.row, 180, 300)
    expect(sideways.child.style.transform).toBe('')
    touch('touchend', sideways.row, 180, 300, true)

    const nested = list(0)
    Object.defineProperty(nested.row, 'scrollHeight', { value: 400 })
    Object.defineProperty(nested.row, 'clientHeight', { value: 100 })
    Object.defineProperty(nested.row, 'scrollTop', { value: 50 })
    nested.row.style.overflowY = 'auto'
    drag(nested.row, [100, 100], [100, 300])
    expect(nested.child.style.transform).toBe('')
    touch('touchend', nested.row, 100, 300, true)

    const short = list(0, 300)
    drag(short.row, [100, 100], [100, 300])
    expect(short.child.style.transform).toBe('')
  })
})

describe('where it does nothing', () => {
  it('does nothing on iOS, which bounces the lists itself, or on the web', () => {
    for (const platform of ['ios', 'web']) {
      attach(platform)
      const { child, row } = list(0)
      drag(row, [100, 100], [100, 300])
      expect(child.style.transform).toBe('')
      touch('touchend', row, 100, 300, true)
      detach()
    }
    expect(played).toEqual([])
    expect(stretchRuns('ios', false)).toBe(false)
    expect(stretchRuns('web', false)).toBe(false)
    expect(stretchRuns('android', false)).toBe(true)
  })

  it('does nothing with reduced motion', () => {
    installMatchMedia((query) => query === '(prefers-reduced-motion: reduce)')
    attach()
    const { child, row } = list(0)
    drag(row, [100, 100], [100, 300])
    expect(child.style.transform).toBe('')
    expect(stretchRuns('android')).toBe(false)
  })
})
