// TEST ONLY (ci/voice-opening-live). Drives voice chat in the installed demo APK on the emulator and keeps the probe's
// events: `node drive.mjs <out dir> <name> <measure|film|provider|ends>`.
// - measure: the three replies, REPS times each, then two turns with a real tap on the voice during its first clip;
// - film: the screen is recorded over one comma reply and one tapped reply (kept apart from the timed turns);
// - provider: the read aloud voice is a provider's, where the change is off;
// - ends (ci/output-awake-live): one turn for each way a turn ends, and a false hold (scenarios.mjs); FILM=1 records it.
// Taps are `adb shell input tap`. The page is only read and told which reply to give, and when to play the recorded
// question into its stand-in microphone (the probe), over the WebView's debug socket.
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Phone, APP, sleep } from './phone.mjs'
import { turnsOf, turnDone, summary, endsOf } from './analyze.mjs'
import { runEnds } from './scenarios.mjs'

const [out, name, mode] = process.argv.slice(2)
const REPS = Number(process.env.REPS || 3)
mkdirSync(out, { recursive: true })
const log = (...args) => console.log(`[${name}/${mode}]`, ...args)
const phone = new Phone({ out, log })
const query = `signedIn&screen=thread:node-studio:t-scratch&tickMs=50&speakMsPerChar=65&speakDelayMs=300&voiceProbe${mode === 'provider' ? '=provider' : ''}`

await phone.shell(`pm grant ${APP} android.permission.RECORD_AUDIO`).catch(() => {})
await phone.shell(`pm grant ${APP} android.permission.POST_NOTIFICATIONS`).catch(() => {})
await phone.close().catch(() => {})
await phone.start()
let page = await phone.page()
const probe = async (expression) => page.evaluate(expression)
// The demo's address; asked again until the page has it (a cold first start can still be loading and drop the first ask).
const target = `https://localhost/?${query}`
await phone.look('the probe is on in the page', 90_000, async () => {
  try {
    if (await probe('!!window.__probe && document.readyState === "complete"')) return true
    if (!(await probe('location.search')).includes('voiceProbe')) await probe(`location.replace(${JSON.stringify(target)})`)
    return false
  } catch { page.close(); page = await phone.page(); return false }
}, 2000)
await phone.picture(`${name}-${mode}-0-thread`, 'the demo thread, before voice chat')

// Where the page's CSS pixels land on the screen: from the Voice chat button, found both ways.
const button = await phone.look('the Voice chat button', 60_000, () => phone.find('Voice chat'))
const css = await probe(`(() => { const r = document.querySelector('[aria-label="Voice chat"]').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, dpr: devicePixelRatio } })()`)
const toScreen = (x, y) => ({ x: Math.round(button.x + (x - css.x) * css.dpr), y: Math.round(button.y + (y - css.y) * css.dpr) })
log('calibration', JSON.stringify({ button: { x: button.x, y: button.y }, css }))
await phone.shell(`input tap ${button.x} ${button.y}`)
// The first voice chat on a phone asks once how it goes on in other apps: answered as a person would.
const listening = () => probe(`window.__probe.events.some((e) => e.ev === 'mic-open') && document.body.innerText.includes('Listening')`)
await phone.look('voice chat listens', 90_000, async () => {
  if (await listening()) return true
  const ask = await phone.find('Notification only')
  if (ask) {
    log('first use: "Voice chat in other apps", answered Notification only')
    await phone.shell(`input tap ${ask.x} ${ask.y}`)
  }
  return false
}, 1000)
await sleep(1500)

async function turn(reply, { delay = 300, tap = false } = {}) {
  const from = await probe(`(window.__probe.set(${JSON.stringify(reply)}, ${delay}), window.__probe.events.length)`)
  await probe('window.__probe.say()')
  if (tap) {
    await phone.look('the first clip plays', 30_000, () => probe(`window.__probe.events.slice(${from}).some((e) => e.ev === 'playing')`), 40)
    await sleep(300)
    const rect = await probe(`(() => { const b = document.querySelector('[aria-label="Speaking. Tap to stop the voice"]'); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`)
    if (!rect) throw new Error('no "Speaking. Tap to stop the voice" button while the first clip played')
    const at = toScreen(rect.x, rect.y)
    await phone.shell(`input tap ${at.x} ${at.y}`)
  }
  await phone.look(`the ${reply} turn ends`, 90_000, () => probe(`(${turnDone.toString()})(window.__probe.events, ${from}, performance.now())`), 300)
  // Room for anything late to play after a tap.
  if (tap) await sleep(4000)
  await probe(`document.body.innerText.includes('Listening')`).then((listening) => { if (!listening) log('not listening after the turn') })
}

async function tapLabel(label) {
  const rect = await probe(`(() => { const b = document.querySelector(${JSON.stringify(`[aria-label="${label}"]`)}); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`)
  if (!rect) throw new Error(`no "${label}" button`)
  const at = toScreen(rect.x, rect.y)
  await phone.shell(`input tap ${at.x} ${at.y}`)
}

let film
if (mode === 'film' || (mode === 'ends' && process.env.FILM === '1')) {
  film = spawn('adb', ['shell', 'screenrecord', '--bit-rate', '6000000', '--time-limit', '180', '/sdcard/voice-film.mp4'])
  await sleep(1500)
}
try {
  if (mode === 'measure') {
    for (let rep = 0; rep < REPS; rep++) for (const reply of ['comma', 'runon', 'greeting']) await turn(reply)
    await turn('comma', { delay: 1200, tap: true })
    await turn('runon', { delay: 1200, tap: true })
  } else if (mode === 'ends') {
    await runEnds({ probe, tap: tapLabel, sleep, waitFor: (what, ms, check, every) => phone.look(what, ms, check, every), log })
  } else if (mode === 'film') {
    await turn('comma')
    await turn('runon', { delay: 1200, tap: true })
  } else {
    for (let rep = 0; rep < 2; rep++) for (const reply of ['comma', 'runon']) await turn(reply)
  }
} finally {
  if (film) {
    await phone.shell('pkill -INT screenrecord').catch(() => {})
    await new Promise((resolve) => { film.on('exit', resolve); setTimeout(resolve, 10_000) })
    await sleep(1500)
    await phone.run(['pull', '/sdcard/voice-film.mp4', join(out, `${name}-${mode === 'ends' ? 'ends-' : ''}film.mp4`)], { timeout: 60_000 }).catch((error) => log('no film:', error.message))
  }
  const events = await probe('window.__probe.events').catch(() => [])
  writeFileSync(join(out, `${name}-${mode}-events.json`), JSON.stringify(events, null, 1))
  await phone.picture(`${name}-${mode}-9-end`, 'after the last turn').catch(() => {})
  if (mode === 'ends') {
    const ends = endsOf(events)
    writeFileSync(join(out, `${name}-ends.json`), JSON.stringify(ends, null, 1))
    for (const row of ends) log(JSON.stringify({ ...row, pieces: row.pieces.length }))
  }
  const rows = turnsOf(mode === 'ends' ? events.slice(0, Math.max(0, events.findIndex((event) => event.ev === 'scenario'))) : events)
  writeFileSync(join(out, `${name}-${mode}-turns.json`), JSON.stringify({ rows, summary: summary(rows) }, null, 1))
  for (const row of rows) log(JSON.stringify(row))
  log(JSON.stringify(summary(rows)))
  const crashes = await phone.crashes()
  if (crashes.length) log('crashes:', crashes.join('\n'))
  page.close()
}
