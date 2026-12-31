// TEST ONLY (ci/voice-regression-live). Drives voice chat in the installed demo APK on the emulator and keeps the probe's
// events, for the 0.5.3 / 0.5.4-rc.4 / main comparison: `node regress.mjs <out dir> <name>`.
// The turns: the first after a fresh install, warm turns with a short and a long reply, quiet and with noise played into
// the stand-in microphone while the reply is awaited, then voice chat ended and started again for a cold turn.
// Taps are `adb shell input tap`. The page is read and told which reply to give, which noise to play and when to play the
// recorded question (the probe), over the WebView's debug socket. The agent thinks THINK_MS before its first words.
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Phone, APP, sleep } from './phone.mjs'
import { regressRows, regressSummary, regressTurnDone } from './regress-analyze.mjs'

const [out, name] = process.argv.slice(2)
const THINK_MS = Number(process.env.THINK_MS || 2000)
mkdirSync(out, { recursive: true })
const log = (...args) => console.log(`[${name}]`, ...args)
const phone = new Phone({ out, log })
const query = `signedIn&screen=thread:node-studio:t-scratch&tickMs=50&speakMsPerChar=65&speakDelayMs=300&transcribeMs=500&thinkMs=${THINK_MS}&voiceProbe`

// Noise into the microphone while the reply is awaited, from the moment the message is sent (`reply-start`).
const BABBLE = { kind: 'babble', delayMs: 500, ms: 2700, gain: 0.5 }
const BABBLE_LONG = { kind: 'babble', delayMs: 500, ms: 8000, gain: 0.5 }
const NOTES = { kind: 'notes', delayMs: 0, ms: 4000, gain: 1 }
const HUM = { kind: 'hum', delayMs: 0, ms: 4000, gain: 0.3 }
const noiseName = (noise) => (noise ? noise.name ?? `${noise.kind}-${noise.ms}` : null)
// PLAN=options (the hold-policy comparison): the person really speaking, and transcripts that are tags, slow or fail.
const WORDS = 'Also add a reminder for tomorrow morning'
const SPEAKS_ON = { name: 'a-speaks-4s-past-reply', kind: 'speech', delayMs: 500, ms: 5500, gain: 1, transcript: WORDS }
const SPEAKS_SHORT = { name: 'b-speaks-ends-before-reply', kind: 'speech', delayMs: 200, ms: 1600, gain: 1, transcript: WORDS }
const TAG_LATE = { ...BABBLE, name: 'c-tag-[music]-after-reply', transcript: '[music]', transcriptMs: 6000 }
const SLOW_3S = { ...BABBLE, name: 'd-transcript-3s', transcriptMs: 3000 }
const SLOW_12S = { ...BABBLE, name: 'd-transcript-12s', transcriptMs: 12000 }
const FAILS = { ...BABBLE, name: 'd-transcript-fails', fail: true }
// PLAN=verify (PR #595's verification report) adds: (e) a voice-like sound the detector may keep as "maybe speech"
// without confirming it, for the 2 s release; (f) noise over a reply already speaking, a false hold that must play on
// from where it paused.
// Gated speech: 64-80 ms bursts with 300-350 ms gaps. Offline, with the app's own detector (speechModel.ts and
// turnDetector.ts in Node), these stayed "maybe speech" for 2.3 s or more without confirming in about 1 alignment in 3,
// so each pass tries three. They start 1.9 s into the agent's 2 s thinking, just before the reply's first clip.
const MAYBES = [[64, 350, 0.35], [64, 350, 0.6], [80, 300, 1]].map(([burstMs, gapMs, gain]) => ({ name: `e-maybe-speech-${burstMs}-${gapMs}-${gain}`, kind: 'gated', delayMs: 1900, ms: 5000, gain, burstMs, gapMs }))
const FALSE_HOLD = { name: 'f-noise-over-speaking-reply', kind: 'babble', delayMs: 3200, ms: 1500, gain: 0.8 }
// (g) Between clips: each speech request takes 3 s, so the long reply's first clip (its opening, ~1.8 s) has played to
// its end before the next piece is voiced. The person speaks from ~5.2 s after the reply's text to ~6.8 s; the next
// clip comes at ~6.2 s, during it. Their sound is written down as nothing, slowly (3 s): the clip should play once they
// stop, not wait for the words.
const BETWEEN = { name: 'g-speaks-between-clips', kind: 'speech', delayMs: 7250, ms: 1600, gain: 1, transcript: '', transcriptMs: 3000, speakDelayMs: 3000 }

