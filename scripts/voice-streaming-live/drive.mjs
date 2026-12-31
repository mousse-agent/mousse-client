// TEST ONLY (ci/voice-streaming-live). Drives the audio probe (src/ui/dev/audioProbe.ts) in the demo APK on the
// emulator: `node drive.mjs <out dir>`. Writes results.json, with each step's probe events, what the driver saw from
// outside (dumpsys audio, services, notifications, telephony), and pictures.
// The page is only read and told what to play over the WebView's debug socket; Home, lock and calls are adb.
import { execFile } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { Phone, APP, sleep } from './phone.mjs'

const out = process.argv[2]
mkdirSync(out, { recursive: true })
const log = (...args) => console.log('[audio]', ...args)
const phone = new Phone({ out, log })
const results = { steps: [] }
const save = () => writeFileSync(join(out, 'results.json'), JSON.stringify(results, null, 1))
const emu = (...args) => promisify(execFile)('adb', ['emu', ...args], { timeout: 20_000 }).then(({ stdout }) => stdout.trim(), (error) => `failed: ${error.message}`)

await phone.shell(`pm grant ${APP} android.permission.RECORD_AUDIO`).catch(() => {})
await phone.shell(`pm grant ${APP} android.permission.POST_NOTIFICATIONS`).catch(() => {})
// The app's uid, as dumpsys audio names its players ("package:… uid:10190"; older Androids: userId=).
const uid = (await phone.shell(`cmd package list packages -U ${APP}`).catch(() => '')).match(/uid:(\d+)/)?.[1]
  ?? (await phone.shell(`dumpsys package ${APP}`).catch(() => '')).match(/(?:userId|appId)=(\d+)/)?.[1]
log('uid', uid)
results.uid = uid
await phone.close().catch(() => {})
await phone.start()
let page = await phone.page()
const target = 'https://localhost/?signedIn&audioProbe'
const js = async (expression, ms = 30_000) => {
  const { result, exceptionDetails } = await page.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, ms)
  if (exceptionDetails) throw new Error(`in the page: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`)
  return result.value
}
await phone.look('the probe is on in the page', 90_000, async () => {
  try {
    if (await js('!!window.__audio && document.readyState === "complete"', 5000)) return true
    if (!(await js('location.search', 5000)).includes('audioProbe')) await js(`location.replace(${JSON.stringify(target)})`, 5000)
    return false
  } catch { page.close(); page = await phone.page(); return false }
}, 2000)
await sleep(3500)

/** What Android says this app's players are doing (dumpsys audio), and who holds audio focus. */
async function outside() {
  const audio = await phone.shell('dumpsys audio', { timeout: 30_000 }).catch(() => '')
  const players = audio.split('\n').filter((line) => /AudioPlaybackConfiguration/.test(line) && line.includes(`u/pid:${uid}/`)).map((line) => line.trim().replace(/\s+/g, ' ').slice(0, 220))
  const focus = audio.match(/Audio Focus stack entries[^\n]*\n((?:.*\n){0,6})/)?.[1]?.trim().split('\n').map((line) => line.trim().slice(0, 200)) ?? []
  const call = (await phone.shell('dumpsys telephony.registry | grep -m1 mCallState').catch(() => '')).trim()
  // None found for the app: what the players look like, in case the uid or the format differs.
  const others = players.length ? undefined : audio.split('\n').filter((line) => /AudioPlaybackConfiguration/.test(line)).slice(0, 4).map((line) => line.trim().replace(/\s+/g, ' ').slice(0, 220))
  return { at: Date.now(), players, focus, call, ...(others ? { others } : {}) }
}
async function page_(label) {
  try { return { at: Date.now(), ...(await js(`({ audio: window.__audio.state, element: window.__audio.elementState(), visible: document.visibilityState, now: performance.now() })`, 4000)) } } catch (error) { return { at: Date.now(), label, unanswered: error.message } }
}
async function step(name, run) {
  const from = await js('window.__audio.events.length').catch(() => 0)
  const record = { name, started: Date.now(), samples: [] }
  results.steps.push(record)
  log('step', name)
  try { record.value = await run(record) } catch (error) { record.error = error.message; log(name, 'failed:', error.message) }
  record.events = await js(`window.__audio.events.slice(${from})`).catch(() => [])
  record.reportsTail = await js('window.__audio.reports().slice(-3)').catch(() => [])
  save()
  return record
}
async function sampleFor(record, ms, every = 3000) {
  for (const end = Date.now() + ms; Date.now() < end;) {
    record.samples.push({ page: await page_(), outside: await outside() })
    await sleep(every)
  }
}

// 1. Contexts made with no tap: the page's own two seconds after load, a timer, a network callback.
await step('1-no-gesture', async () => ({
  timer: await js('window.__audio.fromTimer()'),
  fetch: await js('window.__audio.fromFetch()'),
  timer24k: await js('window.__audio.fromTimer(24000)'),
}))
await step('1-plays-without-gesture', async (record) => {
  await js('window.__audio.schedule(4, 300)')
  await sampleFor(record, 3000, 1500)
})

