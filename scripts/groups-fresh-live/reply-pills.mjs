// mousse-client#570 on a real emulator: the private-reply pill under a Group channel message (ReplyBranch), with the
// real debug APK. The phone joins a Group on a real mousse-spaces server (as fresh-join.mjs does), then:
//   J1 the creator starts a private conversation with the phone's member under a #general message and replies twice:
//      the pill shows; Open opens the conversation; Back returns.
//   J2 the server's port is slowed; the creator posts in #deliveries again and again (each a new Groups list, so the
//      private list is read again). The pill is sampled from the page's own DOM every 25 ms, and pictures are taken.
//   J3 the creator takes the phone out of that conversation: the pill goes and stays gone through more refreshes and a
//      trip to the background.
//   J4 a second conversation under another message; with the port slowed, a refresh is started and the phone is taken
//      out while that read is in flight. Whether the pill comes back from the older answer is recorded.
// node reply-pills.mjs <server binary> <client binary> <out> <apk> <pin> <side: before|after>
//
// What the page did is read from the page (a debug build's WebView socket): the pill's DOM and, passively, the
// Capacitor bridge's calls to the MousseGroups plugin (method and timing only). Taps are adb taps on the screen.
import { execFile } from 'node:child_process'
import { mkdirSync, writeFileSync, readdirSync } from 'node:fs'
import { connect } from 'node:net'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { Phone, sleep } from './phone.mjs'
import { Failed, NativeClient, opId, privateAddress, Server } from './spaces.mjs'
import { createAsCreator, createPrivateUnder, removeFromPrivate, useCreatorCode, watch } from './private.mjs'

