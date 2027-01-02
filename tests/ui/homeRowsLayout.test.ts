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
      return {
        threads: threads.map(read('.m-sb-avatar')),
        bots: [...document.querySelectorAll<HTMLElement>('.bot-list-row')].map(read('.bot-face')),
        sideways: document.documentElement.scrollWidth > innerWidth,
      }
    })
    await page.close()
    return seen
  }

  it.each([['dark', 320], ['dark', 360], ['dark', 412], ['light', 412], ['dark&alone', 320], ['dark&alone', 412]] as const)('are the same, part for part (%s, %i px)', async (query, width) => {
    const { threads, bots, sideways } = await measure(width, query)
    expect(threads).toHaveLength(4)
    expect(threads).toEqual(bots)
    expect(threads.map((row) => row.row.height)).toEqual(Array(4).fill(query.includes('alone') ? 72 : 75))
    expect(threads[0]!.face.slice(2)).toEqual([48, 48])
    // Each list has its four kinds of row in the same order, so a row that lost a part is seen.
    expect(threads.map((row) => !!row.offline)).toEqual([false, false, false, !query.includes('alone')])
    expect(sideways).toBe(false)
  }, 90_000)

  it.each([['dark', 320, 13], ['dark', 320, 17], ['hidden', 320, 13], ['hidden', 320, 17], ['hidden', 412, 13]] as const)('keep the project and every mark in sight where a row says the most (%s, %i px, letters of %i px)', async (query, width, letters) => {
    const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: 'reduce' })
    await page.goto(new URL(`tests/fixtures/homeRows/index.html?${query}`, server.resolvedUrls!.local[0]).href)
    await page.locator('.bot-list-row').nth(3).waitFor({ timeout: 60_000 })
    if (query === 'hidden') await page.getByRole('button', { name: /^Hidden/ }).click()
    await page.addStyleTag({ content: `.m-sb-card__detail { font-size: ${letters}px !important }` })
    await page.evaluate(() => document.fonts.ready)
    const rows = await page.locator('.m-sb-card').evaluateAll((all) => all.map((row) => {
      const text = row.querySelector('.m-chat-row__text')!.getBoundingClientRect()
      /** Each line's parts, from left to right: where one crosses the next, or the end of the line. */
      const crossed = ['.bot-row-head', '.m-sb-card__detail'].flatMap((line) => {
        const parts = [...row.querySelectorAll(`${line} > *`)].map((part) => part.getBoundingClientRect()).filter((box) => box.width > 0)
        return parts.filter((box, index) => box.right > (parts[index + 1]?.left ?? text.right) + 0.5)
      })
      const project = row.querySelector<HTMLElement>('.m-sb-card__project')!
      const end = row.querySelector<HTMLElement>('.m-sb-card__end')!
      return {
        crossed: crossed.length,
        // A few letters of a project's name at least, or all of a short one.
        project: project.clientWidth >= 48 || project.scrollWidth <= project.clientWidth,
        // What it says beside the project, and the marks at the end, each with room.
        says: [row.querySelector('.m-sb-card__now')].map((now) => now && now.clientWidth >= 48 && now.textContent)[0],
        marks: end.scrollWidth <= end.clientWidth && end.childElementCount,
      }
    }))
    await page.close()
    const hidden = query === 'hidden' ? 'Hidden until reply' : ''
    expect(rows).toEqual([['Waiting for your secret', 3], ['Working 2h', 3], ['', 0], ['', 0]].map(([says, marks]) => ({ crossed: 0, project: true, says: `${says}${hidden}` || null, marks })))
  }, 90_000)
})
