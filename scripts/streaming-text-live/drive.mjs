// TEST ONLY (ci/streaming-text-live). Sends messages in the installed demo APK on the emulator and keeps the probe's
// times of each streamed reply: `node drive.mjs <out dir> <name> <measure|film>`.
// - measure: per cadence (how often the reply gets its next word), REPS replies of a long paragraph;
// - film: the screen is recorded over one reply at each cadence.
// The message is typed and sent with real taps (`adb shell input`). The page is only read, told how long the next reply
// is, and loaded again with another cadence, over the WebView's debug socket.
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Phone, sleep } from './phone.mjs'
import { summary } from './analyze.mjs'

const [out, name, mode] = process.argv.slice(2)
const REPS = Number(process.env.REPS || 2)
/**
 * [tickMs, words]: the desktop's own pace to phones (a batch at most every 100 ms), and batches that come closer together,
 * as they do when the network holds some back and hands them over at once.
 */
const CADENCES = mode === 'film' ? [[100, 80], [30, 200]] : [[100, 150], [30, 300], [15, 300]]
mkdirSync(out, { recursive: true })
const log = (...args) => console.log(`[${name}/${mode}]`, ...args)
const phone = new Phone({ out, log })

await phone.close().catch(() => {})
await phone.start()
let page = await phone.page()
const probe = async (expression) => page.evaluate(expression)

async function open(tickMs) {
  const query = `signedIn&screen=thread:node-studio:t-scratch&tickMs=${tickMs}&streamProbe`
  const target = `https://localhost/?${query}`
  let asked = false
  await phone.look(`the thread with the probe at ${tickMs} ms`, 90_000, async () => {
    try {
      const at = await probe('location.search')
      if (at === `?${query}` && (await probe('!!window.__probe && document.readyState === "complete" && !!document.querySelector(\'[aria-label="Message"]\')'))) return true
      if (at !== `?${query}` && !asked) {
        asked = true
        await probe(`location.replace(${JSON.stringify(target)})`)
      }
      return false
    } catch {
      asked = false
      page.close()
      page = await phone.page()
      return false
    }
  }, 1000)
  await sleep(1500)
}

async function reply(tickMs, words, label) {
  await probe(`window.__probe.set(${words})`)
  const box = await phone.look('the message box', 20_000, () => phone.find('Message')).catch(() => undefined)
  if (box) await phone.shell(`input tap ${box.x} ${box.y}`)
  else {
    // The screen reader's view did not name it: the page gives it the keyboard's focus instead.
    log('no "Message" node on screen: focused through the page')
    await probe(`document.querySelector('[aria-label="Message"]').focus()`)
  }
  await sleep(500)
  await phone.shell('input text Write%sthe%slong%sparagraph')
  await sleep(500)
  await phone.tap('Send', 30_000)
  await phone.look(`the ${label} reply ends`, 120_000, () => probe(`window.__probe.events.some((e) => e.ev === 'done')`), 500)
  // Room for the page to show the last words.
  await sleep(2000)
  const events = await probe('window.__probe.events')
  const result = { build: name, tickMs, words, label, worker: await probe('window.__probe.worker'), ...summary(events) }
  writeFileSync(join(out, `${name}-${label}-events.json`), JSON.stringify(events))
  log(JSON.stringify(result))
  return result
}

let film
const results = []
try {
  if (mode === 'film') {
    await open(CADENCES[0][0])
    film = spawn('adb', ['shell', 'screenrecord', '--bit-rate', '6000000', '--time-limit', '150', '/sdcard/stream-film.mp4'])
    await sleep(1500)
  }
  for (const [tickMs, words] of CADENCES) {
    await open(tickMs)
    await phone.picture(`${name}-${mode}-${tickMs}-0-thread`, `the thread before the reply, ${tickMs} ms`)
    const reps = mode === 'film' ? 1 : REPS
    for (let rep = 1; rep <= reps; rep++) results.push(await reply(tickMs, words, `${mode}-${tickMs}ms-${rep}`))
    await phone.picture(`${name}-${mode}-${tickMs}-9-end`, `after the reply, ${tickMs} ms`)
  }
} finally {
  if (film) {
    await phone.shell('pkill -INT screenrecord').catch(() => {})
    await new Promise((resolve) => { film.on('exit', resolve); setTimeout(resolve, 10_000) })
    await sleep(1500)
    await phone.run(['pull', '/sdcard/stream-film.mp4', join(out, `${name}-film.mp4`)], { timeout: 60_000 }).catch((error) => log('no film:', error.message))
  }
  writeFileSync(join(out, `${name}-${mode}-results.json`), JSON.stringify(results, null, 1))
  const crashes = await phone.crashes()
  if (crashes.length) log('crashes:', crashes.join('\n'))
  page.close()
}
