// The pairing screen's layout in Chromium, with the app's styles and its live visible-area hook: the window is
// resized as Android resizes the app when the keyboard opens, changes height, or the phone turns. Locally it runs
// when Playwright's Chromium is installed (`npx playwright install chromium`); CI installs it, so there it always runs.
import { existsSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { chromium, type Browser, type Page } from 'playwright'
import { createServer, type ViteDevServer } from 'vite'

const ready = existsSync(chromium.executablePath()) || !!process.env.CI

/**
 * Where Pair and the focused field are, and whether each shows in full, on top, without covering the other, within
 * the visible height (the window's, unless only the visual viewport shrank, as on iOS).
 */
function layout(page: Page, visible?: number) {
  return page.evaluate((visible) => {
    const pair = [...document.querySelectorAll('button')].find((button) => button.textContent === 'Pair')!
    const field = document.activeElement as HTMLElement
    const shown = (element: Element) => {
      const box = element.getBoundingClientRect()
      const inside = box.top >= 0 && box.left >= 0 && box.bottom <= (visible ?? window.innerHeight) && box.right <= window.innerWidth
      // Nothing else is drawn over it: points near its top and bottom edges (clear of the rounded corners) hit it.
      const xs = [box.left + box.width * 0.2, box.left + box.width / 2, box.right - box.width * 0.2]
      const ys = [box.top + 3, box.top + box.height / 2, box.bottom - 3]
      const points = xs.flatMap((x) => ys.map((y) => [x, y] as const))
      const onTop = points.every(([x, y]) => { const hit = document.elementFromPoint(x, y); return !!hit && (hit === element || element.contains(hit)) })
      return inside && onTop
    }
    const a = pair.getBoundingClientRect()
    const b = field.getBoundingClientRect()
    const apart = a.bottom <= b.top || b.bottom <= a.top || a.right <= b.left || b.right <= a.left
    return { field: field.getAttribute('aria-label'), pairShown: shown(pair), fieldShown: shown(field), apart }
  }, visible)
}

/** Resize as Android does and let the app follow: the hook's frame, then the scroll area's resize. */
async function resize(page: Page, width: number, height: number) {
  await page.setViewportSize({ width, height })
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 50)))))
}

async function focus(page: Page, label: string) {
  await page.focus(`[aria-label="${label}"]`)
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => setTimeout(done, 50))))
}

describe.skipIf(!ready)('the pairing screen with the keyboard up', () => {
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
  })

  it('keeps Pair and the field typed in fully on screen, apart, as the visible area shrinks and the phone turns', async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 600 } })
    await page.goto(new URL('tests/fixtures/pairKeyboard/index.html', server.resolvedUrls!.local[0]).href)
    await page.getByRole('button', { name: 'Pair with IP' }).click()
    await focus(page, 'Host or IP')
    await page.keyboard.type('192.168.1.20')
    const good = (field: string) => ({ field, pairShown: true, fieldShown: true, apart: true })

    // The keyboard opens, then grows (another keyboard, a suggestion strip).
    await resize(page, 390, 350)
    expect(await layout(page)).toEqual(good('Host or IP'))
    await resize(page, 390, 300)
    expect(await layout(page)).toEqual(good('Host or IP'))
    // The phone turns with the keyboard up: a width the app has never seen, 170 px left above the keyboard.
    await resize(page, 800, 170)
    expect(await layout(page)).toEqual(good('Host or IP'))
    // A taller keyboard when turned, as Android's own: 150 px left.
    await resize(page, 800, 150)
    expect(await layout(page)).toEqual(good('Host or IP'))
    // Down to the code and back up to the host, still turned.
    await focus(page, 'IP pairing code')
    expect(await layout(page)).toEqual(good('IP pairing code'))
    await focus(page, 'Host or IP')
    expect(await layout(page)).toEqual(good('Host or IP'))
    // Turned back with the code field in use.
    await focus(page, 'IP pairing code')
    await resize(page, 390, 300)
    expect(await layout(page)).toEqual(good('IP pairing code'))
    await page.close()
  }, 60_000)

  /** The 6-digit code step, from a pasted link that asks for it, with the code field focused. */
  async function codeStep(page: Page) {
    await page.goto(new URL('tests/fixtures/pairKeyboard/index.html', server.resolvedUrls!.local[0]).href)
    await page.getByRole('button', { name: 'Paste link' }).click()
    await focus(page, 'Pairing link')
    await page.keyboard.type('mousse://pair#code')
    await page.getByRole('button', { name: 'Continue' }).click()
    await page.getByLabel('Pairing code').waitFor()
    await focus(page, 'Pairing code')
  }

  it('keeps the 6-digit code field and Pair on screen when the page shrinks, turned', async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 600 } })
    await codeStep(page)
    const good = { field: 'Pairing code', pairShown: true, fieldShown: true, apart: true }
    await resize(page, 390, 350)
    expect(await layout(page)).toEqual(good)
    await resize(page, 800, 170)
    expect(await layout(page)).toEqual(good)
    await resize(page, 800, 150)
    expect(await layout(page)).toEqual(good)
    await page.close()
  }, 60_000)

  it('keeps them on screen when only the visual viewport shrinks, as on iOS', async () => {
    const page = await browser.newPage({ viewport: { width: 800, height: 400 } })
    // iOS keeps the page's height under the keyboard and shrinks only the visual viewport.
    await page.addInitScript(() => {
      const viewport = Object.assign(new EventTarget(), { width: innerWidth, height: innerHeight, offsetTop: 0, offsetLeft: 0, pageTop: 0, pageLeft: 0, scale: 1 })
      Object.defineProperty(window, 'visualViewport', { value: viewport, configurable: true })
      Object.assign(window, { showOnly: (height: number) => { viewport.height = height; viewport.dispatchEvent(new Event('resize')) } })
    })
    await codeStep(page)
    const good = { field: 'Pairing code', pairShown: true, fieldShown: true, apart: true }
    for (const height of [170, 150]) {
      await page.evaluate((height) => (window as unknown as { showOnly(h: number): void }).showOnly(height), height)
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 50)))))
      expect(await layout(page, height)).toEqual(good)
      // Hittable: a tap on the field lands on it.
      const box = (await page.getByLabel('Pairing code').boundingBox())!
      expect(await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.getAttribute('aria-label'), [box.x + box.width / 2, box.y + box.height / 2])).toBe('Pairing code')
    }
    await page.close()
  }, 60_000)

  it('hides Open Groups only while a field is being typed in, not when a button is tapped', async () => {
    const context = await browser.newContext({ viewport: { width: 390, height: 600 }, hasTouch: true, isMobile: true })
    const page = await context.newPage()
    await page.goto(new URL('tests/fixtures/pairKeyboard/index.html', server.resolvedUrls!.local[0]).href)
    const groups = page.getByRole('button', { name: 'Open Groups' })
    await page.getByRole('button', { name: 'Paste link' }).tap()
    await expect.poll(() => groups.isVisible()).toBe(true)
    await page.getByLabel('Pairing link').tap()
    await expect.poll(() => groups.isVisible()).toBe(false)
    await page.getByRole('button', { name: 'Pair with IP' }).tap()
    await expect.poll(() => groups.isVisible()).toBe(true)
    await context.close()
  }, 60_000)
})
