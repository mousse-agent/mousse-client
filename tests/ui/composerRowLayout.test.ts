// The one-row composer with words in it, in Chromium with the app's styles: at phone width the microphone stays beside
// Send, and emoji, attach (where offered), the microphone and Send each show in full, a whole touch target, apart from
// each other and from the text. Locally it runs when Playwright's Chromium is installed
// (`npx playwright install chromium`); CI installs it.
import { existsSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { chromium, type Browser, type Page } from 'playwright'
import { createServer, type ViteDevServer } from 'vite'

const ready = existsSync(chromium.executablePath()) || !!process.env.CI

/** Each control of the row: its size, whether it shows in full and on top, and whether any two overlap. */
function row(page: Page) {
  return page.evaluate(() => {
    const form = document.querySelector<HTMLFormElement>('form.m-composer')!
    const named = (label: string) => form.querySelector<HTMLElement>(`[aria-label="${label}"]`)
    const box = form.querySelector<HTMLTextAreaElement>('textarea')!
    const shown = (element: HTMLElement) => {
      const rect = element.getBoundingClientRect()
      const inside = rect.left >= 0 && rect.top >= 0 && rect.right <= window.innerWidth && rect.bottom <= window.innerHeight
      // Nothing else is drawn over it: points across it, clear of the rounded corners, hit it.
      const points = [0.3, 0.5, 0.7].flatMap((x) => [0.3, 0.5, 0.7].map((y) => [rect.left + rect.width * x, rect.top + rect.height * y] as const))
      return inside && points.every(([x, y]) => { const hit = document.elementFromPoint(x, y); return !!hit && (hit === element || element.contains(hit)) })
    }
    const labels = ['Emoji', 'Attach files', 'Voice input', 'Send', 'Voice chat'] as const
    const controls = labels.map((label) => [label, named(label)] as const).filter(([, element]) => element)
    const rects = [...controls.map(([, element]) => element!.getBoundingClientRect()), box.getBoundingClientRect()]
    const overlaps = rects.some((a, i) => rects.some((b, j) => i < j && a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5))
    return {
      controls: Object.fromEntries(controls.map(([label, element]) => {
        const rect = element!.getBoundingClientRect()
        return [label, { shown: shown(element!), target: rect.width >= 44 && rect.height >= 44, enabled: !(element as HTMLButtonElement).disabled }]
      })),
      overlaps,
      textWidth: Math.round(box.getBoundingClientRect().width),
      pageScrolls: document.documentElement.scrollWidth > window.innerWidth,
    }
  })
}

describe.skipIf(!ready)('the one-row composer with words in it', () => {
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

  it.each([[360, false], [360, true], [320, false], [320, true]])('at %i px (attach: %s) keeps the microphone and Send whole, apart, beside the text', async (width, attach) => {
    const page = await browser.newPage({ viewport: { width, height: 640 } })
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.goto(new URL(`tests/fixtures/composerRow/index.html${attach ? '?attach' : ''}`, server.resolvedUrls!.local[0]).href)
    await page.getByRole('button', { name: 'Send' }).waitFor({ timeout: 60_000 }).catch((error) => { throw new Error(`${error}\n${errors.join('\n')}`) })
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => setTimeout(done, 50))))
    const whole = { shown: true, target: true, enabled: true }
    const result = await row(page)
    expect(result.controls).toEqual({ Emoji: whole, ...(attach ? { 'Attach files': whole } : {}), 'Voice input': whole, Send: whole })
    expect(result.overlaps).toBe(false)
    expect(result.pageScrolls).toBe(false)
    // The text keeps room for a few words beside the buttons.
    expect(result.textWidth).toBeGreaterThanOrEqual(100)
    expect(errors).toEqual([])
    await page.close()
  }, 90_000)
})
