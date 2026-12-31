// TEST ONLY (ci/voice-opening-live). Drives voice chat in the installed demo APK with the streaming probe:
// `node drive2.mjs <out dir> <name> onset <link Mbit/s> [noFocus]` or `node drive2.mjs <out dir> <name> interact`.
// - onset: comma, run-on, greeting and a slow long paragraph (a word every 200 ms), REPS times each; the first turn
//   of the session is the cold one.
// - interact (8 Mbit/s): a tap on the voice during its opening, a false hold (a noise over the reply) then resume,
//   Stop reply, a read that fails after one piece, a call (ringing, answered, hung up), Home, the lock, and End voice
//   chat while it speaks.
// Taps are `adb shell input tap`; Home, lock and calls are adb. The page is only read and told which reply to give,
// when to play into its stand-in microphone, and what the computer writes down, over the WebView's debug socket.
import { execFile } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { Phone, APP, sleep } from './phone.mjs'
import { turnsOf2, turnDone2, summary2 } from './analyze2.mjs'

const [out, name, mode, link = '8', focusArg] = process.argv.slice(2)
const REPS = Number(process.env.REPS || 3)
mkdirSync(out, { recursive: true })
const log = (...args) => console.log(`[${name}/${mode}]`, ...args)
const phone = new Phone({ out, log })
const noFocus = focusArg === 'noFocus'
const query = `signedIn&screen=thread:node-studio:t-scratch&tickMs=50&speakDelayMs=300&voiceProbe&link=${mode === 'interact' ? 8 : link}${noFocus ? '&noFocus' : ''}${process.env.CLOCK_MOVES ? '&clockMoves' : ''}`
const emu = (...args) => promisify(execFile)('adb', ['emu', ...args], { timeout: 20_000 }).then(({ stdout }) => stdout.trim(), (error) => `failed: ${error.message}`)
const notes = []

await phone.shell(`pm grant ${APP} android.permission.RECORD_AUDIO`).catch(() => {})
await phone.shell(`pm grant ${APP} android.permission.POST_NOTIFICATIONS`).catch(() => {})
await phone.close().catch(() => {})
await phone.start()
let page = await phone.page()
const probe = async (expression, ms = 30_000) => {
  const { result, exceptionDetails } = await page.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, ms)
  if (exceptionDetails) throw new Error(`in the page: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`)
  return result.value
}
const target = `https://localhost/?${query}`
await phone.look('the probe is on in the page', 90_000, async () => {
  try {
    if (await probe('!!window.__probe && document.readyState === "complete"', 5000)) return true
    if (!(await probe('location.search', 5000)).includes('voiceProbe')) await probe(`location.replace(${JSON.stringify(target)})`, 5000)
    return false
  } catch { page.close(); page = await phone.page(); return false }
}, 2000)

// A system dialog over the app (a launcher frozen at boot) is dealt with first, and again while the button is looked for.
notes.push({ systemDialogs: await phone.clearSystemDialogs() })
const button = await phone.look('the Voice chat button', 90_000, async () => {
  const found = await phone.find('Voice chat')
  if (found) return found
  const dealt = await phone.clearSystemDialogs()
  if (dealt.length) notes.push({ systemDialogs: dealt })
  return undefined
}, 1500)
const css = await probe(`(() => { const r = document.querySelector('[aria-label="Voice chat"]').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, dpr: devicePixelRatio } })()`)
const toScreen = (x, y) => ({ x: Math.round(button.x + (x - css.x) * css.dpr), y: Math.round(button.y + (y - css.y) * css.dpr) })
async function tapLabel(label) {
  const rect = await probe(`(() => { const b = document.querySelector('[aria-label=${JSON.stringify(label)}]'); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`)
  if (!rect) throw new Error(`no "${label}" button`)
  const at = toScreen(rect.x, rect.y)
  await phone.shell(`input tap ${at.x} ${at.y}`)
}
await phone.shell(`input tap ${button.x} ${button.y}`)
const listening = () => probe(`window.__probe.events.some((e) => e.ev === 'mic-open') && document.body.innerText.includes('Listening')`)
await phone.look('voice chat listens', 90_000, async () => {
  if (await listening()) return true
  const ask = await phone.find('Notification only')
  if (ask) await phone.shell(`input tap ${ask.x} ${ask.y}`)
  return false
}, 1000)
await sleep(1500)
// Evidence for the verification report: voice chat open and listening, before any timed turn.
await phone.picture(`${name}-${mode}-listening`, 'voice chat open, listening').catch(() => {})
notes.push({ service: (await phone.shell(`dumpsys activity services ${APP} | grep -c MousseVoiceService`).catch(() => '?')).trim() })

