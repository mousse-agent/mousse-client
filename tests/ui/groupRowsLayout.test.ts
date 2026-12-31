// Who reacted to a message, and one's own devices in a Group, in Chromium with the app's styles: with one person who has
// eight emoji, with thirty people, with a long name, and with a device about to be revoked, on the narrowest phone too.
// And a finger, as wide as a real one, on a message whose replies open from a line under or over its words.
// Locally it runs when Playwright's Chromium is installed (`npx playwright install chromium`); CI installs it.
import { existsSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { chromium, type Browser, type Page } from 'playwright'
import { createServer, type ViteDevServer } from 'vite'
import { LONG_PRESS_MS } from '../../src/ui/components/MessageSelection'

const ready = existsSync(chromium.executablePath()) || !!process.env.CI

describe.skipIf(!ready)('rows of a Group', () => {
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
  async function open(query: string, width: number, first: string): Promise<Page> {
    const page = await browser.newPage({ viewport: { width, height: 640 }, reducedMotion: 'reduce' })
    await page.goto(new URL(`tests/fixtures/groupRows/index.html?${query}`, server.resolvedUrls!.local[0]).href)
    await page.locator(first).first().waitFor({ timeout: 60_000 })
    return page
  }
  /** Of each person: how tall their row is, whether their emoji are under their name, and whether anything is cut or outside. */
  const reacted = (page: Page) => page.evaluate(() => [...document.querySelectorAll('.mg-reacted > li')].map((row) => {
    const [name, emoji] = [...row.querySelectorAll('div > span')].map((part) => part.getBoundingClientRect()), { left, right, height } = row.getBoundingClientRect()
    return { height, under: emoji!.top >= name!.bottom, out: [name!, emoji!].some((part) => part.left < left || part.right > right + 0.5) || left < 0 || right > innerWidth }
  }))

  it.each([412, 320])('shows thirty people a line each, and all of the eight emoji of one, at %i px', async (width) => {
    const page = await open('people=30', width, '.mg-reacted > li')
    const [first, ...others] = await reacted(page)
    expect([first!.out, first!.under, others.length]).toEqual([false, width < 400, 29])
    // On the narrowest phone a long name has no room for its emoji beside it.
    expect(others.filter(({ height, under, out }) => out || (width > 400 && (under || height !== 52)))).toEqual([])
    // The last of them can be scrolled to.
    await page.locator('.mg-reacted > li').last().scrollIntoViewIfNeeded()
    expect(await page.locator('.mg-reacted > li').last().evaluate((row) => row.getBoundingClientRect().bottom <= innerHeight)).toBe(true)
    const long = await open(`people=1&name=${'Maximiliane von Hohenfels-Lichtenstein '.repeat(2)}`, width, '.mg-reacted > li')
    expect(await reacted(long)).toEqual([{ height: expect.any(Number), under: true, out: false }])
    await Promise.all([page, long].map((each) => each.close()))
  }, 90_000)

  it.each([412, 320])('says what removing this phone means under its name, both readable, at %i px', async (width) => {
    const page = await open('', width, '.mg-row')
    await page.getByRole('button', { name: 'Revoke this device' }).click()
    const [name, means, revoke] = await page.evaluate(() => ['.mg-row .mg-name', '.mg-row > p', '.mg-row > button'].map((part) => { const { top, bottom, width: wide } = document.querySelector(part)!.getBoundingClientRect(); return { top, bottom, wide } }))
    expect([name!.bottom <= means!.top, means!.bottom <= revoke!.top, name!.bottom - name!.top < 60, means!.wide > width - 80]).toEqual([true, true, true, true])
    await page.close()
  }, 90_000)

  it('holds a message by its words and by the line that opens its replies, which only a tap on the line opens', async () => {
    const context = await browser.newContext({ viewport: { width: 360, height: 640 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' })
    const page = await context.newPage()
    await page.goto(new URL('tests/fixtures/groupRows/index.html?replies', server.resolvedUrls!.local[0]).href)
    await page.locator('.mg-replies').waitFor({ timeout: 60_000 })
    const phone = await context.newCDPSession(page)
    /** Puts a finger down and lifts it. What came of it: the messages held, and how often the replies opened. */
    async function touch(x: number, y: number, held: boolean) {
      await phone.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, radiusX: 20, radiusY: 20, force: 1 }] })
      if (held) await page.waitForTimeout(LONG_PRESS_MS + 150)
      await phone.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await page.waitForTimeout(60)
      const got = await page.evaluate(() => [[...document.querySelectorAll<HTMLElement>('.is-selected')].map((row) => row.dataset.messageId).join(), Number(document.body.dataset.opened ?? 0)])
      await page.evaluate(() => { delete document.body.dataset.opened; dispatchEvent(new Event('let-go')) })
      return got
    }
    for (const [id, line] of [['ask', '.mg-replies'], ['also', '.mg-reply-to']] as const) {
      const [words, link] = await page.evaluate(([id, line]) => ['.mg-msg__text', line!].map((part) => { const { left, top, right, bottom } = document.querySelector(`[data-message-id="${id}"] ${part}`)!.getBoundingClientRect(); return { left, top, right, bottom } }), [id, line])
      // At both ends of the words, in their middle and right of them: at their top, in the middle and at their bottom.
      const over = [words!.top + 1, (words!.top + words!.bottom) / 2, words!.bottom - 1], across = [words!.left + 4, words!.left + 45, words!.left + 90, words!.right - 30]
      for (const x of across) for (const y of over) expect([id, x, y, await touch(x, y, false)]).toEqual([id, x, y, ['', 0]])
      for (const x of across) expect([id, x, await touch(x, over[line === '.mg-replies' ? 2 : 0]!, true)]).toEqual([id, x, [id, 0]])
      const middle = (link!.top + link!.bottom) / 2
      expect(await touch(link!.left + 30, middle, true)).toEqual([id, 0])
      expect(await touch(link!.left + 30, middle, false)).toEqual(['', 1])
    }
    await context.close()
  }, 90_000)
})