// 4. First sound: a part available now, on a warm context and a cold one, at the device's rate and at 24 kHz; and the
// same clip as a blob URL in an <audio> element.
for (const rate of [0, 24000]) {
  await step(`4-latency-${rate || 'device'}`, async () => {
    await js(`window.__audio.fromTimer(${rate || 'undefined'})`)
    const warm = []
    for (let i = 0; i < 5; i++) warm.push(await js('window.__audio.latencyWeb()'))
    const cold = []
    for (let i = 0; i < 3; i++) cold.push(await js('window.__audio.latencyCold()'))
    return { warm, cold }
  })
}
await step('4-latency-element', async () => {
  const runs = []
  for (let i = 0; i < 5; i++) {
    runs.push(await js('window.__audio.element(1)'))
    await sleep(1200)
    await js('window.__audio.stopElement()')
  }
  return runs
})

// 5. Seams: 16 parts arriving every 300 ms, at the device's rate and at 24 kHz.
for (const rate of [0, 24000]) {
  await step(`5-seams-${rate || 'device'}`, async () => {
    await js(`window.__audio.fromTimer(${rate || 'undefined'})`)
    await js('window.__audio.schedule(16, 300)')
    await sleep(12_000)
  })
}

// 2. Off screen: voice chat's service shown as voice chat shows it, then Home or the lock, for Web Audio at 24 kHz and
// for <audio>. The clip is 60 parts (38.4 s); parts keep arriving every 300 ms for the first 18 s.
const back = async (how) => {
  if (how === 'lock') {
    await phone.shell('input keyevent 224')
    await sleep(800)
    await phone.shell('wm dismiss-keyguard').catch(() => {})
    await phone.shell('input swipe 540 1800 540 600 300').catch(() => {})
  }
  await phone.shell(`am start -n ${APP}/.MainActivity`).catch(() => phone.start())
  await sleep(2500)
}
const away = (how) => phone.shell(how === 'lock' ? 'input keyevent 26' : 'input keyevent 3')
async function offScreen(name, player, how, service) {
  await step(name, async (record) => {
    await js(`window.__audio.service(${service})`)
    await sleep(1500)
    record.service = (await phone.shell(`dumpsys activity services ${APP} | grep -c MousseVoiceService`).catch(() => '0')).trim()
    record.notification = (await phone.shell(`dumpsys notification --noredact | grep -c "pkg=${APP}"`).catch(() => '0')).trim()
    if (player === 'web') { await js('window.__audio.fromTimer(24000)'); await js('window.__audio.schedule(60, 300)') } else await js('window.__audio.element(60)')
    await sleep(5000)
    record.samples.push({ page: await page_(), outside: await outside() })
    await away(how)
    record.awayAt = Date.now()
    await sleep(1500)
    if (name === '2-web-home-service') {
      await phone.shell('cmd statusbar expand-notifications').catch(() => {})
      await sleep(1200)
      await phone.picture('2-notification-while-home', 'voice chat notification with the app off screen').catch(() => {})
      await phone.shell('cmd statusbar collapse').catch(() => {})
    }
    await sampleFor(record, 16_000)
    await back(how)
    record.backAt = Date.now()
    await sampleFor(record, 19_000)
    if (player === 'element') await js('window.__audio.stopElement()')
    await js('window.__audio.service(false)')
    await sleep(1500)
  })
}
await offScreen('2-web-home-service', 'web', 'home', true)
await offScreen('2-web-lock-service', 'web', 'lock', true)
await offScreen('2-element-home-service', 'element', 'home', true)
await offScreen('2-element-lock-service', 'element', 'lock', true)
await offScreen('2-web-home-no-service', 'web', 'home', false)

// 3. A call while it plays (on screen, service shown): ringing, answered, hung up.
for (const player of ['web', 'element']) {
  await step(`3-call-${player}`, async (record) => {
    await js('window.__audio.service(true)')
    await sleep(1500)
    if (player === 'web') { await js('window.__audio.fromTimer(24000)'); await js('window.__audio.schedule(40, 300)') } else await js('window.__audio.element(40)')
    await sleep(3000)
    record.samples.push({ phase: 'before', page: await page_(), outside: await outside() })
    record.ring = await emu('gsm', 'call', '5551234')
    await sleep(2500)
    record.samples.push({ phase: 'ringing', page: await page_(), outside: await outside() })
    await phone.picture(`3-call-${player}-ringing`).catch(() => {})
    await sleep(2000)
    record.accept = await emu('gsm', 'accept', '5551234')
    await sleep(2500)
    record.samples.push({ phase: 'in call', page: await page_(), outside: await outside() })
    await sleep(2500)
    record.hangup = await emu('gsm', 'cancel', '5551234')
    await sleep(2500)
    record.samples.push({ phase: 'after', page: await page_(), outside: await outside() })
    await back('home')
    await sleep(6000)
    record.samples.push({ phase: 'back', page: await page_(), outside: await outside() })
    if (player === 'element') await js('window.__audio.stopElement()').catch(() => {})
    await js('window.__audio.service(false)').catch(() => {})
    await sleep(14_000)
  })
}

results.crashes = await phone.crashes()
save()
log('done', results.steps.map((one) => `${one.name}${one.error ? ` (failed: ${one.error})` : ''}`).join(', '))
page.close()
