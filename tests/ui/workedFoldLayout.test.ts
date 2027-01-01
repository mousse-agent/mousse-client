// The work behind a finished turn's "Worked for" line, in Chromium: it opens and closes under the line that was tapped,
// which stays in view, and only what the compositor runs by itself plays. Locally it runs when Playwright's Chromium is
// installed (`npx playwright install chromium`); CI installs it.
import { existsSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { chromium, type Browser, type Page } from 'playwright'
import { createServer, type ViteDevServer } from 'vite'

const ready = existsSync(chromium.executablePath()) || !!process.env.CI

/** Where the last turn's line, the first row of its work and its answer stand, and how far the view is from its end. */
const places = (page: Page) => page.evaluate(() => {
  const turn = [...document.querySelectorAll('.m-tl-turn')].at(-1)!
  const scroller = document.querySelector('.m-thread__scroll')!
  const of = (element: Element | null | undefined) => element && { top: Math.round(element.getBoundingClientRect().top), bottom: Math.round(element.getBoundingClientRect().bottom) }
  const answer = [...turn.querySelectorAll('.m-tl-answer > :not(.m-glide)')].at(-1)
  return { line: of(turn.querySelector('.m-tl-work'))!, first: of(turn.querySelector('.m-tl-fold > *')), last: of(turn.querySelector('.m-tl-fold > :last-child')), answer: of(answer)!, fromEnd: Math.round(scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight) }
})
/** Taps the last turn’s line and lets it end. The properties that played. */
const tap = (page: Page) => page.evaluate(async () => {
  const played = new Set<string>()
  const animate = Element.prototype.animate
  Element.prototype.animate = function (...given) {
    for (const frame of given[0] as Keyframe[]) Object.keys(frame).forEach((name) => played.add(name))
    return animate.apply(this, given)
  }
  ;[...document.querySelectorAll<HTMLElement>('.m-tl-work__toggle')].at(-1)!.click()
  await new Promise((done) => setTimeout(done, 400))
  Element.prototype.animate = animate
  return [...played].sort()
})

describe.skipIf(!ready)('the work behind a turn’s line', () => {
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

  async function open(query = '') {
    const page = await browser.newPage({ viewport: { width: 390, height: 800 } })
    await page.goto(new URL(`tests/fixtures/workedFold/index.html${query}`, server.resolvedUrls!.local[0]).href)
    await page.locator('.m-tl-work__toggle').nth(4).waitFor({ timeout: 60_000 })
    return page
  }

  it('takes no room while it is closed, and the rows’ own gap while it is open', async () => {
    const page = await open()
    const closed = await places(page)
    expect(await tap(page)).toEqual(['opacity', 'transform'])
    const shown = await places(page)
    expect(shown.first!.top - shown.line.bottom).toBe(closed.answer.top - closed.line.bottom)
    expect(shown.answer.top - shown.last!.bottom).toBe(10)
    await tap(page)
    const again = await places(page)
    expect([again.first, again.answer.top - again.line.bottom]).toEqual([null, closed.answer.top - closed.line.bottom])
    await page.close()
  }, 60_000)

  it('on a small phone, a long tool name gives way to how many calls run beside it', async () => {
    const page = await open('?live')
    await page.setViewportSize({ width: 320, height: 700 })
    const edges = await page.evaluate(() => ['.m-tl-progress-line__label', '.m-tl-live__more', '.m-tl-live__toggle'].map((name) => {
      const { left, right } = document.querySelector(`.m-tl-live ${name}`)!.getBoundingClientRect()
      return [Math.round(left), Math.round(right)]
    }))
    const [label, more, toggle] = edges as Array<[number, number]>
    expect(label![1]).toBeGreaterThan(label![0] + 60)
    expect(label![1]).toBeLessThanOrEqual(more![0])
    expect(more![1]).toBeLessThanOrEqual(toggle![0])
    expect(toggle![1]).toBeLessThanOrEqual(320)
    await page.close()
  }, 60_000)

  it('taller than the view, opens under the line that was tapped and keeps it in view', async () => {
    const page = await open('?tall')
    expect((await places(page)).fromEnd).toBe(0)
    await tap(page)
    const shown = await places(page)
    expect(shown.line.top).toBeGreaterThanOrEqual(80)
    expect(shown.line.top).toBeLessThan(200)
    expect(shown.fromEnd).toBeGreaterThan(700)
    await tap(page)
    expect((await places(page)).line.top).toBeGreaterThanOrEqual(shown.line.top)
    await page.close()
  }, 60_000)
})