await phone.shell(`pm grant ${APP} android.permission.RECORD_AUDIO`).catch(() => {})
await phone.shell(`pm grant ${APP} android.permission.POST_NOTIFICATIONS`).catch(() => {})
await phone.close().catch(() => {})
await phone.start()
let page = await phone.page()
const probe = async (expression) => page.evaluate(expression)
const target = `https://localhost/?${query}`
await phone.look('the probe is on in the page', 90_000, async () => {
  try {
    if (await probe('!!window.__probe && document.readyState === "complete"')) return true
    if (!(await probe('location.search')).includes('voiceProbe')) await probe(`location.replace(${JSON.stringify(target)})`)
    return false
  } catch { page.close(); page = await phone.page(); return false }
}, 2000)

const micOpens = () => probe(`window.__probe.events.filter((e) => e.ev === 'mic-open').length`)
/** Taps Voice chat and waits until it listens (the first use's question answered as a person would). */
async function startVoiceChat() {
  const opened = await micOpens()
  // A system "isn't responding" dialog (the emulator's launcher froze in run 52948154641) covers the app: answered Wait.
  const button = await phone.look('the Voice chat button', 60_000, async () => {
    const wait = (await phone.find(/isn't responding/)) && (await phone.find('Wait'))
    if (wait) {
      log('a system "isn\'t responding" dialog: answered Wait')
      await phone.shell(`input tap ${wait.x} ${wait.y}`)
      return undefined
    }
    return phone.find('Voice chat')
  })
  await phone.shell(`input tap ${button.x} ${button.y}`)
  await phone.look('voice chat listens', 90_000, async () => {
    if ((await micOpens()) > opened && await probe(`document.body.innerText.includes('Listening')`)) return true
    const ask = await phone.find('Notification only')
    if (ask) {
      log('first use: "Voice chat in other apps", answered Notification only')
      await phone.shell(`input tap ${ask.x} ${ask.y}`)
    }
    return false
  }, 1000)
  await sleep(1500)
}

async function turn(label, reply, named = null) {
  const noise = named && (({ name: _, speakDelayMs: __, ...rest }) => rest)(named)
  const speakDelay = named?.speakDelayMs ?? 300
  const from = await probe(`(window.__probeMark('turn', ${JSON.stringify({ label, noise: noiseName(named) })}), window.__probe.set(${JSON.stringify(reply)}, ${speakDelay}, ${JSON.stringify(noise)}, ${THINK_MS}), window.__probe.events.length - 1)`)
  await probe('window.__probe.say()')
  try {
    await phone.look(`the ${label} ${reply} ${noiseName(named) ?? 'quiet'} turn ends`, 90_000, () => probe(`(${regressTurnDone.toString()})(window.__probe.events, ${from}, performance.now())`), 300)
  } catch (error) {
    // Kept as it is in the events; the next turns still run.
    log(`TURN DID NOT END: ${error.message}`)
    await probe(`window.__probeMark('turn-timeout', {})`).catch(() => {})
    await sleep(5000)
  }
  if (!(await probe(`document.body.innerText.includes('Listening')`))) {
    log('not listening after the turn; waiting up to 15 s')
    await phone.look('listening again', 15_000, () => probe(`document.body.innerText.includes('Listening')`), 500).catch((error) => log(error.message))
  }
  await sleep(500)
}

try {
  await startVoiceChat()
  if (process.env.PLAN === 'film') {
    // A film of two turns: noise while the reply is awaited, and noise over a reply already speaking.
    const film = spawn('adb', ['shell', 'screenrecord', '--bit-rate', '4000000', '--time-limit', '60', '/sdcard/voice-film.mp4'])
    await sleep(1500)
    try {
      await turn('warm', 'greeting', BABBLE)
      await turn('warm', 'comma', FALSE_HOLD)
    } finally {
      await phone.shell('pkill -INT screenrecord').catch(() => {})
      await new Promise((resolve) => { film.on('exit', resolve); setTimeout(resolve, 10_000) })
      await sleep(1500)
      await phone.run(['pull', '/sdcard/voice-film.mp4', join(out, `${name}-film.mp4`)], { timeout: 60_000 }).catch((error) => log('no film:', error.message))
    }
  } else if (process.env.PLAN === 'slim') {
    // PR #595 after its merge of main: the cases that matter most, (g) twice (its timing sits on a clip's end).
    await turn('cold-install', 'greeting')
    await turn('warm', 'greeting')
    await turn('warm', 'comma')
    await turn('warm', 'greeting', BABBLE)
    await turn('warm', 'greeting', BABBLE_LONG)
    await turn('warm', 'greeting', SPEAKS_ON)
    await turn('warm', 'greeting', SPEAKS_SHORT)
    await turn('warm', 'greeting', TAG_LATE)
    await turn('warm', 'greeting', SLOW_3S)
    await turn('warm', 'greeting', FAILS)
    await turn('warm', 'greeting', SLOW_12S)
    await turn('warm', 'comma', FALSE_HOLD)
    await turn('warm', 'comma', BETWEEN)
    await turn('warm', 'comma', BETWEEN)
    await turn('warm', 'greeting')
  } else if (process.env.PLAN === 'options' || process.env.PLAN === 'verify') {
    await turn('cold-install', 'greeting')
    await turn('warm', 'greeting')
    await turn('warm', 'comma')
    await turn('warm', 'greeting', BABBLE)
    await turn('warm', 'comma', BABBLE)
    await turn('warm', 'greeting', BABBLE_LONG)
    await turn('warm', 'greeting', HUM)
    await turn('warm', 'greeting', NOTES)
    if (process.env.PLAN === 'verify') {
      for (const maybe of MAYBES) await turn('warm', 'greeting', maybe)
      await turn('warm', 'comma', FALSE_HOLD)
      await turn('warm', 'comma', BETWEEN)
    }
    await turn('warm', 'greeting', SPEAKS_ON)
    await turn('warm', 'greeting', SPEAKS_SHORT)
    await turn('warm', 'greeting', TAG_LATE)
    await turn('warm', 'greeting', SLOW_3S)
    await turn('warm', 'greeting', FAILS)
    await turn('warm', 'greeting', SLOW_12S)
    await turn('warm', 'greeting')
    process.exitCode = 0
  } else {
  await turn('cold-install', 'greeting')
  await turn('warm', 'greeting')
  await turn('warm', 'comma')
  await turn('warm', 'greeting', BABBLE)
  await turn('warm', 'comma', BABBLE)
  await turn('warm', 'greeting')
  await turn('warm', 'greeting', NOTES)
  await turn('warm', 'greeting', HUM)
  await turn('warm', 'greeting', BABBLE_LONG)
  await turn('warm', 'greeting')
  // Voice chat ended with a real tap and started again: its first turn.
  const end = await phone.look('the End voice chat button', 20_000, () => phone.find('End voice chat'))
  await phone.shell(`input tap ${end.x} ${end.y}`)
  await sleep(2000)
  await startVoiceChat()
  await turn('cold-voice', 'greeting')
  await turn('warm', 'greeting', BABBLE)
  }
} finally {
  const events = await probe('window.__probe.events').catch(() => [])
  writeFileSync(join(out, `${name}-events.json`), JSON.stringify(events, null, 1))
  await phone.picture(`${name}-end`, 'after the last turn').catch(() => {})
  const rows = regressRows(events)
  writeFileSync(join(out, `${name}-turns.json`), JSON.stringify({ rows, summary: regressSummary(rows) }, null, 1))
  for (const row of rows) log(JSON.stringify(row))
  const crashes = await phone.crashes()
  if (crashes.length) log('crashes:', crashes.join('\n'))
  page.close()
}
