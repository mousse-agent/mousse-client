// TEST ONLY (ci/voice-noise-resume-live). A quick check of the probe and the four scenarios in desktop Chromium before
// the emulator runs: `node browser-check.mjs <app url> [out dir]` against `VITE_FAKE_CONNECTION=1 npx vite`.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { SCENARIOS, runScenario, scenarioRow } from './scenarios.mjs'

const [url, out = 'browser-check-out'] = process.argv.slice(2)
mkdirSync(out, { recursive: true })
const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] })
const page = await browser.newPage({ viewport: { width: 412, height: 915 } })
page.on('console', (message) => { if (/error|warn/.test(message.type())) console.log(`[page ${message.type()}] ${message.text().slice(0, 200)}`) })
await page.goto(url, { timeout: 180_000 })
const probe = (expression) => page.evaluate(expression)
const tap = (label) => page.getByRole('button', { name: label, exact: true }).click({ timeout: 5000 })
const picture = (name) => page.screenshot({ path: join(out, `${name}.png`) })
const log = (...args) => console.log('[check]', ...args)

const rows = []
for (const name of Object.keys(SCENARIOS)) {
  await tap('Voice chat')
  await page.waitForFunction(() => document.querySelector('[data-voice-state]')?.getAttribute('data-voice-state') === 'listening', null, { timeout: 30_000 })
  await page.waitForTimeout(1000)
  const { start, sound } = await runScenario(name, { probe, tap, picture, log })
  rows.push(scenarioRow(name, await probe('window.__probe.events'), start, sound))
  log(JSON.stringify(rows.at(-1)))
  if (await page.getByRole('button', { name: 'End voice chat', exact: true }).count()) await tap('End voice chat')
  await page.waitForTimeout(1000)
}
writeFileSync(join(out, 'events.json'), JSON.stringify(await probe('window.__probe.events'), null, 1))
writeFileSync(join(out, 'rows.json'), JSON.stringify(rows, null, 1))
await browser.close()
