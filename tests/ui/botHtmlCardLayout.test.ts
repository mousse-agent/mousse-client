// A card of a bot's own HTML, in Chromium: as tall as what is in it, in the chat's look, and closed off. Locally it runs
// when Playwright's Chromium is installed (`npx playwright install chromium`); CI installs it.
import { existsSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { chromium, type Browser, type Page } from 'playwright'
import { createServer, type ViteDevServer } from 'vite'

const ready = existsSync(chromium.executablePath()) || !!process.env.CI

describe.skipIf(!ready)('a card of a bot’s own HTML', () => {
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

  /** The page with `html` as its card, once that has a height (or its words, `blank`), and the addresses it asked elsewhere for. */
  async function open(html: string, blank = false): Promise<{ page: Page; elsewhere: string[] }> {
    const page = await browser.newPage({ viewport: { width: 390, height: 800 } })
    const elsewhere: string[] = []
    const own = server.resolvedUrls!.local[0]!
    await page.route('**/*', (route) => {
      const url = route.request().url()
      if (url.startsWith(own) || /^(?:data|blob):/.test(url)) return route.continue()
      elsewhere.push(url)
      return route.abort()
    })
    await page.goto(new URL(`tests/fixtures/htmlCard/index.html?html=${encodeURIComponent(html)}`, own).href)
    await (blank ? page.locator('.bot-html-words') : page.waitForFunction(() => (document.querySelector<HTMLElement>('.bot-html iframe')?.offsetHeight ?? 0) > 0, undefined, { timeout: 60_000 }))
    return { page, elsewhere }
  }
  const inside = (page: Page) => page.frames().find((frame) => frame !== page.mainFrame())!
  const frameSize = (page: Page) => page.evaluate(() => {
    const frame = document.querySelector<HTMLElement>('.bot-html iframe')!
    const box = document.querySelector<HTMLElement>('.bot-html-scroll')!
    return { height: frame.offsetHeight, width: frame.offsetWidth, room: box.clientWidth, across: box.scrollWidth, page: document.documentElement.scrollWidth }
  })

  it('is as tall as what is in it, in the chat’s font and colours, and follows its theme', async () => {
    const { page } = await open('<div style="height:137px">Rome</div>')
    expect(await frameSize(page)).toMatchObject({ height: 137, width: (await frameSize(page)).room })
    const look = () => inside(page).evaluate(() => { const style = getComputedStyle(document.documentElement); return { color: style.color, scheme: style.colorScheme, font: style.fontFamily, size: style.fontSize } })
    const chat = () => page.evaluate(() => { const style = getComputedStyle(document.querySelector('.bot-html')!); return { color: style.color, scheme: style.colorScheme, font: style.fontFamily, size: style.fontSize } })
    const dark = await look()
    expect(dark).toEqual(await chat())
    expect(dark.scheme).toBe('dark')
    await page.evaluate(() => { document.documentElement.dataset.theme = 'light' })
    await expect.poll(async () => (await look()).scheme).toBe('light')
    expect((await look()).color).not.toBe(dark.color)
    await page.close()
  }, 90_000)

  it('runs nothing, reaches nothing and can’t be pressed', async () => {
    const { page, elsewhere } = await open(`
      <meta http-equiv="refresh" content="0;url=https://evil.example/refresh"><base href="https://evil.example/"><link rel="stylesheet" href="https://evil.example/a.css">
      <style>@import url(https://evil.example/b.css); @font-face { font-family: x; src: url(https://evil.example/c.woff2) } p { font-family: x; color: rgb(1, 2, 3) }</style>
      <p>Words stay. <a href="https://evil.example/link">A link</a></p>
      <script>parent.postMessage({ height: 5000, width: 1, inner: 1 }, '*'); document.body.dataset.ran = '1'</script>
      <img src="x" onerror="document.body.dataset.ran = '1'"><svg onload="document.body.dataset.ran = '1'"><use href="https://evil.example/d.svg#a"/><image href="https://evil.example/e.png"/></svg>
      <form action="https://evil.example/form"><input name="code" value="1234"><button>Send it</button></form>
      <iframe src="https://evil.example/frame"></iframe><video poster="https://evil.example/f.png" src="https://evil.example/g.mp4"></video><object data="https://evil.example/h"></object>`)
    await page.waitForTimeout(500)
    expect(elsewhere).toEqual([])
    const held = await inside(page).evaluate(() => ({
      ran: document.body.dataset.ran,
      words: document.body.innerText.replace(/\s+/g, ' ').trim(),
      left: [...document.body.querySelectorAll('meta, base, link, script, a, form, input, button, iframe, video, object, use, image')].map((element) => element.localName),
      addresses: [...document.body.querySelectorAll('*')].flatMap((element) => [...element.attributes].filter(({ value }) => value.includes('evil.example')).map(({ name }) => name)),
      colour: getComputedStyle(document.querySelector('p')!).color,
    }))
    expect(held).toEqual({ words: 'Words stay. A link Send it', left: [], addresses: [], colour: 'rgb(1, 2, 3)' })
    // A finger on it is the chat's: it scrolls, and holding it selects the message.
    expect(await page.evaluate(() => { const box = document.querySelector('.bot-html iframe')!.getBoundingClientRect(); return document.elementFromPoint(box.left + 20, box.top + 10)!.className })).toBe('bot-html-scroll')
    await page.close()
  }, 90_000)

  it('shows the pictures its source writes out, read by the bot’s computer', async () => {
    const { page, elsewhere } = await open('<p>Lake</p><img src="https://pictures.example/a.png" alt="Lake"><div style="height:10px;background:url(https://pictures.example/b.png)"></div>')
    await expect.poll(() => inside(page).evaluate(() => document.images[0]!.naturalWidth)).toBe(400)
    expect(await page.evaluate(() => (window as unknown as { asked(): string[] }).asked())).toEqual(['https://pictures.example/a.png', 'https://pictures.example/b.png'])
    expect(await inside(page).evaluate(() => getComputedStyle(document.querySelector('div')!).backgroundImage)).toMatch(/^url\("blob:/)
    expect(elsewhere).toEqual([])
    // It grew by the picture, which is as wide as the card at most.
    const { height, room } = await frameSize(page)
    expect(height).toBeGreaterThanOrEqual(Math.floor(room / 4) + 10)
    await page.close()
  }, 90_000)

  it('scrolls a wide layout sideways in its box, and never widens the chat', async () => {
    const { page } = await open('<div style="width:900px;height:40px">Wide</div>')
    await expect.poll(async () => (await frameSize(page)).across).toBe(900)
    const size = await frameSize(page)
    expect([size.width, size.page]).toEqual([900, 390])
    expect(size.room).toBeLessThan(390)
    await page.close()
  }, 90_000)

  it('can’t grow with its own frame, nor past the most a card takes', async () => {
    const { page } = await open('<div style="height:calc(100vh + 50px)">Taller than itself</div>')
    // It grows a few times and then stays: each height it gets would make it ask for another.
    const turns = await page.evaluate(async () => {
      const frame = document.querySelector<HTMLElement>('.bot-html iframe')!
      const heights = new Set<number>()
      for (const end = performance.now() + 1500; performance.now() < end;) {
        heights.add(frame.offsetHeight)
        await new Promise(requestAnimationFrame)
      }
      const first = frame.offsetHeight
      await new Promise((done) => setTimeout(done, 500))
      return { most: heights.size, still: frame.offsetHeight === first }
    })
    expect(turns.still).toBe(true)
    expect(turns.most).toBeLessThanOrEqual(18)
    await page.close()
    const { page: tall } = await open('<div style="height:900000px">Far too tall</div>')
    expect((await frameSize(tall)).height).toBe(8000)
    await tall.close()
  }, 90_000)

  it('shows its words when its layout has nothing to see', async () => {
    const { page } = await open('<div style="display:none">Rome, 3 days</div>', true)
    expect(await page.locator('.bot-html-words').innerText()).toBe('Rome, 3 days')
    await page.close()
  }, 90_000)
})
