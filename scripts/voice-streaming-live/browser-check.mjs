// TEST ONLY (ci/voice-streaming-live). The audio probe in desktop Chromium before the emulator runs:
// `node browser-check.mjs <app url>` against `VITE_FAKE_CONNECTION=1 npx vite`. Prints what the probe saw.
import { chromium } from 'playwright'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] })
const page = await browser.newPage()
page.on('console', (message) => { if (message.type() === 'error') console.log(`[page error] ${message.text().slice(0, 200)}`) })
await page.goto(process.argv[2], { timeout: 180_000 })
await page.waitForFunction(() => !!window.__audio, null, { timeout: 60_000 })
await sleep(3000)
console.log('timer:', await page.evaluate(() => window.__audio.fromTimer()))
console.log('fetch:', await page.evaluate(() => window.__audio.fromFetch()))
for (let i = 0; i < 3; i++) console.log('web', JSON.stringify(await page.evaluate(() => window.__audio.latencyWeb())))
console.log('cold', JSON.stringify(await page.evaluate(() => window.__audio.latencyCold())))
for (let i = 0; i < 2; i++) { console.log('element', JSON.stringify(await page.evaluate(() => window.__audio.element(2)))); await sleep(1600) }
for (const rate of [0, 24000]) {
  await page.evaluate((rate) => window.__audio.fromTimer(rate || undefined), rate)
  console.log('rate', rate || 'device', 'web', JSON.stringify(await page.evaluate(() => window.__audio.latencyWeb())))
  await page.evaluate(() => window.__audio.schedule(10, 300))
  await sleep(8500)
  const events = await page.evaluate(() => window.__audio.events)
  const from = events.findLastIndex((event) => event.ev === 'schedule-start')
  const mine = events.slice(from)
  const reports = await page.evaluate(() => window.__audio.reports())
  console.log('rate', rate || 'device', 'clicks', mine.filter((e) => e.ev === 'click').length, 'gaps', mine.filter((e) => e.ev === 'gap').length, 'late', mine.filter((e) => e.ev === 'part' && e.late).length, 'maxD2', reports.at(-1).maxD2, 'sound s', reports.at(-1).sound / (rate || 44100))
}
const events = await page.evaluate(() => window.__audio.events)
console.log('load timer:', JSON.stringify(events.filter((event) => event.ev.startsWith('load-timer') || event.ev === 'context-made').slice(0, 4)))
await browser.close()
