// The selection bar's count in Chromium, with the app's styles: at phone width, beside all six actions (one message;
// three for several), it is never cut to "1 sel…". Locally it runs when Playwright's Chromium is installed (`npx playwright install chromium`); CI installs it.
import { existsSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { chromium, type Browser, type Page } from 'playwright'
import { createServer, type ViteDevServer } from 'vite'

const ready = existsSync(chromium.executablePath()) || !!process.env.CI

/** What the bar's title shows: the words or the count alone, and whether what shows is cut. */
function title(page: Page) {
  return page.evaluate(() => {
    const title = document.querySelector<HTMLElement>('.m-selection-bar__title')!
    const words = title.querySelector<HTMLElement>('.m-selection-bar__words')!
    const count = title.querySelector<HTMLElement>('.m-selection-bar__count')!
    const visible = (element: HTMLElement) => element.getBoundingClientRect().width > 1
    return {
      words: visible(words),
      count: visible(count),
      cut: title.scrollWidth > title.clientWidth + 0.5,
      // What a screen reader hears: the words, once; the visible number is hidden from it.
      read: words.textContent,
      shown: count.textContent,
      countHidden: count.getAttribute('aria-hidden'),
      live: title.getAttribute('aria-live'),
      actions: document.querySelectorAll('.m-selection-bar button').length,
    }
  })
}

describe.skipIf(!ready)('the selection bar', () => {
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

  it.each([[1, '1 selected', 360], [12, '12 selected', 360], [12, '12 selected', 320]])('shows %i selected uncut at phone width, and the words where there is room', async (count, words, width) => {
    const page = await browser.newPage({ viewport: { width, height: 640 } })
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.goto(new URL(`tests/fixtures/selectionBar/index.html?count=${count}`, server.resolvedUrls!.local[0]).href)
    await page.getByRole('toolbar', { name: 'Selected messages' }).waitFor({ timeout: 60_000 }).catch((error) => { throw new Error(`${error}\n${errors.join('\n')}`) })
    const a11y = { read: words, shown: String(count), countHidden: 'true', live: 'polite', actions: count === 1 ? 6 : 3 }
    expect(await title(page)).toEqual({ words: false, count: true, cut: false, ...a11y })
    await page.setViewportSize({ width: 600, height: 640 })
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => setTimeout(done, 50))))
    expect(await title(page)).toEqual({ words: true, count: false, cut: false, ...a11y })
    await page.close()
  }, 90_000)
})
