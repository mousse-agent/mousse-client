// TEST ONLY (ci/chat-scroll-check): a Group channel's scroll back on the real debug APK, against a real mousse-spaces
// server on the runner. The owner's native client writes 400 made-up messages in #general; the phone, installed fresh,
// joins by link (the steps of scripts/groups-fresh-live/fresh-join.mjs, trimmed), opens #general at its newest message
// and goes through common.mjs's checks.
//
// node groups.mjs <server binary> <client binary> <out> <apk> <pin> <tag> <expect json>
// Older pages are held or failed in the page, at the app's own call to its native Groups plugin (Capacitor's
// nativePromise, over the WebView's debug socket of the debug build): `groups.history` alone, and only after #general
// opened. The native client, the server and everything else are untouched.
import { execFile } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { joinLinkFacts } from '../groups-fresh-live/locator.mjs'
import { Phone, sleep } from '../groups-fresh-live/phone.mjs'
import { Failed, NativeClient, opId, privateAddress, Server } from '../groups-fresh-live/spaces.mjs'
import { chatCheck, SYSTEM_THEME } from './common.mjs'

const [serverBinary, clientBinary, outArg, apk, PIN, tag, expectJson] = process.argv.slice(2)
if (!expectJson) throw new Failed('usage: groups.mjs <server> <client> <out> <apk> <pin> <tag> <expect json>')
const expect = JSON.parse(expectJson)
const out = resolve(outArg)
mkdirSync(out, { recursive: true })
const phone = new Phone({ out, apk })
phone.pin = PIN
const PROMPT = 'Confirm this change in your Group'
const GROUP = 'Harbour Bakery'
const WELCOME = 'Welcome to Harbour Bakery'
const NAME = 'Jo'
const MANY = 400
// Made-up lines; each message ends in "(#n)" so the check knows which one is where.
const LINES = [
  'Sourdough starter is fed, back in four hours.', 'Who has the keys to the cold room today?', 'Croissant dough is in the fridge for tomorrow.',
  'Flour delivery moved to Thursday morning.', 'Can someone cover the counter from 2 to 4?', 'The new oven timer works, finally.',
  'Rye loaves sold out by eleven again.', 'Reminder: deep clean of the mixer on Friday.', 'Order more brown paper bags, we are low.',
  'The café next door wants twenty baguettes daily.', 'Cinnamon buns went in at 6:40.', 'Price board updated for the winter menu.',
  'Lost a tray of scones to the old oven, sorry.', 'Butter supplier says the next batch is late.', 'Great feedback on the seeded loaf today!',
  'Card machine is charging, use the spare one.', 'Holiday rota is pinned in the back room.', 'Taste test for the new pie at closing?',
]
const text = (n) => `${LINES[(n - 1) % LINES.length]} (#${n})`