const exec = promisify(execFile)
const [serverBinary, clientBinary, outArg, apk, PIN, SIDE] = process.argv.slice(2)
const out = resolve(outArg)
mkdirSync(out, { recursive: true })
const phone = new Phone({ out, apk })
phone.pin = PIN
const PROMPT = 'Confirm this change in your Group'
const GROUP = 'Harbour Bakery'
const WELCOME = 'Welcome to Harbour Bakery'
const NAME = 'Jo'
const FIRST = 'Fresh loaves at 7'
const SECOND = 'Second batch at noon'
const DELAY_MS = Number(process.env.DELAY_MS ?? 400)
const facts = { side: SIDE, steps: [], journeys: {}, network: {} }
const record = (what, ok, detail) => {
  facts.steps.push({ what, ok, ...(detail === undefined ? {} : { detail }) })
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail === undefined ? '' : ' ' + JSON.stringify(detail).slice(0, 800)}`)
}
async function step(what, act) {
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
/** A journey's own result: what was seen and whether it is what #570 expects. Never stops the run. */
async function journey(id, what, act) {
  const began = Date.now()
  try {
    const seen = await act()
    facts.journeys[id] = { what, ...seen, ms: Date.now() - began }
  } catch (error) {
    facts.journeys[id] = { what, error: String(error.message ?? error), ms: Date.now() - began }
    await phone.picture(`${id}-error`, `On screen when ${id} stopped`).catch(() => {})
  }
  console.log(`== ${id} ${JSON.stringify(facts.journeys[id]).slice(0, 1500)}`)
}

// ——— The server side ———
const server = new Server({ binary: resolve(serverBinary), folder: join(out, 'server'), log: join(out, 'server.log') })
const group = { name: GROUP }
let owner
const ownerFolder = join(out, 'mina')
const openOwner = async () => {
  const { groups = [] } = await owner.request('groups.list', {})
  const listed = groups.find((one) => one.name === GROUP)
  if (!listed || listed.unreachable) throw new Failed(`the native client lists ${JSON.stringify(groups.map((one) => one.name))}`)
  group.clientId = listed.groupId
  const info = await owner.request('groups.info', { groupId: group.clientId })
  group.general = (info.channels ?? []).find((one) => one.isGeneral || one.name === 'general')?.channelId
  return info
}
const post = (channelId, text) => owner.request('groups.send', { groupId: group.clientId, channelId, clientMessageId: opId(), text, mentions: [] })

/** TCP connect time to the server's port from the runner: shows the slowdown is in place. */
const connectMs = () => new Promise((done) => {
  const began = Date.now()
  const socket = connect(server.port, server.host, () => { socket.destroy(); done(Date.now() - began) })
  socket.once('error', () => done(-1))
  setTimeout(() => { socket.destroy(); done(-2) }, 10_000)
})
/** The server's port slowed by `ms` each way on loopback (the emulator reaches the runner's own address over lo). */
async function slow(ms) {
  const tc = (...args) => exec('sudo', ['tc', ...args], { timeout: 15_000 })
  await exec('sudo', ['modprobe', 'sch_netem'], { timeout: 15_000 }).catch(() => {})
  await tc('qdisc', 'del', 'dev', 'lo', 'root').catch(() => {})
  await tc('qdisc', 'add', 'dev', 'lo', 'root', 'handle', '1:', 'prio', 'bands', '4', 'priomap', '1', '2', '2', '2', '1', '2', '0', '0', '1', '1', '1', '1', '1', '1', '1', '1')
  await tc('qdisc', 'add', 'dev', 'lo', 'parent', '1:4', 'handle', '40:', 'netem', 'delay', `${ms}ms`)
  await tc('filter', 'add', 'dev', 'lo', 'parent', '1:0', 'protocol', 'ip', 'prio', '1', 'u32', 'match', 'ip', 'dport', String(server.port), '0xffff', 'flowid', '1:4')
  await tc('filter', 'add', 'dev', 'lo', 'parent', '1:0', 'protocol', 'ip', 'prio', '1', 'u32', 'match', 'ip', 'sport', String(server.port), '0xffff', 'flowid', '1:4')
  return { delayEachWayMs: ms, connectMs: await connectMs() }
}
async function fast() {
  await exec('sudo', ['tc', 'qdisc', 'del', 'dev', 'lo', 'root'], { timeout: 15_000 }).catch(() => {})
  return { connectMs: await connectMs() }
}

// ——— The page: the pill's DOM, sampled in the page, and the bridge's plugin calls (passive) ———
let page
async function pageNow() {
  try { if (page && await page.evaluate('1', 5000) === 1) return page } catch { /* reopen */ }
  try { page?.close() } catch { /* gone */ }
  page = await phone.page()
  return page
}
/**
 * Passive: the Capacitor bridge's MousseGroups calls (operation, start, end, outcome) and the Groups events its listeners
 * get (reason only), from the app's first script on. Each call's own resolve/reject/callback is wrapped; nothing it
 * passes or gets is changed. Capacitor 7 answers through a closure (native-bridge.js returnResult), so the stored
 * callbacks are the only place to see answers. Installed before the app's scripts (Page.addScriptToEvaluateOnNewDocument).
 */
const BRIDGE = `(() => {
  const w = window
  if (w.__calls) return
  const calls = w.__calls = { log: [], open: {}, events: [], n: 0 }
  const wrap = (to) => function (plugin, method, options, stored) {
    if (plugin === 'MousseGroups' && stored) {
      const op = (options && options.method) || method
      if (typeof stored.resolve === 'function') {
        const key = ++calls.n, t = Date.now()
        calls.open[key] = [t, op]
        const done = (how) => { delete calls.open[key]; calls.log.push([t, Date.now(), op, how]) }
        const { resolve, reject } = stored
        stored = Object.assign({}, stored, { resolve: (v) => { done('ok'); return resolve(v) }, reject: (e) => { done(String((e && (e.code || e.message)) || 'error').slice(0, 60)); return reject(e) } })
      } else if (typeof stored.callback === 'function') {
        const callback = stored.callback
        stored = Object.assign({}, stored, { callback: (data, error) => {
          try { if (data && typeof data.reason === 'string') calls.events.push([Date.now(), data.reason, data.what || '', data.channelId ? 'channel' : '', data.revision || '']) } catch (e) {}
          return callback(data, error)
        } })
      }
    }
    return to.call(this, plugin, method, options, stored)
  }
  const hook = (cap) => {
    if (!cap || cap.__hooked) return
    cap.__hooked = true
    let current = typeof cap.toNative === 'function' ? wrap(cap.toNative) : undefined
    Object.defineProperty(cap, 'toNative', { configurable: true, enumerable: true, get: () => current, set: (v) => { current = typeof v === 'function' ? wrap(v) : v } })
  }
  if (w.Capacitor) hook(w.Capacitor)
  else {
    let value
    Object.defineProperty(w, 'Capacitor', { configurable: true, enumerable: true, get: () => value, set: (v) => { value = v; hook(v) } })
  }
})()`
/** The app's page loaded again with BRIDGE in place before its own scripts: right after a fresh install, nothing lost. */
async function hookBridge() {
  const p = await phone.page()
  try {
    await p.send('Page.enable')
    await p.send('Page.addScriptToEvaluateOnNewDocument', { source: BRIDGE })
    await p.send('Page.reload', { ignoreCache: false })
    await sleep(4000)
    return await p.evaluate('({ hooked: !!window.__calls, capacitor: !!window.Capacitor, toNative: typeof window.Capacitor?.toNative })')
  } finally { p.close() }
}

const SAMPLER = `(() => {
  const w = window
  if (!w.__pills) {
    w.__pills = { log: [], last: -1 }
    const read = () => [...document.querySelectorAll('button.mg-branch')].map((b) => (b.getAttribute('aria-label') || '') + ' | ' + b.innerText.replace(/\\s+/g, ' ').trim())
    setInterval(() => {
      const now = read(), key = now.join(' / ')
      if (key !== w.__pills.lastKey) { w.__pills.lastKey = key; w.__pills.log.push([Date.now(), now.length, key]) }
    }, 25)
  }
  return { sampler: true, bridge: !!w.__calls }
})()`
async function watchPage() { return (await pageNow()).evaluate(SAMPLER) }
async function resetLog() { const p = await pageNow(); await p.evaluate(SAMPLER); return p.evaluate('Date.now()') }
async function pillsNow() { const p = await pageNow(); await p.evaluate(SAMPLER); return p.evaluate(`[...document.querySelectorAll('button.mg-branch')].map((b) => ({ label: b.getAttribute('aria-label'), text: b.innerText.replace(/\\s+/g, ' ').trim(), faces: b.querySelectorAll('.mg-branch__face').length }))`) }
async function logs() { const p = await pageNow(); return p.evaluate('({ pills: window.__pills?.log ?? [], calls: window.__calls?.log ?? [], events: window.__calls?.events ?? [], open: Object.values(window.__calls?.open ?? {}), now: Date.now() })') }
/** What the page heard and asked from `from` (phone ms) on: Groups events, and plugin calls other than the watch's own. */
async function heard(from) {
  const { calls, events, open, now } = await logs()
  return {
    events: events.filter(([t]) => t >= from).map(([t, reason, what, ch, rev]) => `+${t - from}ms ${reason}${what ? ':' + what : ''}${ch ? ' (channel)' : ''}${rev ? ' rev ' + rev : ''}`),
    calls: calls.filter(([a]) => a >= from).map(([a, b, op, ok]) => `+${a - from}ms ${op} ${b - a}ms ${ok}`),
    stillOpen: open.filter(([t]) => now - t > 3000).map(([t, op]) => `${op} open ${now - t}ms`),
  }
}
/** The phone's clock minus the runner's, measured at a round trip's midpoint. */
async function skew() {
  const p = await pageNow()
  const a = Date.now(); const t = await p.evaluate('Date.now()'); const b = Date.now()
  return t - Math.round((a + b) / 2)
}
async function waitPills(what, ms, test) {
  const end = Date.now() + ms
  for (;;) {
    const now = await pillsNow().catch(() => undefined)
    if (now && test(now)) return now
    if (Date.now() > end) throw new Failed(`${what}: not within ${ms / 1000} s (pills: ${JSON.stringify(now)})`)
    await sleep(250)
  }
}

/** Screen frames, as fast as adb gives them, until stopped; for a GIF. */
function frames(name) {
  const folder = join(out, `frames-${name}`)
  mkdirSync(folder, { recursive: true })
  let on = true, n = 0
  const done = (async () => {
    while (on) {
      const png = await phone.run(['exec-out', 'screencap', '-p'], { binary: true, timeout: 10_000 }).catch(() => undefined)
      if (png) writeFileSync(join(folder, `${String(++n).padStart(4, '0')}-${Date.now()}.png`), png)
    }
  })()
  return { stop: async () => { on = false; await done; return { folder, frames: n } } }
}
/** The frames as a GIF, each shown for the time it really took, the runner time written on it. */
async function gif(folder, name) {
  const files = readdirSync(folder).filter((f) => f.endsWith('.png')).sort()
  if (files.length < 2) return undefined
  const times = files.map((f) => Number(f.split('-')[1].replace('.png', '')))
  const list = files.map((f, i) => `file '${join(folder, f)}'\nduration ${Math.max(0.05, ((times[i + 1] ?? times[i] + 500) - times[i]) / 1000).toFixed(3)}`).join('\n') + `\nfile '${join(folder, files.at(-1))}'\n`
  writeFileSync(join(folder, 'list.txt'), list)
  const target = join(out, `${name}.gif`)
  await exec('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', join(folder, 'list.txt'), '-vf', 'scale=360:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128[p];[b][p]paletteuse=dither=bayer', '-loop', '0', target], { timeout: 180_000 })
  return target
}

// ——— The phone joins (from fresh-join.mjs) ———
async function pasteInto(label, text) {
  const field = await phone.look(`the field "${label}"`, 20_000, async () => phone.field(label, await phone.screen()))
  await phone.shell(`input tap ${field.x} ${field.y}`)
  await sleep(600)
  const p = await phone.page()
  try {
    await p.evaluate('(document.activeElement?.select?.(), true)')
    await p.send('Input.insertText', { text })
    const value = await p.evaluate('document.activeElement?.value ?? null')
    if (value !== text) throw new Failed(`the field holds ${JSON.stringify(value)}, not the link`)
  } finally { p.close() }
}
async function answerPin() {
  await phone.look('the OS asks for the screen-lock PIN', 30_000, () => phone.says(PROMPT))
  await phone.shell(`input text ${PIN}`)
  await phone.shell('input keyevent 66')
  await phone.look('the OS prompt has gone', 30_000, async () => !(await phone.says(PROMPT)))
}
async function openChannel() {
  await phone.look(`#general of ${GROUP} opens`, 60_000, async () => {
    const screen = await phone.screen()
    if (screen.some((node) => node.name === WELCOME || node.name.includes(WELCOME))) return true
    const next = ['Open #general', `Expand ${GROUP}`, 'Open Groups', 'Check status'].map((name) => screen.findLast((node) => node.enabled && node.name === name)).find(Boolean)
    if (next) await phone.shell(`input tap ${next.x} ${next.y}`)
  }, 1500)
}
async function joinGroup() {
  const locator = await step('the owner issues a one-use invitation', async () => {
    const answer = await owner.request('groups.invite', { groupId: group.clientId, opId: opId(), action: 'invite.issue', purpose: 'member', expires: Date.now() + 60 * 60_000 })
    return answer.locator
  })
  await step('the app is installed fresh and started', async () => {
    await phone.freshInstall()
    await phone.run(['logcat', '-c'])
    await phone.start()
    await phone.look('the first screen is up', 60_000, () => phone.find('Join a Group with a link'))
  })
  await step('the page is loaded again with the bridge watched from its first script (passive)', async () => {
    const hooked = await hookBridge()
    await phone.look('the first screen is up again', 60_000, () => phone.find('Join a Group with a link'))
    return hooked
  })
  await step('the link is pasted, the server checked and trusted with the PIN', async () => {
    await phone.tap('Join a Group with a link')
    await phone.look('the "Invite link" field', 60_000, async () => phone.field('Invite link', await phone.screen()))
    await pasteInto('Invite link', locator)
    await phone.tap('Continue')
    await phone.look('"This phone doesn’t know this server yet"', 30_000, () => phone.says('This phone doesn’t know this server yet'))
    await phone.tap('Check this server')
    await phone.look('"Trust this server"', 45_000, () => phone.find('Trust this server'))
    await phone.tap('Trust this server')
    await answerPin()
    await phone.look('"Join a Group on"', 45_000, () => phone.says('Join a Group on'))
  })
  await step('the name typed, "Ask to join"; the owner lets Jo in', async () => {
    await phone.typeInto('Your name in this Group', NAME)
    await phone.tap('Ask to join')
    await phone.look('the request waits', 45_000, () => phone.says('Your request is waiting for an admin'))
    const { requests = [] } = await owner.request('groups.pending.list', { groupId: group.clientId })
    const mine = requests.filter((one) => one.displayName === NAME)
    if (mine.length !== 1) throw new Failed(`${requests.length} request(s)`)
    const { revision } = await owner.request('groups.info', { groupId: group.clientId })
    await owner.request('groups.pending.decide', { groupId: group.clientId, opId: opId(), expectedRevision: revision, requestId: mine[0].requestId, approve: true })
  })
  await step('the phone is in: #general opens with the welcome', async () => {
    await openChannel()
    await phone.picture(`${SIDE}-00-in-general`, '#general on the phone after joining')
  })
  return step('the owner reads Jo\'s member ID and makes #deliveries with Jo', async () => {
    const info = await owner.request('groups.info', { groupId: group.clientId })
    const jo = (info.members ?? []).find((one) => one.name === NAME || one.displayName === NAME)
    if (!jo) throw new Failed('no member Jo')
    const ownerId = (await owner.request('groups.private.channels', { groupId: group.clientId })).memberId
    const { channelId } = await owner.request('groups.channels.create', { groupId: group.clientId, opId: opId(), expectedRevision: info.revision, name: 'deliveries', memberIds: [ownerId, jo.memberId], botIds: [] })
    group.deliveries = channelId
    await owner.request('groups.unwatch', { groupId: group.clientId }).catch(() => {})
    await watch(owner, group.clientId)
    return { jo: jo.memberId }
  })
}

