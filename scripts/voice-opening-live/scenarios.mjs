// TEST ONLY (ci/output-awake-live). The `ends` mode: one voice turn for each way a turn ends, and a false hold, to see the
// looped quiet sound that keeps the phone's output awake come on as the words are sent and go off at every end. Shared
// by the emulator driver (taps with adb) and the desktop Chromium check (taps with Playwright).
// - natural end: the reply is read to its end;
// - false hold: a second of speech as the reply's opening is being voiced, heard as no words: the reply waits, then
//   plays on from its first word;
// - interrupt: a tap on the voice during its first clip;
// - stop: Stop reply while the reply is still written and its voice has begun;
// - a read fails: the computer fails the reply's second read;
// - end voice chat: End voice chat during the first clip (last: voice chat is closed after it).
// A `scenario` note opens each; an `action` note names the tap the driver is about to make.
import { turnDone } from './analyze.mjs'

export async function runEnds({ probe, tap, sleep, waitFor, log }) {
  const begin = (name, reply, delay, extra = '') => probe(`(window.__probe.note('scenario', { name: ${JSON.stringify(name)} }), window.__probe.set(${JSON.stringify(reply)}, ${delay}), ${extra} window.__probe.events.length)`)
  const seen = (from, ev) => probe(`window.__probe.events.slice(${from}).some((e) => e.ev === ${JSON.stringify(ev)})`)
  const done = (from) => probe(`(${turnDone.toString()})(window.__probe.events, ${from}, performance.now())`)
  const settled = (from, ms) => probe(`(() => { const e = window.__probe.events.slice(${from}); return document.body.innerText.includes('Listening') && performance.now() - e.at(-1).t > ${ms} })()`)
  const action = (name) => probe(`window.__probe.note('action', { name: ${JSON.stringify(name)} })`)
  const say = () => probe('window.__probe.say()')

  const scenarios = [
    ['natural end', async () => {
      const from = await begin('natural end', 'comma', 300)
      await say()
      await waitFor('the reply is read to its end', 60_000, () => done(from), 300)
    }],
    ['false hold, then resume', async () => {
      const from = await begin('false hold, then resume', 'comma', 1200)
      await say()
      await waitFor('the opening is asked for', 30_000, () => seen(from, 'speak-request'), 20)
      // Heard as no words: the reply only waits for it.
      await probe(`(window.__probe.transcript(''), window.__probe.note('false-sound'), window.__probe.say(1000))`)
      await waitFor('the held reply is read to its end', 60_000, () => done(from), 300)
    }],
    ['interrupt', async () => {
      const from = await begin('interrupt', 'runon', 1200)
      await say()
      await waitFor('the first clip plays', 30_000, () => seen(from, 'playing'), 40)
      await sleep(300)
      await action('interrupt')
      await tap('Speaking. Tap to stop the voice')
      await waitFor('voice chat listens again', 30_000, () => settled(from, 2500), 300)
    }],
    ['stop', async () => {
      const from = await begin('stop', 'long', 300)
      await say()
      await waitFor('the first clip plays', 30_000, () => seen(from, 'playing'), 40)
      await action('stop')
      await tap('Stop reply')
      await waitFor('voice chat listens again', 30_000, () => settled(from, 2500), 300)
    }],
    ['a read fails', async () => {
      const from = await begin('a read fails', 'comma', 300, 'window.__probe.failRead(2),')
      await say()
      await waitFor('the second read fails', 30_000, () => seen(from, 'speak-failed'), 100)
      await waitFor('voice chat listens again', 30_000, () => settled(from, 2500), 300)
    }],
    ['end voice chat', async () => {
      const from = await begin('end voice chat', 'runon', 1200)
      await say()
      await waitFor('the first clip plays', 30_000, () => seen(from, 'playing'), 40)
      await sleep(300)
      await action('close')
      await tap('End voice chat')
      await sleep(3000)
    }],
  ]
  for (const [name, run] of scenarios) {
    try {
      await run()
      log(`scenario done: ${name}`)
    } catch (error) {
      log(`scenario failed: ${name}: ${error.message}`)
      await probe(`window.__probe.note('scenario-failed', { name: ${JSON.stringify(name)}, error: ${JSON.stringify(String(error.message))} })`).catch(() => {})
      // Back to listening before the next one: a voice still playing is stopped.
      await tap('Speaking. Tap to stop the voice').catch(() => {})
      await sleep(3000)
    }
  }
}
