// TEST ONLY (ci/voice-noise-resume-live). Runs the four scenarios of scenarios.mjs in the installed demo APK on the
// emulator, each filmed on its own: `node drive-noise.mjs <out dir> <before|after>`. Voice chat is opened and ended with
// real taps (`adb shell input tap`), as is the tap of scenario 3; the page is only read, told which reply and transcript to
// give, and when to play the recorded question into its stand-in microphone (the probe), over the WebView's debug socket.
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Phone, APP, sleep } from './phone.mjs'
import { SCENARIOS, runScenario, scenarioRow } from './scenarios.mjs'

const [out, build] = process.argv.slice(2)
mkdirSync(out, { recursive: true })
const log = (...args) => console.log(`[${build}]`, ...args)
const phone = new Phone({ out, log })
const query = 'signedIn&screen=thread:node-studio:t-scratch&tickMs=50&speakMsPerChar=65&speakDelayMs=300&voiceProbe'

await phone.shell(`pm grant ${APP} android.permission.RECORD_AUDIO`).catch(() => {})
await phone.shell(`pm grant ${APP} android.permission.POST_NOTIFICATIONS`).catch(() => {})
await phone.close().catch(() => {})
await phone.start()
let page = await phone.page()
const probe = (expression) => page.evaluate(expression)
const target = `https://localhost/?${query}`
await phone.look('the probe is on in the page', 90_000, async () => {
  try {
    if (await probe('!!window.__probe && document.readyState === "complete"')) return true
    if (!(await probe('location.search')).includes('voiceProbe')) await probe(`location.replace(${JSON.stringify(target)})`)
    return false
  } catch { page.close(); page = await phone.page(); return false }
}, 2000)
await phone.picture(`${build}-0-thread`, 'the demo thread, before voice chat')

// Where the page's CSS pixels land on the screen: from the Voice chat button, found both ways.
const button = await phone.look('the Voice chat button', 60_000, () => phone.find('Voice chat'))
const css = await probe(`(() => { const r = document.querySelector('[aria-label="Voice chat"]').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, dpr: devicePixelRatio } })()`)
const toScreen = (x, y) => ({ x: Math.round(button.x + (x - css.x) * css.dpr), y: Math.round(button.y + (y - css.y) * css.dpr) })
log('calibration', JSON.stringify({ button: { x: button.x, y: button.y }, css }))

/** A real tap on the button with this aria-label, where the page has it now. */
async function tap(label) {
  const rect = await probe(`(() => { const b = [...document.querySelectorAll('[aria-label]')].find((e) => e.getAttribute('aria-label') === ${JSON.stringify(label)}); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`)
  if (!rect) throw new Error(`no "${label}" button to tap`)
  const at = toScreen(rect.x, rect.y)
  await phone.shell(`input tap ${at.x} ${at.y}`)
}
/** A quick picture (no screen dump, which can take seconds and would move the scenario's timing). */
const pictures = []
async function picture(name, about) {
  const png = await phone.run(['exec-out', 'screencap', '-p'], { binary: true })
  writeFileSync(join(out, `${build}-${name}.png`), png)
  pictures.push({ file: `${build}-${name}.png`, about })
}
const phase = () => probe(`document.querySelector('[data-voice-state]')?.getAttribute('data-voice-state') ?? 'off'`)

async function openVoice() {
  await tap('Voice chat')
  // The first voice chat on a phone asks once how it goes on in other apps: answered as a person would.
  await phone.look('voice chat listens', 90_000, async () => {
    if ((await phase()) === 'listening') return true
    const ask = await phone.find('Notification only').catch(() => undefined)
    if (ask) {
      log('first use: "Voice chat in other apps", answered Notification only')
      await phone.shell(`input tap ${ask.x} ${ask.y}`)
    }
    return false
  }, 1000)
  await sleep(1500)
}

const rows = []
for (const name of Object.keys(SCENARIOS)) {
  const film = spawn('adb', ['shell', 'screenrecord', '--bit-rate', '4000000', '--time-limit', '150', `/sdcard/${name}.mp4`])
  await sleep(1500)
  try {
    await openVoice()
    const { start, sound } = await runScenario(name, { probe, tap, picture, log })
    rows.push(scenarioRow(name, await probe('window.__probe.events'), start, sound))
    log(JSON.stringify(rows.at(-1)))
    if (await probe(`!!document.querySelector('[aria-label="End voice chat"]')`)) await tap('End voice chat')
    await phone.look('voice chat ends', 15_000, async () => (await phase()) === 'off', 300).catch((error) => log(error.message))
    await sleep(1000)
  } catch (error) {
    log(`${name} failed:`, error.message)
    rows.push({ scenario: name, error: error.message })
    await probe(`document.querySelector('[aria-label="End voice chat"]')?.click()`).catch(() => {})
  } finally {
    await phone.shell('pkill -INT screenrecord').catch(() => {})
    await new Promise((resolve) => { film.on('exit', resolve); setTimeout(resolve, 10_000) })
    await sleep(1500)
    await phone.run(['pull', `/sdcard/${name}.mp4`, join(out, `${build}-${name}.mp4`)], { timeout: 60_000 }).catch((error) => log('no film:', error.message))
  }
}
writeFileSync(join(out, `${build}-events.json`), JSON.stringify(await probe('window.__probe.events').catch(() => []), null, 1))
writeFileSync(join(out, `${build}-rows.json`), JSON.stringify(rows, null, 1))
writeFileSync(join(out, `${build}-pictures.json`), JSON.stringify(pictures, null, 1))
const crashes = await phone.crashes()
if (crashes.length) log('crashes:', crashes.join('\n'))
page.close()
