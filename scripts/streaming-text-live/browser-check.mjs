// TEST ONLY (ci/streaming-text-live). The probe and analysis, checked in a desktop Chromium against a demo dev server
// before any emulator run: `node browser-check.mjs <url> <tickMs> <words> <cpu slowdown>`.
import { chromium } from 'playwright'
import { summary } from './analyze.mjs'

const [url, tickMs = '100', words = '200', slowdown = '1'] = process.argv.slice(2)
const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: { width: 412, height: 915 }, deviceScaleFactor: 2 })
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: Number(slowdown) })
  await page.goto(`${url}/?signedIn&screen=thread:node-studio:t-scratch&tickMs=${tickMs}&streamProbe`)
  await page.waitForFunction(() => !!window.__probe, null, { timeout: 60_000 })
  // While the demo opens its screens, more than one message box can be there for a moment.
  await page.waitForFunction(() => document.querySelectorAll('[aria-label="Message"]').length === 1, null, { timeout: 60_000 })
  await page.evaluate((count) => window.__probe.set(count), Number(words))
  await page.getByLabel('Message', { exact: true }).fill('Write the long paragraph')
  await page.getByRole('button', { name: 'Send' }).click()
  await page.waitForFunction(() => window.__probe.events.some((event) => event.ev === 'done'), null, { timeout: 300_000 })
  await page.waitForTimeout(1500)
  const events = await page.evaluate(() => window.__probe.events)
  console.log(JSON.stringify({ tickMs: Number(tickMs), slowdown: Number(slowdown), worker: await page.evaluate(() => window.__probe.worker), ...summary(events) }))
} finally {
  await browser.close()
}
