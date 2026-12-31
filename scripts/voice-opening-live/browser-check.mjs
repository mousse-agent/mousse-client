// TEST ONLY (ci/voice-opening-live). A quick check of the probe in desktop Chromium before the emulator runs:
// `node browser-check.mjs <app url> [events.json]` against `VITE_FAKE_CONNECTION=1 npx vite`. Prints the analysed turns,
// then runs the `ends` scenarios (scenarios.mjs) and prints them.
import { writeFileSync } from 'node:fs'
import { chromium } from 'playwright'
import { turnsOf, summary, turnDone, endsOf } from './analyze.mjs'
import { runEnds } from './scenarios.mjs'

const url = process.argv[2]
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] })
const page = await browser.newPage({ viewport: { width: 412, height: 915 } })
page.on('console', (message) => { if (/error|warn/.test(message.type())) console.log(`[page ${message.type()}] ${message.text().slice(0, 200)}`) })
await page.goto(url, { timeout: 180_000 })
await page.getByRole('button', { name: 'Voice chat' }).click({ timeout: 30_000 })
await page.waitForFunction(() => window.__probe?.events.some((event) => event.ev === 'mic-open'), null, { timeout: 30_000 })
await page.getByText('Listening').first().waitFor({ timeout: 30_000 })

async function turn(name, { delay, tapAfterMs } = {}) {
  const from = await page.evaluate(([name, delay]) => { window.__probe.set(name, delay); return window.__probe.events.length }, [name, delay])
  await page.evaluate(() => window.__probe.say())
  if (tapAfterMs !== undefined) {
    await page.waitForFunction((from) => window.__probe.events.slice(from).some((event) => event.ev === 'playing'), from, { timeout: 30_000 })
    await sleep(tapAfterMs)
    await page.getByRole('button', { name: 'Speaking. Tap to stop the voice' }).click({ timeout: 5000 })
  }
  await page.waitForFunction(([from, done]) => new Function(`return ${done}`)()(window.__probe.events, from, performance.now()), [from, turnDone.toString()], { timeout: 60_000, polling: 250 })
}

for (const name of ['comma', 'runon', 'greeting']) await turn(name)
await turn('runon', { delay: 1200, tapAfterMs: 300 })
const turnsEnd = await page.evaluate(() => window.__probe.events.length)
await runEnds({
  probe: (expression) => page.evaluate(expression),
  tap: (label) => page.getByRole('button', { name: label, exact: true }).click({ timeout: 5000 }),
  sleep,
  waitFor: async (what, ms, check, every = 300) => {
    const end = Date.now() + ms
    for (;;) {
      const found = await check()
      if (found) return found
      if (Date.now() > end) throw new Error(`timed out: ${what}`)
      await sleep(every)
    }
  },
  log: (...args) => console.log('[ends]', ...args),
})
const events = await page.evaluate(() => window.__probe.events)
if (process.argv[3]) writeFileSync(process.argv[3], JSON.stringify(events, null, 1))
const rows = turnsOf(events.slice(0, turnsEnd))
console.log(JSON.stringify(rows, null, 1))
console.log(JSON.stringify(summary(rows), null, 1))
console.log(JSON.stringify(endsOf(events), null, 1))
await browser.close()
