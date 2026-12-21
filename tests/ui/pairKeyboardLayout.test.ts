// The pairing screen's layout in Chromium, with the app's styles and its live visible-area hook: the window is
// resized as Android resizes the app when the keyboard opens, changes height, or the phone turns. Locally it runs
// when Playwright's Chromium is installed (`npx playwright install chromium`); CI installs it, so there it always runs.
import { existsSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { chromium, type Browser, type Page } from 'playwright'
import { createServer, type ViteDevServer } from 'vite'

const ready = existsSync(chromium.executablePath()) || !!process.env.CI

/** Where Pair and the focused field are, and whether each shows in full, on top, without covering the other. */
function layout(page: Page) {
  return page.evaluate(() => {
    const pair = [...document.querySelectorAll('button')].find((button) => button.textContent === 'Pair')!
    const field = document.activeElement as HTMLElement
    const shown = (element: Element) => {
      const box = element.getBoundingClientRect()
      const inside = box.top >= 0 && box.left >= 0 && box.bottom <= window.innerHeight && box.right <= window.innerWidth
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
  })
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
})
