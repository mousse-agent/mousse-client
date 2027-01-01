// Pictures among a reply's words, in Chromium with the app's styles: each stands on a line of its own in its own shape,
// and nothing moves when it arrives. Locally it runs when Playwright's Chromium is installed
// (`npx playwright install chromium`); CI installs it.
import { existsSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { chromium, type Browser, type Page } from 'playwright'
import { createServer, type ViteDevServer } from 'vite'

const ready = existsSync(chromium.executablePath()) || !!process.env.CI

/** Every picture's box, whether words are drawn beside it, and where each line of words is. */
function layout(page: Page) {
  return page.evaluate(() => {
    const words: DOMRect[] = []
    const texts = document.createTreeWalker(document.getElementById('root')!, NodeFilter.SHOW_TEXT)
    while (texts.nextNode()) {
      const range = document.createRange()
      range.selectNodeContents(texts.currentNode)
      words.push(...[...range.getClientRects()].filter((rect) => rect.width > 0))
    }
    return {
      pictures: [...document.querySelectorAll('.bot-image')].map((element) => {
        const box = element.getBoundingClientRect()
        return { width: Math.round(box.width), height: Math.round(box.height), beside: words.some((line) => line.top < box.bottom - 1 && line.bottom > box.top + 1) }
      }),
      words: words.map((line) => [Math.round(line.left), Math.round(line.top)]),
    }
  })
}

describe.skipIf(!ready)('pictures in a reply', () => {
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

  it.each([320, 390])('at %i px stand alone in their own shape, and nothing moves when they arrive', async (width) => {
    const page = await browser.newPage({ viewport: { width, height: 3000 } })
    await page.goto(new URL('tests/fixtures/replyPictures/index.html', server.resolvedUrls!.local[0]).href)
    await page.locator('.bot-image').nth(6).waitFor({ timeout: 60_000 })
    const waiting = await layout(page)
    const text = width - 32
    expect(waiting.pictures).toEqual([
      { width: text, height: text / 2, beside: false },
      { width: 120, height: 90, beside: false },
      { width: 56, height: 420, beside: false },
      { width: text, height: text / 2, beside: false },
      { width: 120, height: 90, beside: false },
      // A badge stays in its line.
      { width: 90, height: 20, beside: true },
      // Its message does not say its size.
      { width: text, height: 200, beside: false },
    ])
    await page.evaluate(() => (window as unknown as { showPictures(): void }).showPictures())
    await expect.poll(() => page.evaluate(() => [...document.querySelectorAll<HTMLImageElement>('.bot-image > img')].filter((image) => image.naturalWidth).length)).toBe(7)
    expect(await layout(page)).toEqual(waiting)
    await page.close()
  }, 90_000)

  it('leave the chat where it was once one opened large is closed', async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 500 } })
    await page.goto(new URL('tests/fixtures/replyPictures/index.html', server.resolvedUrls!.local[0]).href)
    await page.evaluate(() => (window as unknown as { showPictures(): void }).showPictures())
    const tall = page.locator('button.bot-image').nth(2)
    await tall.waitFor({ timeout: 60_000 })
    // Before it has arrived, a tap on it opens nothing.
    await expect.poll(() => tall.evaluate((picture) => picture.querySelector('img')?.naturalWidth ?? 0), { timeout: 60_000 }).toBeGreaterThan(0)
    // Only its top is in view.
    const top = () => tall.evaluate((picture) => Math.round(picture.getBoundingClientRect().top))
    await tall.evaluate((picture) => window.scrollBy(0, picture.getBoundingClientRect().top - 440))
    const before = await top()
    await page.mouse.click(40, before + 20)
    await page.getByRole('button', { name: 'Close image' }).click()
    await page.getByRole('dialog').waitFor({ state: 'detached' })
    expect(await top()).toBe(before)
    expect(await tall.evaluate((picture) => picture === document.activeElement)).toBe(true)
    await page.close()
  }, 90_000)
})
