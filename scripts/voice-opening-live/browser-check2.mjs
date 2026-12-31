// TEST ONLY (ci/voice-opening-live). The streaming probe in desktop Chromium before the emulator runs:
// `node browser-check2.mjs <app url> [events.json]` against `VITE_FAKE_CONNECTION=1 npx vite`.
import { writeFileSync } from 'node:fs'
import { chromium } from 'playwright'
import { turnsOf2, summary2, turnDone2 } from './analyze2.mjs'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] })
const page = await browser.newPage({ viewport: { width: 412, height: 915 } })
page.on('console', (message) => { if (message.type() === 'error') console.log(`[page error] ${message.text().slice(0, 200)}`) })
page.on('pageerror', (error) => console.log(`[page exception] ${String(error).slice(0, 300)}`))
process.on('unhandledRejection', async (error) => {
  console.log('FAILED:', String(error).slice(0, 200))
  const events = await page.evaluate(() => window.__probe?.events ?? []).catch(() => [])
  for (const e of events.slice(-30)) console.log(JSON.stringify(e).slice(0, 220))
  process.exit(1)
})
try {
await page.goto(process.argv[2], { timeout: 180_000 })
await page.getByRole('button', { name: 'Voice chat' }).click({ timeout: 60_000 })
await page.waitForFunction(() => window.__probe?.events.some((e) => e.ev === 'mic-open'), null, { timeout: 30_000 })
await page.getByText('Listening').first().waitFor({ timeout: 30_000 })
await sleep(800)

const done = turnDone2.toString()
async function turn(name, { tickMs = null, hold = false, tap = null, fail = null } = {}) {
  const from = await page.evaluate(([name, tickMs, fail]) => { window.__probe.set(name, 300, tickMs); window.__probe.state.fail = fail; window.__probe.state.transcript = null; return window.__probe.events.length }, [name, tickMs, fail])
  await page.evaluate(() => window.__probe.say())
  const sounding = () => page.waitForFunction((from) => window.__probe.events.slice(from).some((e) => (e.ev === 'tap-sound-on' || (e.ev === 'playing' && !e.focus))), from, { timeout: 30_000 })
  if (hold) {
    await sounding()
    await sleep(900)
    await page.evaluate(() => { window.__probe.state.transcript = ''; return window.__probe.say(1.4) })
  }
  if (tap) {
    await sounding()
    await sleep(400)
    await page.getByRole('button', { name: tap }).click({ timeout: 5000 })
  }
  await page.waitForFunction(([from, done]) => new Function(`return ${done}`)()(window.__probe.events, from, performance.now()), [from, done], { timeout: 90_000, polling: 250 }).catch(() => console.log(`turn ${name} did not end in 90 s`))
  await page.evaluate(() => { window.__probe.state.transcript = null })
}

await turn('comma')
await turn('comma')
await turn('greeting')
await turn('slowpara', { tickMs: 200 })
await turn('comma', { hold: true })
await turn('runon', { tap: 'Speaking. Tap to stop the voice' })
await turn('comma', { fail: { request: 2, afterPieces: 1 } })
} catch (error) {
  console.log('FAILED:', String(error).slice(0, 200))
  const events = await page.evaluate(() => window.__probe?.events ?? []).catch(() => [])
  for (const e of events.slice(-40)) console.log(JSON.stringify(e).slice(0, 220))
}
const events = await page.evaluate(() => window.__probe.events)
if (process.argv[3]) writeFileSync(process.argv[3], JSON.stringify(events, null, 1))
const rows = turnsOf2(events)
for (const row of rows) console.log(JSON.stringify(row))
console.log(JSON.stringify(summary2(rows)))
await browser.close()