const facts = { tag, expect, apk: process.env.APK_SHA256 ?? null, steps: [] }
const record = (what, ok, detail) => {
  facts.steps.push({ what, ok, ...(detail === undefined ? {} : { detail }) })
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail === undefined ? '' : ' ' + JSON.stringify(detail).slice(0, 600)}`)
}
/** A setup step: a failure stops the run. */
async function setup(what, act) {
  try {
    const detail = await act()
    record(what, true, detail)
    return detail
  } catch (error) {
    record(what, false, String(error.message ?? error))
    await phone.picture(`failed-${facts.steps.length}`, `On screen when "${what}" failed`).catch(() => {})
    throw error
  }
}
/** A check: a failure is recorded and the next check still runs. */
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

const server = new Server({ binary: resolve(serverBinary), folder: join(out, 'server'), log: join(out, 'server.log') })
const group = { name: GROUP }
let owner
const ownerFolder = join(out, 'mina')
const openOwner = async () => {
  owner = new NativeClient({ binary: resolve(clientBinary), folder: ownerFolder })
  await owner.ready
  const { groups = [] } = await owner.request('groups.list', {})
  const listed = groups.find((one) => one.name === GROUP)
  if (!listed || listed.unreachable) throw new Failed(`the native client lists ${JSON.stringify(groups.map((one) => one.name))}`)
  group.clientId = listed.groupId
  const info = await owner.request('groups.info', { groupId: group.clientId })
  group.general = (info.channels ?? listed.channels ?? []).find((one) => one.isGeneral || one.name === 'general')?.channelId
  return info
}
const stopOwner = async () => { await owner?.stop(); owner = undefined }

async function pasteInto(label, value) {
  const field = await phone.look(`the field "${label}"`, 20_000, async () => phone.field(label, await phone.screen()))
  await phone.shell(`input tap ${field.x} ${field.y}`)
  await sleep(600)
  const page = await phone.page()
  try {
    await page.evaluate('(document.activeElement?.select?.(), true)')
    await page.send('Input.insertText', { text: value })
    const now = await page.evaluate('document.activeElement?.value ?? null')
    if (now !== value) throw new Failed(`the field holds ${JSON.stringify(now)}`)
  } finally { page.close() }
}

// The hook: groups.history only, logged with its `before`, held `holdMs`, failed while `failNext` lasts.
const HOOK = `(() => {
  const cap = window.Capacitor
  if (!cap || typeof cap.nativePromise !== 'function') return 'no Capacitor.nativePromise'
  if (cap.__probe) return 'already'
  const probe = cap.__probe = { holdMs: 0, failNext: 0, log: [] }
  const real = cap.nativePromise.bind(cap)
  cap.nativePromise = async (plugin, method, options) => {
    if (plugin !== 'MousseGroups' || method !== 'request' || options?.method !== 'groups.history') return real(plugin, method, options)
    const entry = { t: Math.round(performance.now()), beforeSeq: String(options.input?.before ?? ''), outcome: 'asked' }
    probe.log.push(entry)
    if (probe.holdMs) await new Promise((r) => setTimeout(r, probe.holdMs))
    if (probe.failNext > 0) {
      probe.failNext -= 1
      entry.done = Math.round(performance.now())
      entry.outcome = 'failed (made to fail by the check, code timeout)'
      throw { code: 'timeout', message: 'made to fail by the check' }
    }
    try {
      const answer = await real(plugin, method, options)
      entry.done = Math.round(performance.now())
      entry.count = Array.isArray(answer?.messages) ? answer.messages.length : null
      entry.outcome = 'answered'
      return answer
    } catch (error) {
      entry.outcome = 'native error ' + String(error?.code ?? error?.message ?? error).slice(0, 60)
      throw error
    }
  }
  return 'installed'
})()`

let failed
try {
  await setup('the server, its Group, and the owner\'s native client writing ' + MANY + ' made-up messages and a welcome in #general', async () => {
    await server.prepare(privateAddress())
    await server.keygen('mina.key')
    Object.assign(group, await server.makeGroup({ name: GROUP, owner: 'Mina', ownerKey: 'mina.key' }))
    await server.start()
    server.provision(ownerFolder, { groups: [group.group], keys: { [group.group]: 'mina.key' } })
    await openOwner()
    if (!group.general) throw new Failed('no #general in the Group')
    const began = Date.now()
    for (let n = 1; n <= MANY; n++) {
      for (let tries = 0; ; tries++) {
        try {
          await owner.request('groups.send', { groupId: group.clientId, channelId: group.general, clientMessageId: opId(), text: text(n), mentions: [] })
          break
        } catch (error) {
          if (tries >= 5) throw error
          await sleep(1000 * (tries + 1))
        }
      }
    }
    await owner.request('groups.send', { groupId: group.clientId, channelId: group.general, clientMessageId: opId(), text: WELCOME, mentions: [] })
    return { seconds: Math.round((Date.now() - began) / 1000) }
  })
  const locator = await setup('the owner issues a one-use invitation', async () => {
    const answer = await owner.request('groups.invite', { groupId: group.clientId, opId: opId(), action: 'invite.issue', purpose: 'member', expires: Date.now() + 60 * 60_000 })
    const link = joinLinkFacts(answer.locator)
    if (link.origin !== `https://${server.address}`) throw new Failed(`the link names ${link.origin}`)
    return answer.locator
  })
  await setup('the app is installed fresh and joins by the link (trust, PIN, name, approved)', async () => {
    await phone.freshInstall()
    await phone.run(['logcat', '-c'])
    await phone.shell('cmd uimode night no')
    await phone.start()
    await phone.look('the first screen', 60_000, () => phone.find('Join a Group with a link'))
    const first = await phone.page()
    try { await first.evaluate(`(${SYSTEM_THEME}, location.reload(), true)`) } finally { first.close() }
    await sleep(3000)
    await phone.tap('Join a Group with a link', 60_000)
    await pasteInto('Invite link', locator)
    await phone.tap('Continue')
    await phone.tap('Check this server', 30_000)
    await phone.tap('Trust this server', 45_000)
    await phone.look('the OS asks for the screen-lock PIN', 30_000, () => phone.says(PROMPT))
    await phone.shell(`input text ${PIN}`)
    await phone.shell('input keyevent 66')
    await phone.look('the OS prompt has gone', 30_000, async () => !(await phone.says(PROMPT)))
    await phone.typeInto('Your name in this Group', NAME)
    await phone.tap('Ask to join')
    await phone.look('the request waits', 45_000, () => phone.says('Your request is waiting for an admin'))
    const { requests = [] } = await owner.request('groups.pending.list', { groupId: group.clientId })
    const mine = requests.filter((one) => one.displayName === NAME)
    if (mine.length !== 1) throw new Failed(`${requests.length} request(s)`)
    const { revision } = await owner.request('groups.info', { groupId: group.clientId })
    await owner.request('groups.pending.decide', { groupId: group.clientId, opId: opId(), expectedRevision: revision, requestId: mine[0].requestId, approve: true })
    await stopOwner()
  })
  await setup('#general opens at its newest message', async () => {
    await phone.look(`#general of ${GROUP} opens`, 90_000, async () => {
      const screen = await phone.screen()
      if (screen.some((node) => node.name.includes(WELCOME))) return true
      const next = ['Open #general', `Expand ${GROUP}`, 'Open Groups', 'Check status'].map((name) => screen.findLast((node) => node.enabled && node.name === name)).find(Boolean)
      if (next) await phone.shell(`input tap ${next.x} ${next.y}`)
    }, 1500)
    // The first page settles (its reads, its kept place) before the hook goes in.
    await sleep(4000)
    const page = await phone.page()
    try {
      const said = await page.evaluate(HOOK)
      if (said !== 'installed') throw new Failed(`the hook: ${said}`)
      return said
    } finally { page.close() }
  })
  await chatCheck({ phone, out, tag, kind: 'groups', probe: 'window.Capacitor.__probe', expect, newest: WELCOME, step: check, record, page: () => phone.page() }).run()
} catch (error) {
  failed = error
} finally {
  facts.crashes = await phone.crashes().catch(() => [])
  await stopOwner().catch(() => {})
  await server.stop().catch(() => {})
  facts.pictures = phone.pictures
  writeFileSync(join(out, `${tag}.json`), JSON.stringify(facts, null, 2))
  writeFileSync(join(out, `${tag}.md`), [`### ${tag}`, '', '| | Step |', '| --- | --- |',
    ...facts.steps.map((one) => `| ${one.ok ? 'ok' : '**FAIL**'} | ${one.what}${one.ok ? '' : ': ' + String(typeof one.detail === 'string' ? one.detail : JSON.stringify(one.detail)).slice(0, 400)} |`),
    ...(facts.crashes.length ? ['', '**The app crashed:**', '```', ...facts.crashes.slice(0, 10), '```'] : [])].join('\n') + '\n')
}
if (failed || facts.crashes.length || facts.steps.some((one) => !one.ok)) process.exit(1)
