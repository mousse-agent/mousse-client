// A bot's row in Chromium with the app's styles: the message has the row's whole width, the computer a line of its own
// under it, and Offline is never cut and stays readable. Locally it runs when Playwright's Chromium is installed
// (`npx playwright install chromium`); CI installs it.
import { existsSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { chromium, type Browser } from 'playwright'
import { createServer, type ViteDevServer } from 'vite'

const ready = existsSync(chromium.executablePath()) || !!process.env.CI

describe.skipIf(!ready)('a bot’s row with its computer', () => {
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

  async function measure(width: number, theme: 'light' | 'dark') {
    const page = await browser.newPage({ viewport: { width, height: 640 }, reducedMotion: 'reduce' })
    await page.goto(new URL(`tests/fixtures/botRow/index.html?${theme}`, server.resolvedUrls!.local[0]).href)
    await page.locator('.bot-list-row').nth(3).waitFor({ timeout: 60_000 })
    const seen = await page.evaluate(() => {
      const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
      /** The colour these paint over each other, the last on top. */
      const painted = (...colours: string[]) => {
        for (const colour of ['#fff', ...colours]) { canvas.fillStyle = colour; canvas.fillRect(0, 0, 1, 1) }
        return [...canvas.getImageData(0, 0, 1, 1).data].slice(0, 3)
      }
      const light = (rgb: number[]) => rgb.map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i]!, 0)
      const under = getComputedStyle(document.querySelector('#root > div')!).backgroundColor
      const rows = Object.fromEntries([...document.querySelectorAll<HTMLElement>('.bot-list-row')].map((row, index) => {
        const part = (name: string) => row.querySelector<HTMLElement>(name)
        const box = (name: string) => part(name)!.getBoundingClientRect()
        const [text, said, computer, name] = ['.m-chat-row__text', '.bot-row-state', '.bot-row-computer', '.bot-row-computer__name'].map(box) as [DOMRect, DOMRect, DOMRect, DOMRect]
        const offline = part('.bot-row-computer__offline')
        const mark = offline?.getBoundingClientRect()
        const back = painted(under, getComputedStyle(row).backgroundColor)
        const [high, low] = offline ? [light(back), light(painted(under, getComputedStyle(row).backgroundColor, getComputedStyle(offline).color))].sort((a, b) => b - a) : [1, 0]
        return [['short', 'long', 'offline', 'open'][index]!, {
          wholeWidth: said.left === text.left && said.right === text.right,
          under: computer.top >= said.bottom,
          inside: text.top >= row.getBoundingClientRect().top && text.bottom <= row.getBoundingClientRect().bottom,
          nameCut: part('.bot-row-computer__name')!.scrollWidth > part('.bot-row-computer__name')!.clientWidth,
          offline: mark ? mark.left >= name.right && mark.right <= text.right + 0.5 && offline!.scrollWidth <= offline!.clientWidth : undefined,
          readable: offline ? (high! + 0.05) / (low! + 0.05) >= 4.5 : undefined,
        }]
      }))
      return { rows, sideways: document.documentElement.scrollWidth > innerWidth }
    })
    await page.close()
    return seen
  }

  it.each([320, 360, 412])('gives the message the whole width and keeps Offline in sight at %i px', async (width) => {
    const row = { wholeWidth: true, under: true, inside: true, nameCut: false, offline: undefined, readable: undefined }
    const rows = { short: row, long: { ...row, nameCut: true }, offline: { ...row, nameCut: true, offline: true, readable: true }, open: { ...row, offline: true, readable: true } }
    const [dark, light] = await Promise.all([measure(width, 'dark'), measure(width, 'light')])
    expect(dark).toEqual({ rows, sideways: false })
    expect(light).toEqual({ rows, sideways: false })
  }, 90_000)
})