const sounding = (from) => phone.look('the reply sounds', 40_000, () => probe(`window.__probe.events.slice(${from}).some((e) => e.ev === 'tap-sound-on' || (e.ev === 'playing' && !e.focus))`), 40)
async function turn(reply, { tickMs = null, fail = null, during = null, limit = 120_000 } = {}) {
  const from = await probe(`(window.__probe.set(${JSON.stringify(reply)}, 300, ${tickMs}), window.__probe.state.fail = ${JSON.stringify(fail)}, window.__probe.state.transcript = null, window.__probe.events.length)`)
  await probe('window.__probe.say()')
  if (during) {
    try { await sounding(from); await during(from) } catch (error) { notes.push({ reply, error: error.message }); log(reply, 'failed:', error.message) }
  }
  const ended = await phone.look(`the ${reply} turn ends`, limit, () => probe(`(${turnDone2.toString()})(window.__probe.events, ${from}, performance.now())`), 400).then(() => true, () => false)
  if (!ended) notes.push({ reply, note: 'did not end in time' })
  await probe('window.__probe.state.transcript = null').catch(() => {})
}

try {
  if (mode === 'onset') {
    const replies = noFocus ? ['comma', 'runon', 'slowpara'] : ['comma', 'runon', 'greeting', 'slowpara']
    for (let rep = 0; rep < (noFocus ? 2 : REPS); rep++) for (const reply of replies) await turn(reply, reply === 'slowpara' ? { tickMs: 200 } : {})
  } else {
    await turn('runon', { during: async () => { await sleep(400); await tapLabel('Speaking. Tap to stop the voice'); await sleep(4000) } })
    await turn('comma', { during: async () => { await sleep(900); await probe(`(window.__probe.state.transcript = '', window.__probe.say(1.4))`) } })
    await turn('runon', { during: async () => { await sleep(600); await tapLabel('Stop reply'); await sleep(4000) } })
    await turn('comma', { fail: { request: 2, afterPieces: 1 } })
    await turn('slowpara', { during: async () => {
      await sleep(1500)
      notes.push({ call: await emu('gsm', 'call', '5551234') })
      await sleep(4000)
      await phone.picture(`${name}-call-ringing`).catch(() => {})
      notes.push({ accept: await emu('gsm', 'accept', '5551234') })
      await sleep(4000)
      notes.push({ hangup: await emu('gsm', 'cancel', '5551234') })
      await sleep(1500)
      await phone.shell(`am start -n ${APP}/.MainActivity`).catch(() => {})
    } })
    for (const how of ['home', 'lock']) {
      await turn('slowpara', { during: async () => {
        await sleep(1000)
        await phone.shell(how === 'home' ? 'input keyevent 3' : 'input keyevent 26')
        await sleep(12_000)
        if (how === 'lock') { await phone.shell('input keyevent 224'); await sleep(800); await phone.shell('wm dismiss-keyguard').catch(() => {}) }
        await phone.shell(`am start -n ${APP}/.MainActivity`).catch(() => {})
      } })
    }
    // Evidence for the verification report: a reply being spoken, pictured half a second after its first sound. Not one
    // of the timed turns; it comes after them.
    await turn('comma', { during: async () => { await sleep(500); await phone.picture(`${name}-speaking`, 'a reply being spoken').catch(() => {}) } })
    const from = await probe(`(window.__probe.set('slowpara', 300, null), window.__probe.events.length)`)
    await probe('window.__probe.say()')
    await sounding(from).then(async () => { await sleep(800); await tapLabel('End voice chat') }).catch((error) => notes.push({ close: error.message }))
    await sleep(6000)
  }
} finally {
  const events = await probe('window.__probe.events').catch(() => [])
  writeFileSync(join(out, `${name}-${mode}-events.json`), JSON.stringify(events, null, 1))
  const rows = turnsOf2(events)
  writeFileSync(join(out, `${name}-${mode}-turns.json`), JSON.stringify({ notes, rows, summary: summary2(rows) }, null, 1))
  await phone.picture(`${name}-${mode}-end`).catch(() => {})
  for (const row of rows) log(JSON.stringify({ ...row, focusEvents: row.focusEvents.length }))
  log(JSON.stringify(notes))
  const crashes = await phone.crashes()
  if (crashes.length) log('crashes:', crashes.join('\n'))
  page.close()
}
