// A chat adds elements in many steps as it opens and as a reply is written. Where a `:has()` rule asks about the page
// (`body:has(…)`), Chromium looks up from each one to the page, and one other `:has()` rule for any element (`… > *`)
// then restyles the whole page each time. So the app's stylesheets may not hold the two. Locally
// it runs when Playwright's Chromium is installed (`npx playwright install chromium`); CI installs it.
import { existsSync, globSync, readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { chromium } from 'playwright'

const MESSAGE = `<div class="bot-msg bot-msg--bot"><div class="m-md bot-msg__text"><p>Words <span class="m-md-picture is-sized"></span><br class="m-md-after-picture">and
  <span class="bot-file-hold"><span class="bot-image m-md-picture is-in-line"></span></span> more.</p><pre><code><span>one</span></code></pre></div></div>`
const PAGE = `<div class="m-screen bot-screen"><header class="bot-header"></header><div class="m-thread bot-chat"><div class="bot-transcript">${MESSAGE.repeat(300)}</div></div></div>`

it.skipIf(!existsSync(chromium.executablePath()) && !process.env.CI)('restyles only a few elements when one is added to a long bot chat, with every stylesheet of the app', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 800 } })
    await page.setContent(PAGE)
    await page.addStyleTag({ content: globSync('src/**/*.css').sort().map((file) => readFileSync(file, 'utf8')).join('\n') })
    const cdp = await page.context().newCDPSession(page)
    /** Elements Chromium restyles after a word is added to a code block in the middle of the chat. */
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
    // The count sees the problem: two such rules restyle most of the page.
    await page.addStyleTag({ content: 'body:has(.m-selection-bar) .bot-header { visibility: hidden; } .m-composer__attachments:has(.m-tile) > * { flex: none; }' })
    expect(await restyled()).toBeGreaterThan(1500)
  } finally {
    await browser.close()
  }
}, 60_000)
