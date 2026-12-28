// Part A of the report: the real debug APK, nothing replaced. Installed by the workflow before this runs.
// First start, close, start again: no crash in the log, and the page is up each time. The real plugin's
// `MousseGroups.session()` is asked over the WebView's debug socket, which shows that the native Groups library loads.
// Then a picture of the first screen and of the Groups tab, reached by a real tap.
//
//   node scripts/groups-report/part-a.mjs <out dir>
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Phone, sleep } from './phone.mjs'

const out = process.argv[2] ?? 'report-out'
mkdirSync(out, { recursive: true })
const phone = new Phone({ out })
const steps = []
const step = async (name, coverage, body) => {
  const started = Date.now()
  try {
    const said = await body()
    steps.push({ name, coverage, ok: true, said, seconds: Math.round((Date.now() - started) / 1000) })
  } catch (error) {
    steps.push({ name, coverage, ok: false, said: String(error.message ?? error) })
    throw error
  }
}

/** The page has drawn something, in the WebView of the app that runs now. */
async function pageUp() {
  const page = await phone.page()
  try {
    return await phone.look('the page has drawn', 60_000, () => page.evaluate(
      "document.readyState === 'complete' && (document.getElementById('root')?.childElementCount ?? 0) > 0 && location.href",
    ))
  } finally { page.close() }
}

try {
  await phone.run(['logcat', '-c'])
  await step('First start: the app runs, the page is up, no crash', 'real app', async () => {
    await phone.start()
    const href = await pageUp()
    await sleep(3000)
    await phone.picture('a01-first-start', 'The first screen after a fresh install')
    const crashes = await phone.crashes()
    if (crashes.length) throw new Error(`crash in the log:\n${crashes.join('\n')}`)
    return `page ${href}`
  })

  await step('Closed and started again: the page is up, no crash', 'real app', async () => {
    await phone.close()
    await phone.start()
    const href = await pageUp()
    await sleep(2000)
    await phone.picture('a02-second-start', 'The first screen after closing and starting again')
    const crashes = await phone.crashes()
    if (crashes.length) throw new Error(`crash in the log:\n${crashes.join('\n')}`)
    return `page ${href}`
  })

  await step('The real plugin answers MousseGroups.session()', 'real app, real native part', async () => {
    const page = await phone.page()
    try {
      const answer = await page.evaluate(`(async () => {
        const call = window.Capacitor?.nativePromise
        if (typeof call !== 'function') return { kind: 'no-bridge' }
        const timeout = new Promise((resolve) => setTimeout(() => resolve({ kind: 'timeout' }), 20000))
        const asked = call('MousseGroups', 'session', {}).then(
          (value) => ({ kind: 'answer', value }),
          (error) => ({ kind: 'refused', code: error?.code ?? null, message: String(error?.message ?? error) }),
        )
        return Promise.race([asked, timeout])
      })()`)
      // IDs of this run's emulator profile, if any, are not kept: only whether they are there.
      if (answer?.value) for (const key of ['profileId', 'sessionId']) if (key in answer.value) answer.value[key] = answer.value[key] ? '<present>' : answer.value[key]
      writeFileSync(join(out, 'a-session.json'), JSON.stringify(answer, null, 2) + '\n')
      if (answer?.kind === 'no-bridge' || answer?.kind === 'timeout') throw new Error(`no answer from the plugin: ${JSON.stringify(answer)}`)
      // A refusal is an answer too: the library loaded and spoke. A missing plugin or library would say so in the code.
      if (answer?.kind === 'refused' && /not implemented|UNIMPLEMENTED|not available|unavailable/i.test(`${answer.code} ${answer.message}`)) {
        throw new Error(`the plugin is not there or its library did not load: ${JSON.stringify(answer)}`)
      }
      return JSON.stringify(answer)
    } finally { page.close() }
  })

  // Whether the app has the native library mapped now, read as the app itself. An observation for the report: on a fresh
  // install `session()` reads only the plugin's own state, so it does not by itself show that the library loaded.
  await step('The native library is mapped in the app', 'real app, real native part', async () => {
    const pid = await phone.pid()
    const maps = await phone.shell(`run-as com.ryspa.mousse.client cat /proc/${pid}/maps`).catch((error) => `unreadable: ${error.message}`)
    const libraries = [...new Set(maps.split('\n').map((line) => line.trim().split(/\s+/).pop()).filter((path) => /mousse|uniffi|jnidispatch/i.test(path ?? '')))]
    writeFileSync(join(out, 'a-native-libraries.txt'), (libraries.join('\n') || '(none)') + '\n')
    return libraries.length ? libraries.map((path) => path.split('/').pop()).join(', ') : 'none mapped yet'
  })

  await step('The Groups tab, by a real tap', 'real app', async () => {
    await phone.tap('Groups', 30_000)
    await sleep(2500)
    await phone.picture('a03-groups-tab', 'The Groups tab of a fresh install: no Groups, no profile')
    const crashes = await phone.crashes()
    if (crashes.length) throw new Error(`crash in the log:\n${crashes.join('\n')}`)
    return 'shown'
  })
} catch (error) {
  console.error(`part A stopped: ${error.message}`)
  process.exitCode = 1
} finally {
  writeFileSync(join(out, 'a-steps.json'), JSON.stringify({ steps, pictures: phone.pictures }, null, 2) + '\n')
  for (const one of steps) console.log(`${one.ok ? 'ok  ' : 'FAIL'} ${one.name} [${one.coverage}]: ${one.said}`)
}
