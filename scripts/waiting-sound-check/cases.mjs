// TEST ONLY (ci/waiting-sound-check): the waiting sound cases, shared by the emulator run (check.mjs) and a quick
// desktop-browser dry run. Each case loads the demo thread afresh with the probe's switches, opens voice chat, says one
// made-up sentence into the probe's microphone and watches what voice chat does until the reply has been spoken.
import { setTimeout as sleep } from 'node:timers/promises'

export const THREAD = 't-redesign'
export const QUERY = `?signedIn&screen=thread:node-studio:${THREAD}&sendMs=4000`

/** `sound`: whether the PR's build should make the waiting sound in the turn; main's build makes it unless asked not to by voice. */
export const CASES = [
  { id: 'c1-switch-off', about: 'Computer switch OFF', config: { thread: false }, sound: false, mainSound: true },
  { id: 'c2-switch-on', about: 'Computer switch ON', config: { thread: true }, sound: true, mainSound: true },
  { id: 'c3a-off-voice-on', about: 'Switch OFF, then the agent sets processingCues true by voice', config: { thread: false }, ask: { processingCues: true }, sound: true, mainSound: true },
  { id: 'c3b-on-voice-off', about: 'Switch ON, then the agent sets processingCues false by voice', config: { thread: true }, ask: { processingCues: false }, sound: false, mainSound: false },
  { id: 'c4-old-computer', about: 'Older computer: speech.options without processingCues', config: { thread: null }, sound: true, mainSound: true },
  { id: 'c5a-speech-elsewhere-off', about: 'Other speech computer picked: thread computer OFF, speech computer ON', config: { thread: false, other: true }, sound: false, mainSound: true },
  { id: 'c5b-speech-elsewhere-on', about: 'Other speech computer picked: thread computer ON, speech computer OFF', config: { thread: true, other: false }, sound: true, mainSound: true },
  { id: 'c5c-speech-elsewhere-old', about: 'Other speech computer picked: older thread computer (no field), speech computer OFF', config: { thread: null, other: false }, sound: true, mainSound: true },
]

const STATE = `(() => {
  const p = window.__wsProbe
  const label = document.querySelector('.m-voice__label')?.textContent?.trim() ?? null
  const caption = document.querySelector('.m-voice__caption')?.textContent?.trim() ?? null
  return p ? { label, caption, mics: p.mics, sounds: JSON.parse(JSON.stringify(p.sounds)), asked: JSON.parse(JSON.stringify(p.asked)),
    values: localStorage.getItem('mousse.voice.values'), speechComputer: localStorage.getItem('mousse.voice.speechComputer') } : { label, caption, probe: false }
})()`

/**
 * `page`: { evaluate(expression, ms) }, reopened by `reopen()` after a reload. `tapVoiceChat`: a real tap on the Voice
 * chat button (adb on the emulator). `shot(name, about)`: a picture of the screen, or nothing.
 */
export async function runCase(one, { origin = 'https://localhost/', page, reopen, tapVoiceChat, shot = async () => {}, log = console.log, expectKey = 'sound' }) {
  const timeline = []
  const js = (expression, ms) => page().evaluate(expression, ms)
  // Fresh: only the probe's switches, no voice values or picked speech computer from an earlier case.
  // The app's own origin first (localStorage is the origin's), then the demo thread with the probe on.
  if (!String(await js('location.href').catch(() => '')).startsWith(origin)) {
    await page().send('Page.navigate', { url: origin }).catch(() => {})
    await sleep(3000)
    await reopen()
  }
  await js(`(localStorage.removeItem('mousse.voice.values'), localStorage.removeItem('mousse.voice.speechComputer'),
    localStorage.setItem('wsProbe', ${JSON.stringify(JSON.stringify(one.config))}), true)`)
  await page().send('Page.navigate', { url: origin + QUERY })
  await sleep(1500)
  await reopen()
  let seen
  for (let i = 0; ; i++) {
    seen = await js(`JSON.stringify({ probe: !!window.__wsProbe, button: !!document.querySelector('[aria-label="Voice chat"]'), at: location.href, ready: document.readyState, body: document.body?.innerText?.slice(0, 80) })`)
      .catch(async (error) => { await reopen().catch(() => {}); return String(error.message ?? error) })
    if (seen.includes('"probe":true,"button":true')) break
    if (i > 180) throw new Error(`the demo thread with the probe did not load: ${seen}`)
    await sleep(500)
  }
  await sleep(800)
  await tapVoiceChat()
  const watch = async (ms, every = 150) => {
    const until = Date.now() + ms
    while (Date.now() < until) {
      const s = await js(STATE).catch((error) => ({ error: String(error.message ?? error) }))
      const last = timeline.at(-1)
      const brief = { label: s.label, sounds: s.sounds?.length ?? null }
      if (!last || last.label !== brief.label || last.sounds !== brief.sounds) timeline.push({ t: Date.now(), ...brief })
      await sleep(every)
    }
  }
  // Listening: the microphone opened and voice chat waits for the person.
  for (let i = 0; ; i++) {
    const s = await js(STATE).catch(() => ({}))
    if (s.mics >= 1 && s.label && !/start|getting|connect|load/i.test(s.label)) break
    if (i > 80) throw new Error(`voice chat did not start listening (label ${JSON.stringify(s.label)})`)
    await sleep(250)
  }
  await watch(1500)
  if (one.ask) {
    await js(`(window.__wsProbe.ask(${JSON.stringify(THREAD)}, ${JSON.stringify(one.ask)}), true)`)
    await watch(1200)
  }
  await shot(`${one.id}-listening`, `${one.about}: voice chat listening`)
  const said = js('window.__wsProbe.say()', 30_000)
  await watch(2500)
  await said.catch(() => {})
  // From the end of the sentence: the turn ends after its pause, the reply waits sendMs, then it is spoken.
  const t0 = Date.now()
  let pictured = false
  while (Date.now() - t0 < 14_000) {
    await watch(600)
    const s = timeline.at(-1)
    if (!pictured && s && /think|writ|transcrib/i.test(s.label ?? '')) { await shot(`${one.id}-waiting`, `${one.about}: waiting for the reply`); pictured = true }
  }
  const end = await js(STATE)
  const start = timeline[0]?.t ?? 0
  const heard = end.sounds.filter((one) => one.peak > 0.02)
  const result = {
    id: one.id, about: one.about, config: one.config, ask: one.ask ?? null,
    expected: one[expectKey], waitingSounds: end.sounds.length, audible: heard.length, sounds: end.sounds,
    asked: end.asked.filter((a) => a.kind === 'readAloud'), values: end.values, speechComputer: end.speechComputer,
    timeline: timeline.map(({ t, ...rest }) => ({ ms: t - start, ...rest })),
  }
  result.pass = one[expectKey] ? end.sounds.length > 0 && heard.length > 0 : end.sounds.length === 0
  log(`${result.pass ? 'PASS' : 'FAIL'} ${one.id}: expected ${one[expectKey] ? 'a waiting sound' : 'no waiting sound'}, saw ${end.sounds.length} (audible ${heard.length}, peaks ${end.sounds.map((s) => s.peak.toFixed(3)).join(',') || '-'})`)
  return result
}
