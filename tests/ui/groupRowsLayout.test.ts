// Who reacted to a message, and one's own devices in a Group, in Chromium with the app's styles: with one person who has
// eight emoji, with thirty people, with a long name, and with a device about to be revoked, on the narrowest phone too.
// Locally it runs when Playwright's Chromium is installed (`npx playwright install chromium`); CI installs it.
import { existsSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { chromium, type Browser, type Page } from 'playwright'
import { createServer, type ViteDevServer } from 'vite'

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
})
