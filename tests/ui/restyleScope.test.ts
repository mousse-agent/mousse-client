// Opening a long thread adds elements to it in many steps. A `:has()` rule whose subject is any element (`… > *`) makes
// Chromium restyle the whole page at each one, wherever it is added, so the app's stylesheets may hold none. Locally it
// runs when Playwright's Chromium is installed (`npx playwright install chromium`); CI installs it.
import { existsSync, globSync, readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { chromium } from 'playwright'

const TURN = `<div class="m-tl-turn"><div class="m-md"><p>Words <span class="m-md-picture is-sized"></span><br class="m-md-after-picture">and
  <span class="bot-file-hold"><span class="bot-image m-md-picture is-in-line"></span></span> more.</p><pre><code><span>one</span></code></pre></div></div>`
const PAGE = `<div class="thread-page-layer"><header class="bot-header"></header><div class="m-thread-top"></div>${TURN.repeat(300)}
  <div class="m-thread__composer"></div></div>`

it.skipIf(!existsSync(chromium.executablePath()) && !process.env.CI)('restyles only a few elements when one is added to a long thread, with every stylesheet of the app', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 800 } })
    await page.setContent(PAGE)
    await page.addStyleTag({ content: globSync('src/**/*.css').sort().map((file) => readFileSync(file, 'utf8')).join('\n') })
    const cdp = await page.context().newCDPSession(page)
    /** Elements Chromium restyles after a word is added to a code block in the middle of the thread. */
    const restyled = async () => {
      await page.evaluate(() => document.body.offsetHeight)
      let count = 0
      const add = ({ value }: { value: { name?: string; ph?: string; args?: { elementCount?: number } }[] }) => {
        for (const event of value) if (event.name === 'UpdateLayoutTree' && event.ph === 'X') count += event.args?.elementCount ?? 0
      }
      cdp.on('Tracing.dataCollected', add as never)
      const complete = new Promise<void>((done) => cdp.once('Tracing.tracingComplete', () => done()))
      await cdp.send('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { includedCategories: ['devtools.timeline', 'disabled-by-default-devtools.timeline'], excludedCategories: ['*'] } })
      await page.evaluate(() => {
        const blocks = document.querySelectorAll('pre code')
        blocks[blocks.length >> 1]!.append(document.createElement('span'))
        return document.body.offsetHeight
      })
      await cdp.send('Tracing.end')
      await complete
      cdp.off('Tracing.dataCollected', add as never)
      return count
    }
    expect(await restyled()).toBeLessThan(50)
    // The count sees the problem: one such rule restyles most of the page.
    await page.addStyleTag({ content: '.m-composer__attachments:has(.m-tile) > * { flex: none; }' })
    expect(await restyled()).toBeGreaterThan(1500)
  } finally {
    await browser.close()
  }
}, 60_000)
