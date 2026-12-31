// TEST ONLY (ci/chat-scroll-check): a bot chat's scroll back in the DEMO build (VITE_FAKE_CONNECTION=1) of the tree
// under test, with olderProbe.ts in src/ui/dev: no computer, no desktop app; the chat is the demo's Pip
// (`?signedIn&screen=bot:node-studio:bot-inbox&olderProbe`) with 150 more made-up messages. Then common.mjs's checks.
//
// node bots.mjs <out> <apk> <tag> <expect json>
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { Phone, sleep } from '../groups-fresh-live/phone.mjs'
import { chatCheck, SYSTEM_THEME } from './common.mjs'

const [outArg, apk, tag, expectJson] = process.argv.slice(2)
if (!expectJson) throw new Error('usage: bots.mjs <out> <apk> <tag> <expect json>')
const expect = JSON.parse(expectJson)
const out = resolve(outArg)
mkdirSync(out, { recursive: true })
const phone = new Phone({ out, apk })
const NEWEST = 'Sure. I need to read your Gmail to sort it, so I asked.'
const TARGET = 'https://localhost/?signedIn&screen=bot:node-studio:bot-inbox&olderProbe'

const facts = { tag, expect, build: 'demo build (VITE_FAKE_CONNECTION=1) with the test-only olderProbe in src/ui/dev', steps: [] }
const record = (what, ok, detail) => {
  facts.steps.push({ what, ok, ...(detail === undefined ? {} : { detail }) })
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail === undefined ? '' : ' ' + JSON.stringify(detail).slice(0, 600)}`)
}
async function check(what, act) {
  try {
    const detail = await act()
    record(what, true, detail)
    return detail
  } catch (error) {
    record(what, false, String(error.message ?? error).slice(0, 1500))
    await phone.picture(`failed-${facts.steps.length}`, `On screen when "${what}" failed`).catch(() => {})
    return undefined
  }
}

let failed
try {
  await phone.freshInstall()
  await phone.run(['logcat', '-c'])
  await phone.shell('cmd uimode night no')
  await phone.start()
  let page = await phone.page()
  await phone.look('the demo bot chat with the probe', 90_000, async () => {
    try {
      if (await page.evaluate('!!window.__olderProbe && document.readyState === "complete" && !!document.querySelector(".m-thread__scroll")')) return true
      if (!(await page.evaluate('location.search')).includes('olderProbe')) await page.evaluate(`(${SYSTEM_THEME}, location.replace(${JSON.stringify(TARGET)}), true)`)
      return false
    } catch { page.close(); page = await phone.page(); return false }
  }, 2000)
  page.close()
  record('the demo opens Pip\'s chat with the probe on', true)
  await sleep(2500)
  await chatCheck({ phone, out, tag, kind: 'bots', probe: 'window.__olderProbe', expect, newest: NEWEST, step: check, record, page: () => phone.page() }).run()
} catch (error) {
  failed = error
  record('the run', false, String(error.message ?? error).slice(0, 600))
  await phone.picture('failed-run', 'On screen when the run failed').catch(() => {})
} finally {
  facts.crashes = await phone.crashes().catch(() => [])
  facts.pictures = phone.pictures
  writeFileSync(join(out, `${tag}.json`), JSON.stringify(facts, null, 2))
  writeFileSync(join(out, `${tag}.md`), [`### ${tag} (demo build)`, '', '| | Step |', '| --- | --- |',
    ...facts.steps.map((one) => `| ${one.ok ? 'ok' : '**FAIL**'} | ${one.what}${one.ok ? '' : ': ' + String(typeof one.detail === 'string' ? one.detail : JSON.stringify(one.detail)).slice(0, 400)} |`),
    ...(facts.crashes.length ? ['', '**The app crashed:**', '```', ...facts.crashes.slice(0, 10), '```'] : [])].join('\n') + '\n')
}
if (failed || facts.crashes.length || facts.steps.some((one) => !one.ok)) process.exit(1)
