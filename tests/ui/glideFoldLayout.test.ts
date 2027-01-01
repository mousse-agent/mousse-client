// A fold in a conversation (GlideFold.tsx), in Chromium: it opens, closes and turns round with nothing jumping, lays the
// page out once, and plays only what the compositor runs by itself, so a 120 Hz screen keeps its pace. Locally it runs
// when Playwright's Chromium is installed (`npx playwright install chromium`); CI installs it.
import { existsSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { chromium, type Browser, type Page } from 'playwright'
import { createServer, type ViteDevServer } from 'vite'

const ready = existsSync(chromium.executablePath()) || !!process.env.CI

interface Held extends Window { held: Animation[]; kept: Array<[Element, number]> }

/** Taps the fold of message `index` and stops what plays at its first frame. How far anything on screen jumped by then. */
async function tap(page: Page, index: number, button = 'button') {
  return page.evaluate(async ({ index, button }) => {
    const view = window as unknown as Held
    const seen = () => [...document.querySelectorAll('article > p, article > button, article > time')].map((element): [Element, number] => [element, element.getBoundingClientRect().top])
    const before = seen().filter(([, top]) => top > -20 && top < 700)
    view.held = []
    document.querySelectorAll('article')[index]!.querySelector<HTMLElement>(button)!.click()
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
    return Math.max(...before.map(([element, top]) => Math.abs(element.getBoundingClientRect().top - top)))
  }, { index, button })
}
/** How much (px) of an element of message 11 shows, and where its top is, past every box around it that clips. */
const showing = (page: Page, name: string) => page.evaluate((name) => {
  const element = document.querySelectorAll('article')[11]!.querySelector(name)!
  let { top, bottom } = element.getBoundingClientRect()
  const at = Math.round(top)
  for (let box = element.parentElement; box; box = box.parentElement) {
    if (getComputedStyle(box).overflowY === 'visible') continue
    const edge = box.getBoundingClientRect()
    top = Math.max(top, edge.top)
    bottom = Math.min(bottom, edge.bottom)
  }
  return { at, height: Math.round(Math.max(0, bottom - top)) }
}, name)
/** Puts what plays at `ms`. */
const at = (page: Page, ms: number) => page.evaluate((ms) => { for (const animation of (window as unknown as Held).held) animation.currentTime = ms }, ms)
/** Lets it end. How far anything moved from its last frame. */
async function finish(page: Page) {
  await at(page, 199.99)
  return page.evaluate(async () => {
    const seen = () => [...document.querySelectorAll('article > *:not(.m-glide)')].map((element) => element.getBoundingClientRect().top)
    const before = seen()
    for (const animation of (window as unknown as Held).held) animation.finish()
    await new Promise((done) => setTimeout(done, 80))
    return Math.max(...seen().map((top, index) => Math.abs(top - before[index]!)))
  })
}
const state = (page: Page) => page.evaluate(() => {
  const scroller = document.querySelector('.m-thread__scroll')!
  return { rows: document.querySelectorAll('.row').length, fromEnd: Math.round(scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight), playing: document.getAnimations().length }
})

describe.skipIf(!ready)('a fold in a conversation', () => {
  let server: ViteDevServer
  let browser: Browser
  beforeAll(async () => {
    server = await createServer({ logLevel: 'error', server: { port: 0, strictPort: false } })
    await server.listen()
    browser = await chromium.launch()
  }, 60_000)
  afterAll(async () => {
    await browser?.close()
    await server?.close()
  }, 60_000)

  async function open(query = '', reducedMotion: 'reduce' | 'no-preference' = 'no-preference') {
    const page = await browser.newPage({ viewport: { width: 390, height: 800 }, reducedMotion })
    await page.addInitScript(() => {
      const view = window as unknown as Held
      view.held = []
      const animate = Element.prototype.animate
      Element.prototype.animate = function (...given) {
        const animation = animate.apply(this, given)
        animation.pause()
        animation.currentTime = 0
        view.held.push(animation)
        return animation
      }
    })
    await page.goto(new URL(`tests/fixtures/glideFold/index.html${query}`, server.resolvedUrls!.local[0]).href)
    await page.locator('article').nth(query === '?short' ? 7 : 11).waitFor({ timeout: 60_000 })
    return page
  }

  it('at the end of the view it follows, opens, turns round and closes with no jump, and the view stays at the end', async () => {
    const page = await open()
    expect(await tap(page, 11)).toBeLessThan(1)
    expect(await page.evaluate(() => [...new Set((window as unknown as Held).held.flatMap((animation) => (animation.effect as KeyframeEffect).getKeyframes().flatMap((frame) => Object.keys(frame))))].filter((name) => !['offset', 'computedOffset', 'easing', 'composite'].includes(name)).sort())).toEqual(['opacity', 'transform'])
    expect(await finish(page)).toBeLessThan(1)
    expect(await state(page)).toEqual({ rows: 4, fromEnd: 0, playing: 0 })
    expect(await tap(page, 11)).toBeLessThan(1)
    await at(page, 60)
    expect(await tap(page, 11)).toBeLessThan(1)
    await at(page, 60)
    expect(await tap(page, 11)).toBeLessThan(1)
    expect(await finish(page)).toBeLessThan(1)
    expect(await state(page)).toEqual({ rows: 0, fromEnd: 0, playing: 0 })
    await page.close()
  }, 60_000)

  it.each([
    { view: 'one that scrolls', search: '', index: 11, opening: 10, closing: 10 },
    // Folded, this one has room to spare: what is added then moves nothing.
    { view: 'one that scrolls only while it is open', search: '?short', index: 7, opening: 10, closing: 0 }
  ])('goes on without a jump when the conversation grows meanwhile: $view', async ({ search, index, opening, closing }) => {
    const page = await open(search)
    const grow = () => page.evaluate(async () => {
      const [line, last] = ['button', 'time'].map((name) => [...document.querySelectorAll<HTMLElement>(`article > ${name}`)].at(-1)!)
      const before = line!.getBoundingClientRect().top
      last!.style.height = `${last!.offsetHeight + 10}px`
      await new Promise((done) => setTimeout(done, 80))
      return Math.round(before - line!.getBoundingClientRect().top)
    })
    const scrolls = () => page.evaluate(() => { const view = document.querySelector('.m-thread__scroll')!; return view.scrollHeight > view.clientHeight })
    expect(await scrolls()).toBe(!search)
    for (const moved of [opening, closing]) {
      await tap(page, index)
      await at(page, 40)
      expect(await grow()).toBe(moved)
      expect(await finish(page)).toBeLessThan(1)
      expect(await state(page)).toMatchObject({ fromEnd: 0 })
      expect(await scrolls()).toBe(moved > 0)
    }
    await page.close()
  }, 60_000)

  it('in the middle, moves only what stands below it', async () => {
    const page = await open()
    await page.evaluate(() => {
      const scroller = document.querySelector('.m-thread__scroll')!
      scroller.dispatchEvent(new WheelEvent('wheel', { deltaY: -10 }))
      scroller.scrollTop = 0
    })
    const top = () => page.evaluate(() => document.querySelectorAll('article')[2]!.querySelector('button')!.getBoundingClientRect().top)
    const before = await top()
    expect(await tap(page, 2)).toBeLessThan(1)
    await at(page, 100)
    expect(await top()).toBe(before)
    expect(await finish(page)).toBeLessThan(1)
    expect(await tap(page, 2)).toBeLessThan(1)
    expect(await finish(page)).toBeLessThan(1)
    expect(await state(page)).toMatchObject({ rows: 0, playing: 0 })
    await page.close()
  }, 60_000)

  it('one inside another folds away in sight: the outer one does not cut it, nor what stands below it, at its new edge', async () => {
    const page = await open()
    for (const button of ['button', '.inner']) {
      await tap(page, 11, button)
      await finish(page)
    }
    const step = await showing(page, '.step')
    const last = await showing(page, '.last')
    expect([step.height, last.height]).toEqual([120, 30])
    expect(await tap(page, 11, '.inner')).toBeLessThan(1)
    expect([await showing(page, '.step'), await showing(page, '.last')]).toEqual([step, last])
    await at(page, 80)
    expect((await showing(page, '.last')).height).toBe(30)
    const half = (await showing(page, '.step')).height
    expect(half).toBeGreaterThan(0)
    expect(half).toBeLessThan(120)
    await finish(page)
    expect(await page.locator('.step').count()).toBe(0)
    expect(await state(page)).toEqual({ rows: 4, fromEnd: 0, playing: 0 })
    // Two that change at once: nothing jumps, and both end shut.
    await tap(page, 10)
    await finish(page)
    await page.evaluate(() => { (window as unknown as Held).held = []; for (const index of [10, 11]) document.querySelectorAll('article')[index]!.querySelector('button')!.click() })
    await finish(page)
    expect(await state(page)).toEqual({ rows: 0, fromEnd: 0, playing: 0 })
    await page.close()
  }, 60_000)

  it.each(['no-preference', 'reduce'] as const)('one taller than the view keeps what was pressed in sight (motion: %s)', async (motion) => {
    const page = await open('?tall', motion)
    await tap(page, 11)
    await finish(page)
    const top = await page.evaluate(() => document.querySelectorAll('article')[11]!.querySelector('button')!.getBoundingClientRect().top)
    expect(top).toBeGreaterThanOrEqual(80)
    expect(top).toBeLessThan(160)
    await tap(page, 11)
    await finish(page)
    expect(await state(page)).toEqual({ rows: 0, fromEnd: 0, playing: 0 })
    await page.close()
  }, 60_000)
})