/** The transitions of the pill count in a log, from `from` (phone time) on: [phone ms after from, count]. */
const transitions = (log, from) => {
  const before = log.filter(([t]) => t < from).at(-1)
  return [...(before ? [[from, before[1], '(at start) ' + before[2]]] : []), ...log.filter(([t]) => t >= from)].map(([t, n, key]) => ({ atMs: t - from, count: n, what: key.slice(0, 160) }))
}

let failed
try {
  await step('the server; the owner\'s native client claims it with its creator code, makes the Group (local authority) and writes a welcome', async () => {
    await server.prepare(privateAddress())
    useCreatorCode(server)
    await server.start()
    server.provision(ownerFolder, { groups: [] })
    owner = new NativeClient({ binary: resolve(clientBinary), folder: ownerFolder })
    await owner.ready
    await createAsCreator(server, owner, { name: GROUP, display: 'Mina' })
    await openOwner()
    await watch(owner, group.clientId)
    await post(group.general, WELCOME)
    return { address: server.address }
  })
  const { jo } = await joinGroup()
  await step('the page is watched: the pill sampled every 25 ms, the plugin calls timed', async () => {
    await sleep(4000) // the app asks groups.private.channels as the channel opens: the phone's seal key is announced
    return watchPage()
  })

  await journey('J1', 'Pill shows; Open opens the conversation; Back returns', async () => {
    const made = await createPrivateUnder(owner, { groupId: group.clientId, channelId: group.general, memberId: jo, text: FIRST, start: 'Can you hold two loaves for me?', replies: ['Sure, set aside', 'Pick up by 9'] })
    const joUnsealed = made.unsealed.some((one) => one.memberId === jo)
    facts.first = made
    const pills = await waitPills('the pill shows', 60_000, (now) => now.length >= 1)
    await sleep(800)
    const shot = await phone.picture(`${SIDE}-J1-pill`, `The pill under "${FIRST}"`)
    const node = shot.findLast((one) => /private repl(y|ies)/.test(one.name))
    if (!node) throw new Failed('no pill in the accessibility tree')
    await phone.shell(`input tap ${node.x} ${node.y}`)
    const opened = await phone.look('the private conversation opens with its replies', 30_000, async () => {
      const screen = await phone.screen()
      return screen.some((one) => one.name === 'Private conversation') && screen.some((one) => one.name.includes('Pick up by 9')) ? screen : undefined
    })
    await sleep(600)
    await phone.picture(`${SIDE}-J1-open`, 'Open: the private conversation with its replies')
    const back = opened.findLast((one) => one.name === 'Back' && one.enabled)
    await phone.shell(`input tap ${back.x} ${back.y}`)
    await phone.look('back in #general with the pill', 30_000, async () => {
      const screen = await phone.screen()
      return !screen.some((one) => one.name === 'Private conversation') && screen.some((one) => one.name.includes(FIRST)) && screen.some((one) => /private repl(y|ies)/.test(one.name))
    })
    await sleep(600)
    await phone.picture(`${SIDE}-J1-back`, 'Back in #general, the pill still under the message')
    return { pass: pills.length === 1 && /2 replies|3 replies/.test(pills[0].text) && !joUnsealed, pill: pills[0], joUnsealed, conversationTexts: opened.filter((one) => /loaves|set aside|Pick up/.test(one.name)).map((one) => one.name) }
  })

  /** The app to the background for `ms` and back, as a person switching apps: the return reads the Groups list anew. */
  const awayAndBack = async (ms = 3000) => {
    await phone.shell('input keyevent KEYCODE_HOME')
    await sleep(ms)
    await phone.shell('monkey -p com.ryspa.mousse.client -c android.intent.category.LAUNCHER 1 > /dev/null')
  }
  /** What one trigger brought: the plugin's private-list reads that began and the pill's lowest count meanwhile. */
  const after = async (from, label, act, settle = 9000) => {
    const began = await skew().then((s) => Date.now() + s)
    await act()
    await sleep(settle)
    const { pills, calls, events } = await logs()
    const reads = calls.filter(([a, , op]) => a >= began && op === 'groups.private.list').map(([a, b, , ok]) => `+${a - from}ms took ${b - a}ms ${ok}`)
    const seen = transitions(pills, began)
    const zero = seen.filter((one) => one.count === 0)
    return { trigger: label, events: events.filter(([t]) => t >= began).map(([t, reason, what]) => `+${t - from}ms ${reason}${what ? ':' + what : ''}`), privateListReads: reads, pillCounts: [...new Set(seen.map((one) => one.count))], dips: zero.length, firstDipAtMs: zero[0] ? zero[0].atMs + began - from : null }
  }

  await journey('J2', `Slow re-reads (server port +${DELAY_MS} ms each way): does the pill stay?`, async () => {
    await waitPills('the pill is there before', 20_000, (now) => now.length === 1)
    const from = await resetLog()
    const network = await slow(DELAY_MS)
    const film = frames(`${SIDE}-J2`)
    const triggers = []
    try {
      await sleep(1000)
      triggers.push(await after(from, 'creator posts in #deliveries (another channel)', () => post(group.deliveries, 'Van update 1')))
      for (let n = 1; n <= 4; n++) triggers.push(await after(from, `creator posts in #general, the open channel; the phone reads it (${n})`, () => post(group.general, `Oven ${n} is hot`), 10_000))
    } finally {
      facts.network.J2 = { ...network, after: await fast() }
    }
    const film_ = await film.stop()
    const { pills } = await logs()
    const seen = transitions(pills, from)
    const reads = triggers.reduce((n, one) => n + one.privateListReads.length, 0)
    const dips = seen.filter((one) => one.count === 0).length
    const picture = await gif(film_.folder, `${SIDE}-J2-slow-rereads`)
    await phone.picture(`${SIDE}-J2-end`, 'After the slowed re-reads')
    const banner = await phone.says('check who can read').catch(() => null)
    return { pass: reads > 0 && dips === 0, cantCheckBannerAtEnd: banner, privateListReads: reads, pillDisappeared: dips, triggers, heard: await heard(from), transitions: seen, frames: film_.frames, gif: picture && picture.split('/').at(-1) }
  })

  await journey('J3', 'Permission loss: the phone is taken out of the conversation', async () => {
    await fast()
    const from = await resetLog()
    const s = await skew()
    const t0 = Date.now()
    const removed = await removeFromPrivate(owner, { groupId: group.clientId, conversationId: facts.first.conversationId, channelId: group.general })
    const committedMs = Date.now() - t0
    let goneMs = null
    for (const end = Date.now() + 30_000; Date.now() < end;) {
      if ((await pillsNow()).length === 0) { goneMs = Date.now() - t0; break }
      await sleep(250)
    }
    await phone.picture(`${SIDE}-J3-30s-after-removal`, `30 s after the phone was taken out (pill ${goneMs === null ? 'still there' : 'gone'})`)
    const atStart = transitions((await logs()).pills, from)[0]
    const heardOnRemoval = await heard(from)
    const rereads = []
    for (let n = 1; n <= 2; n++) rereads.push(await after(from, `creator posts in #general; the phone reads it (${n})`, () => post(group.general, `Oven check ${n}`), 10_000))
    await phone.picture(`${SIDE}-J3-after-rereads`, 'After two plain re-reads')
    const ret = await after(from, 'app to the background 5 s and back', () => awayAndBack(5000), 15_000)
    await phone.picture(`${SIDE}-J3-after-return`, 'Back from the background')
    rereads.push(ret)
    const end = await pillsNow()
    await phone.picture(`${SIDE}-J3-end`, 'After more refreshes')
    const { pills } = await logs()
    const seen = transitions(pills, from)
    const firstGone = seen.findIndex((one) => one.count === 0)
    const cameBack = firstGone >= 0 && seen.slice(firstGone).some((one) => one.count > 0)
    return { pass: (atStart?.count ?? 0) > 0 && end.length === 0 && !cameBack, pillAtStart: atStart?.count, rereads, removed, commitMs: committedMs, pillGoneWithin30sAfterMs: goneMs, heardOnRemoval, onReturn: ret, cameBack, atEnd: end, transitions: seen, skewMs: s }
  })

  await journey('J4', 'Stale result: taken out while a slowed re-read is in flight', async () => {
    const made = await createPrivateUnder(owner, { groupId: group.clientId, channelId: group.general, memberId: jo, text: SECOND, start: 'Rye or wheat?', replies: ['Rye please', 'Two of them'] })
    facts.second = made
    await waitPills('a pill under the second message', 60_000, (now) => now.length >= 1).catch(() => {})
    await phone.picture(`${SIDE}-J4-pill`, `Before: the pill under "${SECOND}"`)
    const start = await pillsNow()
    const from = await resetLog()
    const s = await skew()
    const network = await slow(DELAY_MS)
    const film = frames(`${SIDE}-J4`)
    const marks = {}
    try {
      await sleep(1000)
      marks.triggerAt = Date.now() + s - from
      await post(group.general, 'Rye is proving')
      // The read of it reloads the list and reads the private list again; once that read is in flight (seen on the
      // bridge), the phone is taken out.
      for (const end = Date.now() + 20_000; ;) {
        const { open, now } = await logs()
        const inFlight = open.find(([, op]) => op === 'groups.private.list')
        if (inFlight) { marks.readInFlightForMs = now - inFlight[0]; break }
        if (Date.now() > end) { marks.readInFlightForMs = null; break }
        await sleep(100)
      }
      marks.removeAt = Date.now() + s - from
      marks.removed = await removeFromPrivate(owner, { groupId: group.clientId, conversationId: made.conversationId, channelId: group.general })
      marks.removeCommittedAt = Date.now() + s - from
      await sleep(20_000)
    } finally {
      facts.network.J4 = { ...network, after: await fast() }
    }
    const ret = await after(from, 'app to the background 3 s and back, at normal speed', () => awayAndBack(3000), 10_000)
    const film_ = await film.stop()
    const { pills } = await logs()
    const seen = transitions(pills, from)
    const end = await pillsNow()
    await phone.picture(`${SIDE}-J4-end`, 'At the end')
    const picture = await gif(film_.folder, `${SIDE}-J4-stale`)
    const reappeared = seen.some((one, i) => i > 0 && one.count > seen[i - 1].count && one.atMs > marks.removeAt)
    return { pass: end.length === 0 && !reappeared, atStart: start, atEnd: end, reappearedAfterRemovalBegan: reappeared, marks, onReturn: ret, heard: await heard(from), transitions: seen, frames: film_.frames, gif: picture && picture.split('/').at(-1), skewMs: s }
  })
} catch (error) {
  failed = error
} finally {
  await fast().catch(() => {})
  facts.bridge = await logs().catch((error) => String(error.message ?? error))
  facts.crashes = await phone.crashes().catch(() => [])
  try { page?.close() } catch { /* gone */ }
  await owner?.stop().catch(() => {})
  await server.stop().catch(() => {})
  writeFileSync(join(out, 'reply-pills.json'), JSON.stringify({ ...facts, pictures: phone.pictures }, null, 2))
  const j = facts.journeys
  const lines = [`## #570 reply pills on the emulator: ${SIDE} APK`, '',
    ...facts.steps.map((one) => `- ${one.ok ? 'ok' : '**FAIL**'} ${one.what}${one.ok ? '' : ': ' + one.detail}`), '',
    '| Journey | Expected by #570 | Detail |', '| --- | --- | --- |',
    ...Object.entries(j).map(([id, one]) => `| ${id} ${one.what} | ${one.error ? 'error' : one.pass ? 'yes' : '**no**'} | ${(one.error ?? JSON.stringify({ ...one, what: undefined, transitions: undefined })).slice(0, 700).replace(/\|/g, '/')} |`),
    ...(facts.crashes.length ? ['', '**The app crashed:**', '```', ...facts.crashes.slice(0, 20), '```'] : [])]
  writeFileSync(join(out, 'reply-pills.md'), lines.join('\n') + '\n')
}
if (failed || facts.crashes.length) process.exit(1)
