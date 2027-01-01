// The bar in the message box's place while a message is held, in Chromium with the app's styles: every action's name fits
// down to the narrowest phone, one row takes exactly the box's room, and writing on in the box loses no letter. Locally it
// runs when Playwright's Chromium is installed (`npx playwright install chromium`); CI installs it.
import { existsSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { chromium, type Browser, type Page } from 'playwright'
import { createServer, type ViteDevServer } from 'vite'

const ready = existsSync(chromium.executablePath()) || !!process.env.CI

describe.skipIf(!ready)('the bar for a held message', () => {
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

  async function open(query: string, width: number): Promise<Page> {
    const page = await browser.newPage({ viewport: { width, height: 640 }, reducedMotion: 'reduce' })
    await page.goto(new URL(`tests/fixtures/messageDock/index.html?${query}`, server.resolvedUrls!.local[0]).href)
    await page.getByRole('toolbar', { name: 'Selected messages' }).waitFor({ timeout: 60_000 })
    return page
  }
  const measure = (page: Page) => page.evaluate(async () => {
    // With reduced motion every change still takes 1 ms (app.css): until then the box that hides is measured in sight.
    await Promise.all(document.getAnimations().map((each) => each.finished))
    const dock = document.querySelector('.m-message-dock')!
    const parts = [...dock.querySelectorAll<HTMLElement>('button')]
    return {
      cut: [...dock.querySelectorAll<HTMLElement>('.m-message-dock__action > span, .m-message-dock__count')].filter((part) => part.scrollWidth > part.clientWidth + 0.5).map((part) => part.textContent),
      small: parts.filter((part) => part.getBoundingClientRect().width < 40 || part.getBoundingClientRect().height < 48).map((part) => part.textContent),
      outside: parts.filter((part) => part.getBoundingClientRect().left < 0 || part.getBoundingClientRect().right > innerWidth).length,
      names: [...dock.querySelectorAll('.m-message-dock__action')].map((part) => part.textContent),
      height: document.querySelector<HTMLElement>('.m-thread__composer')!.offsetHeight,
      box: getComputedStyle(document.querySelector('.m-composer-wrap')!).opacity,
    }
  })

  it.each([412, 360, 320])('has its emoji and five named actions at %i px, none cut or too small to hit', async (width) => {
    const page = await open('reacts', width)
    const names = ['Reply', 'Copy', 'Share', 'Read aloud', 'Select text']
    expect(await measure(page)).toEqual({ cut: [], small: [], outside: 0, names, height: 120, box: '0' })
    // Without emoji (a thread's message) it is as tall as the message box, so nothing in the conversation moves.
    const thread = await open('', width)
    expect(await measure(thread)).toEqual({ cut: [], small: [], outside: 0, names, height: 64, box: '0' })
    await thread.getByRole('button', { name: 'Cancel selection' }).click()
    expect(await thread.evaluate(() => document.querySelector<HTMLElement>('.m-thread__composer')!.offsetHeight)).toBe(64)
    const several = await open('count=12', width)
    expect(await measure(several)).toEqual({ cut: [], small: [], outside: 0, names: ['Copy', 'Share'], height: 64, box: '0' })
    await Promise.all([page, thread, several].map((each) => each.close()))
  }, 90_000)

  it('keeps clear of the phone’s own buttons with the box’s emoji open, and leaves a box that is dictated into in sight', async () => {
    const [emoji, dictating] = await Promise.all([open('reacts&emoji', 360), open('dictating', 360)])
    await emoji.addStyleTag({ content: ':root { --safe-bottom: 48px !important; }' })
    await expect.poll(() => emoji.evaluate(() => innerHeight - document.querySelector('.m-message-dock')!.getBoundingClientRect().bottom)).toBe(48)
    expect((await measure(dictating)).box).toBe('1')
    const apart = await dictating.evaluate(() => document.querySelector('.m-message-dock')!.getBoundingClientRect().top - document.querySelector('.m-composer-wrap')!.getBoundingClientRect().bottom)
    expect(apart).toBe(8)
    await Promise.all([emoji.close(), dictating.close()])
  }, 90_000)

  it('keeps a message in sight that was just above the message box, and moves no other', async () => {
    const page = await open('reacts', 360)
    /** Puts the message `room` px above the message box, holds it, and says how far it is above the bar and how far it moved. */
    const held = async (room: number) => {
      await page.getByRole('button', { name: 'Cancel selection' }).click()
      const before = await page.evaluate((room) => {
        const row = document.querySelector('#held')!, area = document.querySelector('.m-thread__composer')!
        document.querySelector('.m-thread__scroll')!.scrollTop += row.getBoundingClientRect().bottom + room - area.getBoundingClientRect().top
        return row.getBoundingClientRect().bottom
      }, room)
      await page.getByRole('button', { name: 'Hold' }).evaluate((button: HTMLElement) => button.click())
      await page.getByRole('toolbar', { name: 'Selected messages' }).waitFor()
      return page.evaluate((before) => {
        const bottom = document.querySelector('#held')!.getBoundingClientRect().bottom
        return { above: Math.round(document.querySelector('.m-thread__composer')!.getBoundingClientRect().top - bottom), moved: Math.round(before - bottom) }
      }, before)
    }
    expect(await held(10)).toEqual({ above: 0, moved: 46 })
    expect(await held(100)).toEqual({ above: 44, moved: 0 })
    await page.close()
  }, 90_000)

  it('brings the message box back with every letter as someone goes on writing', async () => {
    const page = await open('reacts', 360)
    const box = page.getByRole('textbox', { name: 'Message' })
    await box.focus()
    await page.getByRole('toolbar', { name: 'Selected messages' }).waitFor({ state: 'detached' })
    await page.keyboard.type('Ship')
    // Held while the box has the keyboard: it stays there, unseen, until the next letter.
    await page.getByRole('button', { name: 'Hold' }).evaluate((button: HTMLElement) => button.click())
    await page.getByRole('toolbar', { name: 'Selected messages' }).waitFor()
    expect(await box.evaluate((element) => element === document.activeElement)).toBe(true)
    await page.keyboard.type(' it')
    expect(await box.inputValue()).toBe('Ship it')
    expect(await page.getByRole('toolbar', { name: 'Selected messages' }).count()).toBe(0)
    await page.close()
  }, 90_000)
})
