// A thread in motion, in Chromium: the page rises evenly under a reply as it is written, a message sent pops in while the
// chat glides up for it, and nothing moves under words the reader selects. Locally it runs when Playwright's Chromium is
// installed (`npx playwright install chromium`); CI installs it.
import { existsSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { chromium, type Browser, type Page } from 'playwright'
import { createServer, type ViteDevServer } from 'vite'

const ready = existsSync(chromium.executablePath()) || !!process.env.CI
const LINE = 26

interface Frame { at: number; y: number; top: number; words: number }
/** Notes, once each frame is painted, where the last earlier answer stands and how much of the reply shows. */
const watch = (page: Page) => page.evaluate(() => {
  const answer = document.querySelector('[data-item-id="a5"]')!
  const frames: Frame[] = []
  const note = () => setTimeout(() => {
    frames.push({ at: performance.now(), y: answer.getBoundingClientRect().top, top: document.querySelector('.m-thread__scroll')!.scrollTop, words: document.querySelector('[data-item-id="reply"]')?.textContent?.length ?? 0 })
    requestAnimationFrame(note)
  })
  requestAnimationFrame(note)
  Object.assign(window, { frames })
})
const framesOf = (page: Page) => page.evaluate(() => (window as unknown as { frames: Frame[] }).frames)
/** Every animation started from now on: what played on what, and for how long. */
const played = (page: Page) => page.evaluate(() => {
  const list: Array<{ on: string; props: string[]; duration: number }> = []
  const animate = Element.prototype.animate
  Element.prototype.animate = function (frames, options) {
    list.push({ on: this.className, props: Object.keys((frames as Keyframe[])[0]!), duration: (options as KeyframeAnimationOptions).duration as number })
    return animate.call(this, frames, options)
  }
  Object.assign(window, { played: list })
})
const playedOf = (page: Page) => page.evaluate(() => (window as unknown as { played: Array<{ on: string; props: string[]; duration: number }> }).played)
const fromEnd = (page: Page) => page.evaluate(() => {
  const view = document.querySelector('.m-thread__scroll')!
  return Math.round(view.scrollHeight - view.scrollTop - view.clientHeight)
})

describe.skipIf(!ready)('a thread in motion', () => {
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

  async function open(query = '') {
    const page = await browser.newPage({ viewport: { width: 390, height: 800 } })
    await page.goto(new URL(`tests/fixtures/replyMotion/index.html${query}`, server.resolvedUrls!.local[0]).href)
    await page.locator('[data-item-id="a5"]').waitFor({ timeout: 60_000 })
    await page.evaluate(() => document.fonts.ready)
    return page
  }
  /** The reply's text comes in pieces of `size` characters every `every` ms, until `length` of it is there. */
  const write = (page: Page, length: number, size = 60, every = 250) => page.evaluate(async ({ length, size, every }) => {
    const text = 'The garden notes are in one file and the harvest list is in another so both are read first. '.repeat(20).slice(0, length)
    for (let end = size; end <= length; end += size) {
      window.thread.show([{ id: 'q6', role: 'user', kind: 'message', text: 'And now?', createdAt: 1, status: 'done' }, { id: 'reply', role: 'assistant', kind: 'message', text: text.slice(0, end), createdAt: 2, status: 'streaming' }], true)
      await new Promise((done) => setTimeout(done, every))
    }
  }, { length, size, every })

  it('rises evenly with the words, not by a line at a time', async () => {
    const page = await open()
    await page.evaluate(() => window.thread.show([{ id: 'q6', role: 'user', kind: 'message', text: 'And now?', createdAt: 1, status: 'done' }], true))
    await page.waitForTimeout(300)
    await write(page, 120)
    await watch(page)
    await played(page)
    await write(page, 720)
    const frames = await framesOf(page)
    const rose = frames[0]!.y - frames.at(-1)!.y
    expect(rose).toBeGreaterThan(5 * LINE)
    // Each frame moves it a little. (A machine that is busy drops some, and the next goes further.)
    const steps = frames.slice(1).map((frame, index) => ({ px: frames[index]!.y - frame.y, ms: frame.at - frames[index]!.at })).filter(({ ms }) => ms < 40)
    expect(Math.max(...steps.map(({ px }) => px))).toBeLessThan(LINE / 3)
    expect(Math.min(...steps.map(({ px }) => px))).toBeGreaterThan(-1)
    expect(steps.filter(({ px }) => px > 0.05).length).toBeGreaterThan(steps.length / 2)
    // The compositor's alone, on the conversation, and its end is where the view stands all the while.
    const animations = await playedOf(page)
    expect(new Set(animations.flatMap(({ on, props }) => `${on} ${props}`))).toEqual(new Set(['m-tl translate']))
    await page.waitForTimeout(1_200)
    expect(await fromEnd(page)).toBe(0)
    expect(await page.evaluate(() => document.getAnimations().filter((animation) => animation.playState === 'running').length)).toBe(0)
    await page.close()
  }, 60_000)

  it('keeps the page still while words in it are selected, and goes to the end once they are let go', async () => {
    const page = await open()
    await page.evaluate(() => window.thread.show([{ id: 'q6', role: 'user', kind: 'message', text: 'And now?', createdAt: 1, status: 'done' }], true))
    await write(page, 120)
    await page.waitForTimeout(1_000)
    const place = () => page.evaluate(() => Math.round(document.querySelector('[data-item-id="a5"]')!.getBoundingClientRect().top))
    await page.evaluate(() => {
      const words = document.querySelector('[data-item-id="a5"] .m-md-p')!
      window.getSelection()!.selectAllChildren(words)
    })
    const held = await place()
    await write(page, 720, 120, 200)
    await page.waitForTimeout(900)
    expect(await place()).toBe(held)
    expect(await page.evaluate(() => window.getSelection()!.toString().trim().length)).toBeGreaterThan(100)
    expect(await fromEnd(page)).toBeGreaterThan(5 * LINE)
    await page.evaluate(() => window.getSelection()!.removeAllRanges())
    await page.waitForTimeout(400)
    expect(await fromEnd(page)).toBe(0)
    expect(await place()).toBeLessThan(held - 5 * LINE)
    await page.close()
  }, 60_000)

  const reply = (page: Page, text: string, status: 'streaming' | 'done' = 'streaming') => page.evaluate(({ text, status }) => {
    window.thread.show([{ id: 'q6', role: 'user', kind: 'message', text: 'And now?', createdAt: 1, status: 'done' }, { id: 'reply', role: 'assistant', kind: 'message', text, createdAt: 2, status }], status === 'streaming')
  }, { text, status })

  it('keeps words of the reply selected as the paragraph they are in is finished', async () => {
    const page = await open()
    await reply(page, 'Welcome')
    await page.waitForTimeout(1_000)
    await page.evaluate(() => {
      const words = document.createTreeWalker(document.querySelector('[data-item-id="reply"] .m-md-p')!, NodeFilter.SHOW_TEXT).nextNode()!
      window.getSelection()!.setBaseAndExtent(words, 0, words, 4)
    })
    const more = 'Welcome\n\nHere are several more words and they are coming along. '
    await reply(page, more)
    await page.waitForTimeout(1_200)
    await reply(page, `${more}That is all.`, 'done')
    await page.waitForTimeout(1_200)
    expect(await page.evaluate(() => document.querySelector('[data-item-id="reply"] .m-tl-assistant__text')!.textContent)).toContain('That is all.')
    expect(await page.evaluate(() => window.getSelection()!.toString())).toBe('Welc')
    await page.close()
  }, 60_000)

  it('stops where it is while it rises as words are selected, and goes on once they are let go', async () => {
    const page = await open()
    await page.evaluate(() => window.thread.show([{ id: 'q6', role: 'user', kind: 'message', text: 'And now?', createdAt: 1, status: 'done' }], true))
    await page.waitForTimeout(300)
    // Words are selected once it has started to rise by a line, and a moment later so much as the view does not move.
    const rising = page.evaluate(async () => {
      const top = () => document.querySelector('[data-item-id="a5"]')!.getBoundingClientRect().top
      const drawn = () => new Promise((done) => requestAnimationFrame(() => setTimeout(done)))
      let left = 0
      while (left < 15) {
        await drawn()
        left = document.querySelector('.m-tl')!.getAnimations().length ? new DOMMatrix(getComputedStyle(document.querySelector('.m-tl')!).transform).f + parseFloat(getComputedStyle(document.querySelector('.m-tl')!).translate.split(' ')[1] ?? '0') : 0
      }
      const before = top()
      window.getSelection()!.selectAllChildren(document.querySelector('[data-item-id="a5"] .m-md-p')!)
      await drawn()
      await drawn()
      const tops: number[] = []
      for (const until = performance.now() + 900; performance.now() < until;) { await drawn(); tops.push(top()) }
      return { left, before, highest: Math.min(...tops), lowest: Math.max(...tops) }
    })
    await write(page, 120, 30, 120)
    const { left, before, highest, lowest } = await rising
    expect(lowest - highest).toBeLessThan(0.1)
    // Not where it was going, and not back where it came from.
    expect(before - highest).toBeLessThan(left / 2)
    expect(lowest - before).toBeLessThan(1)
    expect(await page.evaluate(() => window.getSelection()!.toString().length)).toBeGreaterThan(100)
    await watch(page)
    await page.evaluate(() => window.getSelection()!.removeAllRanges())
    await page.waitForTimeout(1_200)
    const frames = await framesOf(page)
    expect(lowest - frames.at(-1)!.y).toBeGreaterThan(left / 3)
    expect(frames[0]!.y).toBeLessThan(lowest + 1)
    expect(await fromEnd(page)).toBe(0)
    expect(await page.evaluate(() => document.querySelector('.m-tl')!.getAnimations().length)).toBe(0)
    await page.close()
  }, 60_000)

  it('never cuts a character in two as the mark around its words closes', async () => {
    const page = await open()
    await reply(page, '**ab')
    await page.waitForTimeout(1_000)
    await reply(page, '**abc\u{1F600}** ', 'done')
    await page.waitForTimeout(1_200)
    const pieces = await page.evaluate(() => {
      const words = document.createTreeWalker(document.querySelector('[data-item-id="reply"] .m-md-p')!, NodeFilter.SHOW_TEXT)
      const list: string[] = []
      while (words.nextNode()) list.push((words.currentNode as Text).data)
      return list
    })
    expect(pieces.join('').trim()).toBe('abc\u{1F600}')
    expect(pieces.filter((piece) => /^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/.test(piece))).toEqual([])
    await page.close()
  }, 60_000)

  it('pops a message in as it is sent, and the copy that takes its place goes on from there', async () => {
    const page = await open()
    await watch(page)
    await played(page)
    await page.waitForTimeout(100)
    const start = (await framesOf(page)).at(-1)!.y
    const at = await page.evaluate(async () => {
      const message = { role: 'user' as const, kind: 'message' as const, text: 'Water the beans first, please', createdAt: Date.now(), status: 'done' as const }
      window.thread.show([{ ...message, id: 'pending:send:k1' }], true)
      await new Promise((done) => setTimeout(done, 90))
      const sent = [...document.querySelectorAll('.m-tl-user__message')].at(-1)!
      window.thread.show([{ ...message, id: 'q6' }], true)
      await new Promise((done) => requestAnimationFrame(done))
      const copy = [...document.querySelectorAll('.m-tl-user__message')].at(-1)!
      return { replaced: sent !== copy, times: copy.getAnimations().map(({ currentTime }) => Number(currentTime)) }
    })
    expect(at.replaced).toBe(true)
    // It goes on from where the first one was: no second pop, no flash.
    expect(Math.min(...at.times)).toBeGreaterThan(60)
    await page.waitForTimeout(600)
    const animations = await playedOf(page)
    expect(animations.filter(({ on }) => on === 'm-tl')).toEqual([{ on: 'm-tl', props: ['translate'], duration: 180 }])
    expect(animations.filter(({ on }) => on.includes('m-tl-user__message')).map(({ props }) => props)).toEqual([['transform', 'transformOrigin'], ['opacity'], ['transform', 'transformOrigin'], ['opacity']])
    const frames = (await framesOf(page)).filter(({ y }) => y < start)
    const steps = frames.slice(1).map((frame, index) => ({ px: frames[index]!.y - frame.y, ms: frame.at - frames[index]!.at })).filter(({ ms }) => ms < 40)
    expect(start - frames.at(-1)!.y).toBeGreaterThan(50)
    expect(Math.max(...steps.map(({ px }) => px))).toBeLessThan((start - frames.at(-1)!.y) / 2)
    // Later changes around it play nothing.
    await page.evaluate(() => window.thread.show([{ id: 'q6', role: 'user', kind: 'message', text: 'Water the beans first, please', createdAt: Date.now(), status: 'done' }], false))
    await page.waitForTimeout(100)
    expect((await playedOf(page)).length).toBe(animations.length)
    await page.close()
  }, 60_000)

  it('plays nothing as a thread opens, with a message on its way or not', async () => {
    for (const query of ['', '?sending']) {
      const page = await browser.newPage({ viewport: { width: 390, height: 800 } })
      await page.addInitScript(() => {
        const animate = Element.prototype.animate
        Object.assign(window, { count: 0 })
        Element.prototype.animate = function (...given) { (window as unknown as { count: number }).count += 1; return animate.apply(this, given) }
      })
      await page.goto(new URL(`tests/fixtures/replyMotion/index.html${query}`, server.resolvedUrls!.local[0]).href)
      await page.locator('[data-item-id="a5"]').waitFor({ timeout: 60_000 })
      await page.waitForTimeout(200)
      expect(await page.evaluate(() => (window as unknown as { count: number }).count)).toBe(0)
      await page.close()
    }
  }, 60_000)
})
