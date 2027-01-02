// A thread's row and a bot's row on Home in Chromium with the app's styles: the same height, picture, lines, letters,
// colours and time, whatever marks the thread carries. Locally it runs when Playwright's Chromium is installed
// (`npx playwright install chromium`); CI installs it.
import { existsSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { chromium, type Browser } from 'playwright'
import { createServer, type ViteDevServer } from 'vite'

const ready = existsSync(chromium.executablePath()) || !!process.env.CI

describe.skipIf(!ready)('the rows of Home’s Threads and Bots lists', () => {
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

  async function measure(width: number, query: string) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: 'reduce' })
    await page.goto(new URL(`tests/fixtures/homeRows/index.html?${query}`, server.resolvedUrls!.local[0]).href)
    await page.locator('.bot-list-row').nth(3).waitFor({ timeout: 60_000 })
    await page.evaluate(() => document.fonts.ready)
    const seen = await page.evaluate(() => {
      const read = (picture: string) => (row: HTMLElement) => {
        const at = row.getBoundingClientRect()
        /** Where a part is in its row, and how its letters look. `ends` leaves out how wide its own words are. */
        const part = (name: string, ends: 'left' | 'right' | 'both') => {
          const element = row.querySelector<HTMLElement>(name)
          if (!element) return null
          const box = element.getBoundingClientRect()
          const { fontSize, fontWeight, lineHeight, letterSpacing, color } = getComputedStyle(element)
          return {
            top: box.top - at.top, height: box.height,
            ...(ends === 'right' ? {} : { left: box.left - at.left }), ...(ends === 'left' ? {} : { right: at.right - box.right }),
            letters: [fontSize, fontWeight, lineHeight, letterSpacing, color].join(' '),
          }
        }
        const face = row.querySelector(picture)!.getBoundingClientRect()
        return {
          row: { left: at.left, width: at.width, height: at.height, padding: getComputedStyle(row).padding },
          face: [face.left - at.left, face.top - at.top, face.width, face.height],
          title: part('.m-chat-row__name', 'left'),
          under: part('.m-chat-row__preview', 'both'),
          time: { ...part('.bot-row-time', 'right'), says: row.querySelector('.bot-row-time')!.textContent },
          computer: part('.bot-row-computer', 'both'),
          computerName: part('.bot-row-computer__name', 'left'),
          offline: part('.bot-row-computer__offline', 'left'),
        }
      }
      const threads = [...document.querySelectorAll<HTMLElement>('.m-sb-card')]
      const inside = threads.every((row) => {
        const text = row.querySelector('.m-chat-row__text')!.getBoundingClientRect()
        return [...row.querySelectorAll('.bot-row-head > *, .m-sb-card__detail > *')].every((part) => {
          const box = part.getBoundingClientRect()
          return box.width === 0 || (box.left >= text.left - 0.5 && box.right <= text.right + 0.5)
        })
      })
      return {
        threads: threads.map(read('.m-sb-avatar')),
        bots: [...document.querySelectorAll<HTMLElement>('.bot-list-row')].map(read('.bot-face')),
        inside,
        sideways: document.documentElement.scrollWidth > innerWidth,
      }
    })
    await page.close()
    return seen
  }

  it.each([['dark', 320], ['dark', 360], ['dark', 412], ['light', 412], ['dark&alone', 320], ['dark&alone', 412]] as const)('are the same, part for part (%s, %i px)', async (query, width) => {
    const { threads, bots, inside, sideways } = await measure(width, query)
    expect(threads).toHaveLength(4)
    expect(threads).toEqual(bots)
    expect(threads.map((row) => row.row.height)).toEqual(Array(4).fill(query.includes('alone') ? 72 : 75))
    expect(threads[0]!.face.slice(2)).toEqual([48, 48])
    // Each list has its four kinds of row in the same order, so a row that lost a part is seen.
    expect(threads.map((row) => !!row.offline)).toEqual([false, false, false, !query.includes('alone')])
    // The marks, the words and the time never cross the row's text.
    expect({ inside, sideways }).toEqual({ inside: true, sideways: false })
  }, 90_000)
})
