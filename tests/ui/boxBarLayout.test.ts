// The one bar above the message box in Chromium with the app's styles, holding everything a chat can put there at once:
// closed it is one row in the box's own shape, open it lies over the conversation without moving it, every button is
// whole, on top and big enough, and a toast lies exactly over the closed bar. Swiped aside by a real finger, background
// work is a bubble clear of what else floats there. Locally it runs when Playwright's Chromium is installed
// (`npx playwright install chromium`); CI installs it.
import { existsSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { chromium, type Browser, type Page } from 'playwright'
import { createServer, type ViteDevServer } from 'vite'

const ready = existsSync(chromium.executablePath()) || !!process.env.CI

function measure(page: Page) {
  return page.evaluate(() => {
    const rect = (selector: string) => {
      const found = document.querySelector(selector)?.getBoundingClientRect()
      return found && { left: found.left, right: found.right, top: found.top, bottom: found.bottom, width: found.width, height: found.height }
    }
    // Shrink to a bubble is a swipe for a finger: its button shows only to a keyboard.
    const buttons = [...document.querySelectorAll<HTMLElement>('.m-box-bar button:not(.m-box-bar__aside)')].filter((button) => button.getClientRects().length > 0)
    const card = document.querySelector('.m-box-bar__card')!
    const reach = card.getBoundingClientRect()
    return {
      card: rect('.m-box-bar__card')!,
      box: rect('.m-composer')!,
      chat: rect('#chat')!,
      arrow: rect('.m-to-latest')!,
      toast: rect('.m-toast'),
      radius: getComputedStyle(card).borderTopLeftRadius,
      rows: document.querySelectorAll('.m-box-bar__row:not([hidden])').length,
      // Whole, on top and at least 40 px tall where it takes the tap (its own box, or the room around it).
      // A long list scrolls: each is brought into sight first, as a finger would.
      bad: buttons.filter((button) => {
        button.scrollIntoView({ block: 'nearest' })
        const box = button.getBoundingClientRect()
        const inside = box.left >= reach.left - 0.5 && box.right <= reach.right + 0.5 && box.top >= reach.top - 0.5 && box.bottom <= reach.bottom + 0.5
        const hits = [0.25, 0.5, 0.75].flatMap((x) => [box.top + box.height / 2 - 19, box.top + box.height / 2, box.top + box.height / 2 + 19].map((y) => document.elementFromPoint(box.left + box.width * x, y)))
        return !inside || !hits.every((hit) => !!hit && (hit === button || button.contains(hit)))
      }).map((button) => button.getAttribute('aria-label') ?? button.textContent),
      // Words wider than their place.
      wide: [...document.querySelectorAll<HTMLElement>('.m-box-row__title, .m-box-row__detail, .m-box-row__action')].filter((text) => {
        if (!text.getClientRects().length) return false
        const words = document.createRange()
        words.selectNodeContents(text)
        return words.getBoundingClientRect().width > text.clientWidth + 1
      }).map((text) => text.textContent),
      pageScrolls: document.documentElement.scrollWidth > window.innerWidth,
    }
  })
}

describe.skipIf(!ready)('the bar above the message box on a phone', () => {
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

  const open = async (width: number, query = '', touch = false) => {
    const page = await browser.newPage({ viewport: { width, height: 720 }, reducedMotion: touch ? 'no-preference' : 'reduce', hasTouch: touch })
    await page.goto(new URL(`tests/fixtures/boxBar/index.html${query}`, server.resolvedUrls!.local[0]).href)
    await page.locator('.m-box-row').first().waitFor({ timeout: 60_000 })
    await page.evaluate(() => document.fonts.ready)
    return page
  }

  it.each([[412, ''], [360, ''], [320, ''], [360, '?light']])('at %i px%s is one row in the box’s shape, and opens over the conversation without moving it', async (width, query) => {
    const page = await open(width, query)
    const closed = await measure(page)
    expect(closed.rows).toBe(1)
    expect(closed.bad).toEqual([])
    expect(closed.wide).toEqual([])
    // As wide as the message box, right over it, with its corners, and one row tall.
    expect([closed.card.left, closed.card.right]).toEqual([closed.box.left, closed.box.right])
    expect(closed.box.top - closed.card.bottom).toBeGreaterThanOrEqual(4)
    expect(closed.box.top - closed.card.bottom).toBeLessThanOrEqual(10)
    expect(closed.radius).toBe('24px')
    expect(closed.card.height).toBeLessThanOrEqual(52)
    // The arrow is over the bar, at the box's right edge.
    expect(closed.arrow.bottom).toBeLessThanOrEqual(closed.card.top)
    expect(closed.card.top - closed.arrow.bottom).toBeLessThanOrEqual(14)
    expect(closed.arrow.right).toBeLessThanOrEqual(closed.box.right)

    await page.locator('.m-box-bar__toggle').click()
    const opened = await measure(page)
    expect(opened.rows).toBe(5)
    expect(opened.bad).toEqual([])
    expect(opened.wide).toEqual([])
    expect(opened.card.bottom).toBeCloseTo(closed.card.bottom, 0)
    expect(opened.box).toEqual(closed.box)
    expect(opened.chat).toEqual(closed.chat)
    expect(opened.pageScrolls).toBe(false)
    await page.close()
  }, 90_000)

  it('shows a long error whole, at 320 px', async () => {
    const page = await open(320, '?failed')
    const { bad, wide } = await measure(page)
    expect({ bad, wide }).toEqual({ bad: [], wide: [] })
    const title = await page.locator('.m-box-row__title:visible').first().evaluate((words) => ({ whole: words.scrollHeight <= words.clientHeight + 1, lines: words.clientHeight / 18 }))
    expect(title.whole).toBe(true)
    expect(title.lines).toBeGreaterThan(2)
    await page.close()
  }, 90_000)

  it('shows all of what the bots hold when that is all there is, and one short line of an error that Show leads to, at 320 px', async () => {
    const held = await open(320, '?held')
    const { bad, wide } = await measure(held)
    expect({ bad, wide }).toEqual({ bad: [], wide: [] })
    expect(await held.locator('.m-box-row__detail').evaluate((words) => words.scrollHeight <= words.clientHeight + 1)).toBe(true)
    expect(await held.locator('.m-box-row__detail').textContent()).toMatch(/ and 2 wake-ups$/)
    await held.close()
    const pinned = await open(320, '?pinned')
    const { card } = await measure(pinned)
    expect(card.height).toBeLessThanOrEqual(52)
    await pinned.close()
  }, 90_000)

  it('puts a toast over the open bar, on none of its rows, and a tap on it leaves the bar open', async () => {
    const page = await open(360, '?toast')
    await page.locator('.m-toast').waitFor()
    // The toast lies over the closed bar's button: the keyboard opens the bar.
    await page.locator('.m-box-bar__toggle').press('Enter')
    await expect.poll(async () => { const { toast, card } = await measure(page); return card.top - toast!.bottom }, { timeout: 10_000 }).toBeGreaterThanOrEqual(4)
    await page.locator('.m-toast').click({ position: { x: 20, y: 20 } })
    expect((await measure(page)).rows).toBe(5)
    await page.close()
  }, 90_000)

  it('puts a toast in its place at once while the bar still slides in, without a hop', async () => {
    const page = await browser.newPage({ viewport: { width: 360, height: 720 }, reducedMotion: 'no-preference' })
    await page.addInitScript(() => {
      const places: string[] = Object.assign(window, { places: [] as string[] }).places
      const look = () => {
        const bottom = document.querySelector<HTMLElement>('.m-toaster[data-floored]')?.style.bottom
        if (bottom && places.at(-1) !== bottom) places.push(bottom)
        requestAnimationFrame(look)
      }
      look()
    })
    await page.goto(new URL('tests/fixtures/boxBar/index.html?toast', server.resolvedUrls!.local[0]).href)
    await page.locator('.m-toast').waitFor({ timeout: 60_000 })
    await page.waitForTimeout(700)
    const foot = await page.evaluate(() => Math.round(innerHeight - document.querySelector('.m-box-bar')!.getBoundingClientRect().bottom))
    expect(await page.evaluate(() => (window as unknown as { places: string[] }).places)).toEqual([`${foot}px`])
    await page.close()
  }, 90_000)

  it.each([412, 320])('puts a toast exactly over the closed bar at %i px, so nothing piles up', async (width) => {
    const page = await open(width, '?toast')
    await page.locator('.m-toast').waitFor()
    await expect.poll(async () => (await measure(page)).toast!.bottom, { timeout: 10_000 }).toBeCloseTo((await measure(page)).card.bottom, 0)
    const { toast, card, arrow } = await measure(page)
    expect([toast!.left, toast!.right]).toEqual([card.left, card.right])
    expect(toast!.top).toBeLessThanOrEqual(card.top)
    expect(card.top - toast!.top).toBeLessThanOrEqual(8)
    expect(arrow.bottom).toBeLessThanOrEqual(toast!.top + 1)
    expect(toast!.top - arrow.bottom).toBeLessThanOrEqual(14)
    // Solid: nothing of the bar shows through.
    expect(await page.locator('.m-toast').evaluate((element) => getComputedStyle(element).backgroundColor)).not.toMatch(/rgba|\/ 0?\./)
    await page.close()
  }, 90_000)

  /** A finger on the row, moved `dx` px across in steps of a frame, and lifted. */
  const swipe = async (page: Page, dx: number, steps = 12) => {
    const box = (await page.locator('.m-box-bar__row').boundingBox())!
    const cdp = await page.context().newCDPSession(page)
    const x = box.x + box.width / 2, y = box.y + box.height / 2
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
    for (let step = 1; step <= steps; step += 1) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + (dx * step) / steps, y }] })
      await page.evaluate(() => new Promise(requestAnimationFrame))
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await cdp.detach()
  }
  /** Once nothing moves but the rings. */
  const settled = (page: Page) => page.evaluate(() => Promise.all(document.getAnimations().filter((each) => each.effect?.getComputedTiming().iterations !== Infinity).map((each) => each.finished)).then(() => undefined))
  /** Each thing that floats over the box, where it is, and whether a finger on it or 19 px beside its middle hits it. */
  const floating = (page: Page) => page.evaluate(() => {
    return ['.m-box-bubble', '.m-to-latest', '.bot-tasks-pill'].flatMap((name) => {
      const element = document.querySelector(name)
      if (!element) return []
      const { left, right, top, bottom } = element.getBoundingClientRect()
      const x = (left + right) / 2, y = (top + bottom) / 2
      const hit = [[0, 0], [-19, 0], [19, 0], [0, -19], [0, 19]].every(([dx, dy]) => element.contains(document.elementFromPoint(x + dx!, y + dy!)))
      return [{ name, left, right, bottom, hit }]
    })
  })

  it.each([['left', 320, ''], ['left', 412, '&pill=12'], ['right', 320, ''], ['right', 320, '&pill=12'], ['right', 360, '&pill=120'], ['right', 412, '']] as const)('swiped %s at %i px%s, work is a bubble on that side, clear of Go to latest, and its room is the conversation’s', async (side, width, pill) => {
    const page = await open(width, `?work${pill}`, true)
    await settled(page)
    const before = await measure(page)
    await swipe(page, side === 'left' ? -130 : 130)
    await page.locator('.m-box-bubble').waitFor()
    // From its first frame on, Go to latest is not under it.
    const first = await page.evaluate(() => ['.m-box-bubble', '.m-to-latest'].map((name) => document.querySelector(name)!.getBoundingClientRect()).map(({ left, right }) => ({ left, right })))
    expect(first[0]!.right <= first[1]!.left || first[0]!.left >= first[1]!.right).toBe(true)
    // Nor is anything else, all the way in: what is drawn moves inside its button.
    const clear = await page.evaluate(() => {
      const coming = document.getAnimations().find((each) => (each as CSSAnimation).animationName === 'm-box-bubble-in')
      if (!coming) return 'not coming'
      coming.pause()
      const drawn = [...document.querySelectorAll('.m-box-bubble__face, .m-box-bubble__count')]
      const others = [...document.querySelectorAll('.m-to-latest, .bot-tasks-pill')].map((each) => each.getBoundingClientRect())
      let over = 0
      for (let at = 0; at < 220; at += 10) {
        coming.currentTime = at
        for (const { left, right } of drawn.map((each) => each.getBoundingClientRect())) if (others.some((other) => right > other.left && left < other.right)) over += 1
      }
      coming.play()
      return over
    })
    expect(clear).toBe(0)
    await settled(page)
    expect(await page.locator('.m-box-bar').count()).toBe(0)
    const places = await floating(page)
    expect(places.map(({ name, hit }) => [name, hit])).toEqual([['.m-box-bubble', true], ['.m-to-latest', true], ...(pill ? [['.bot-tasks-pill', true]] : [])])
    const [bubble, ...others] = places
    for (const other of others) expect(bubble!.right <= other.left - 4 || bubble!.left >= other.right + 4, other.name).toBe(true)
    const after = await page.evaluate(() => ({ chat: document.querySelector('#chat')!.clientHeight, box: document.querySelector('.m-composer')!.getBoundingClientRect().top, title: document.title }))
    expect(after.chat - before.chat.height).toBeGreaterThanOrEqual(48)
    expect(after.box).toBeCloseTo(before.box.top, 0)
    expect(after.box - bubble!.bottom).toBeGreaterThanOrEqual(4)
    if (side === 'left') expect(bubble!.left).toBeCloseTo(before.box.left, 0)
    else if (!pill) expect(bubble!.right).toBeCloseTo(before.box.right, 0)
    // The lift opened nothing, and a tap brings the row back.
    expect(after.title).not.toBe('opened')
    await page.locator('.m-box-bubble').tap()
    await page.locator('.m-box-bar').waitFor()
    expect(await page.locator('.m-box-bubble').count()).toBe(0)
    await settled(page)
    expect(await measure(page)).toMatchObject({ card: before.card, box: before.box })
    await page.close()
  }, 90_000)

  it('draws nothing of Go to latest once it has faded, and hides it at once under the open list', async () => {
    const page = await open(360, '', true)
    const arrow = (act: string) => page.evaluate(`(async () => {
      const arrow = document.querySelector('.m-to-latest')
      const look = () => [getComputedStyle(arrow).visibility, Number(getComputedStyle(arrow).opacity)]
      ${act}
    })()`)
    // See-through but still drawn, it left the conversation under it painted twice in WebView 124.
    expect(await arrow(`arrow.toggleAttribute('data-hidden', true)
      const fade = arrow.getAnimations()
      for (const each of fade) { each.pause(); each.currentTime = 80 }
      const [seen, opacity] = look()
      for (const each of fade) each.finish()
      return [seen, opacity > 0 && opacity < 1, ...look()]`)).toEqual(['visible', true, 'hidden', 0])
    expect(await arrow(`arrow.removeAttribute('data-hidden')
      const fade = arrow.getAnimations()
      for (const each of fade) { each.pause(); each.currentTime = 8 }
      const seen = look()[0]
      for (const each of fade) each.finish()
      document.querySelector('.m-box-bar__toggle').click()
      await new Promise(requestAnimationFrame)
      return [seen, look()[0]]`)).toEqual(['visible', 'hidden'])
    await page.close()
  }, 90_000)

  it('follows the finger without drawing anything again, and a short swipe lets the row go back to its place', async () => {
    const page = await open(360, '?work', true)
    await page.evaluate(() => {
      const changes: string[] = Object.assign(window, { changes: [] as string[] }).changes
      new MutationObserver((all) => { for (const { type, attributeName, target } of all) changes.push(`${type} ${attributeName} ${(target as Element).className}`) })
        .observe(document.querySelector('.m-thread')!, { subtree: true, childList: true, attributes: true })
    })
    await swipe(page, -60, 20)
    const changes = await page.evaluate(() => (window as unknown as { changes: string[] }).changes)
    // The running times tick once a second by themselves (text, not counted here).
    expect([...new Set(changes)]).toEqual(['attributes style m-box-bar__card'])
    expect(await page.locator('.m-box-bubble').count()).toBe(0)
    expect(await page.locator('.m-box-bar__card').getAttribute('style')).toBe('')
    expect(await page.title()).not.toBe('opened')
    await page.close()
  }, 90_000)

  it('has a button in the row’s place for a keyboard, and gives the focus to what comes', async () => {
    const page = await open(360, '?work')
    await page.locator('.m-box-row__words').focus()
    await page.keyboard.press('Tab')
    const button = page.getByRole('button', { name: 'Shrink to a bubble' })
    expect(await button.evaluate((element) => element.getBoundingClientRect().height)).toBeGreaterThanOrEqual(36)
    await page.keyboard.press('Enter')
    const bubble = page.getByRole('button', { name: 'Show background work: 3 running' })
    expect(await bubble.evaluate((element) => element === document.activeElement && (element as HTMLElement).dataset.side)).toBe('left')
    await page.keyboard.press('Enter')
    expect(await page.evaluate(() => document.activeElement?.className)).toBe('m-box-row__words')
    await page.close()
  }, 90_000)
})
