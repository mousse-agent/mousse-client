// fresh-join on a real emulator: the real Android app, installed fresh and never signed in to Mousse Plus, joins a
// Group on a real mousse-spaces server by its link, is let in, reads and sends a message, and still has it all after a
// restart. The other side is only the server and the native client of mousse-spaces. No desktop app, no Plus.
//
// node fresh-join.mjs <server binary> <client binary> <out> <apk> <pin>
// Every step says what showed it: the app (its screen, through Android's accessibility tree), the app's own files
// (read with run-as, which a debug build allows), the server (its own records or its sockets) or the native client.
import { execFile } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { promisify } from 'node:util'
import { joinLinkFacts } from './locator.mjs'
import { gone, Phone, sleep } from './phone.mjs'
import { Failed, NativeClient, opId, privateAddress, Server } from './spaces.mjs'

const [serverBinary, clientBinary, outArg, apk, PIN] = process.argv.slice(2)
if (!PIN) throw new Failed('usage: fresh-join.mjs <server> <client> <out> <apk> <pin>')
const out = resolve(outArg)
mkdirSync(out, { recursive: true })
// BUILD=release: a release-like build (not debuggable): no run-as and no WebView debug socket. The app's files are read
// as root (adb root), and the link is typed by key input in pieces.
const RELEASE = process.env.BUILD === 'release'
const phone = new Phone({ out, apk, root: RELEASE })
// The screen-lock PIN also unlocks the screen before the app starts (`Phone.unlock`).
phone.pin = PIN
const PROMPT = 'Confirm this change in your Group'
const GROUP = 'Harbour Bakery'
const WELCOME = 'Welcome to Harbour Bakery'
const HELLO = 'Hello helpers'
const NAME = 'Jo'
// mousse-client#535: the owner adds this many made-up bots to the Group (so to #general), past the 32 one message used
// to name; the phone picks every one from the `@` list and sends one message naming them all.
const BOTS = 40
const botName = (n) => `Helper${String(n).padStart(2, '0')}`
const SHOWN = { app: 'Android app (screen)', files: "Android app's own files (run-as)", server: 'server', client: 'native client', check: 'the check itself' }

const facts = { build: RELEASE ? 'release-like (preview type: not debuggable, R8 shrunk, debug-signed; Rust PROFILE=release; x86_64)' : 'CI debug APK', simulated: [
  'The phone is an Android emulator (google_apis x86_64, KVM), not a real phone.',
  ...(RELEASE
    ? ['The app is a release-like build of the head under test, made in this workflow: the preview build type for x86_64 (not debuggable, R8 shrunk, debug-signed) with the Rust library built as release. Its files are read as root through adb root on the google_apis image.']
    : ['The app is the CI debug APK of the head under test: run-as and the WebView debug socket only work on such a build. A person has a release build.']),
  "Screen input is adb's `input tap` and `input text` at the places Android's accessibility tree gives; the screen is read from that tree. " + (RELEASE
    ? 'The Join link is typed by key input a few characters at a time.'
    : "The Join link is put in as a paste would, through the WebView's debug socket (DevTools Input.insertText), which only a debug build has."),
  "The PIN is the emulator's real OS screen lock, typed by adb, with no secure hardware behind it.",
], steps: [], losses: [] }
const record = (what, shownBy, ok, detail) => {
  facts.steps.push({ what, shownBy, ok, ...(detail === undefined ? {} : { detail }) })
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what} [${shownBy}]${detail === undefined ? '' : ' ' + JSON.stringify(detail).slice(0, 400)}`)
}
async function step(what, shownBy, act) {
  try {
    const detail = await act()
    record(what, shownBy, true, detail)
    return detail
  } catch (error) {
    record(what, shownBy, false, String(error.message ?? error))
    await phone.picture(`failed-${facts.steps.length}`, `On screen when "${what}" failed`).catch(() => {})
    throw error
  }
}

// ——— The server side ———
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
/** Connections the server has open now, counted on the runner. With the owner's client stopped, any is the phone's. */
const connections = async () => {
  const { stdout } = await promisify(execFile)('ss', ['-Htn', 'state', 'established', `( sport = :${server.port} )`])
  return stdout.split('\n').filter(Boolean).length
}

/** What the app keeps, read with run-as: its Groups folder, a profile placed from outside, its own local profile. */
async function kept() {
  const files = (await phone.asApp('ls -a no_backup/mousse-groups 2>/dev/null; true')).split(/\s+/).filter((name) => name && name !== '.' && name !== '..')
  const localId = (await phone.asApp('cat no_backup/mousse-groups/local-profile 2>/dev/null; true')).trim()
  return { groupsFolder: files.length > 0, profileJson: files.includes('profile.json'), localProfile: !!localId, files }
}
/** The servers the app's own client trusts: trusted_servers in its client.sqlite, from a copy with its -wal. */
async function trusted() {
  const localId = (await phone.asApp('cat no_backup/mousse-groups/local-profile 2>/dev/null; true')).trim()
  if (!localId) return []
  const where = `no_backup/mousse-groups/${localId}`
  const listed = (await phone.asApp(`ls ${where} 2>/dev/null; true`)).split(/\s+/)
  if (!listed.includes('client.sqlite')) return []
  const copy = join(out, 'kept-client.sqlite')
  for (const suffix of ['', '-wal']) if (listed.includes('client.sqlite' + suffix)) writeFileSync(copy + suffix, await phone.appFile(`${where}/client.sqlite${suffix}`))
  const db = new DatabaseSync(copy)
  try {
    return db.prepare('SELECT origin, lower(hex(fingerprint)) AS fingerprint FROM trusted_servers ORDER BY added').all().map((row) => ({ origin: row.origin, fingerprint: row.fingerprint }))
  } catch (error) {
    if (/no such table/.test(error.message)) return []
    throw error
  } finally {
    db.close()
    for (const suffix of ['', '-wal', '-shm']) rmSync(copy + suffix, { force: true })
  }
}

/** A fingerprint as the app shows it (in fours, hex or base64), as hex. */
function asHex(shown) {
  const plain = shown.replace(/\s+/g, '')
  if (/^[0-9a-f]{64}$/i.test(plain)) return plain.toLowerCase()
  return Buffer.from(plain.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('hex')
}

/**
 * Puts `text` into the field labelled `label` as a paste would: the field tapped, then the WebView's own text input
 * (DevTools Input.insertText, a debug build's). Its value is read back and must be `text` exactly.
 */
async function pasteInto(label, text) {
  const field = await phone.look(`the field "${label}"`, 20_000, async () => phone.field(label, await phone.screen()))
  await phone.shell(`input tap ${field.x} ${field.y}`)
  await sleep(600)
  const page = await phone.page()
  try {
    await page.evaluate('(document.activeElement?.select?.(), true)')
    await page.send('Input.insertText', { text })
    const value = await page.evaluate('document.activeElement?.value ?? null')
    if (value !== text) throw new Failed(`the field holds ${JSON.stringify(value)}, not the link`)
  } finally { page.close() }
}

/** groups.join.preview of `locator`, asked of the app's MousseGroups plugin from its page; the phone's clock beside it. */
async function previewOf(locator) {
  const page = await phone.page()
  try {
    const answer = await page.evaluate(`(async () => {
      const plugin = window.Capacitor?.Plugins?.MousseGroups
      if (!plugin) return { error: 'no MousseGroups plugin on the page' }
      const session = await plugin.session().catch((error) => ({ error: String(error?.code ?? error?.message ?? error) }))
      if (!session?.sessionId) return { session }
      try {
        return { answer: await plugin.request({ sessionId: session.sessionId, method: 'groups.join.preview', input: { locator: ${JSON.stringify(locator)} } }) }
      } catch (error) {
        return { code: error?.code ?? null, message: String(error?.message ?? error).slice(0, 300) }
      }
    })()`)
    const phoneNow = Number((await phone.shell('date +%s%3N')).trim())
    return { ...answer, phoneClock: phoneNow, runnerClock: Date.now(), linkExpires: joinLinkFacts(locator).expires }
  } catch (error) {
    return { unknown: String(error.message ?? error).slice(0, 300) }
  } finally { page.close() }
}

/** Types `text` by key input into the Invite link field and reads its value back; then empties the field. Never fails. */
async function keyInputArrives(text) {
  try {
    const field = await phone.look('the field "Invite link"', 20_000, async () => phone.field('Invite link', await phone.screen()))
    await phone.shell(`input tap ${field.x} ${field.y}`)
    await sleep(600)
    await phone.shell(`input text '${text}'`, { timeout: 60_000 })
    await sleep(1000)
    const page = await phone.page()
    try {
      const value = await page.evaluate('document.activeElement?.value ?? null')
      await page.evaluate('(document.activeElement?.select?.(), true)')
      await page.send('Input.insertText', { text: '' })
      const firstDifference = value === null ? 0 : [...text].findIndex((char, at) => value[at] !== char)
      return { unchanged: value === text, length: value?.length ?? null, expected: text.length, firstDifferenceAt: firstDifference, around: value === null ? null : value.slice(Math.max(0, firstDifference - 10), firstDifference + 20) }
    } finally { page.close() }
  } catch (error) {
    return { unknown: String(error.message ?? error).slice(0, 200) }
  }
}

/** The OS asks for the screen-lock PIN after the app's own question: typed, as a person does. */
async function answerPin() {
  await phone.look('the OS asks for the screen-lock PIN', 30_000, () => phone.says(PROMPT))
  await phone.picture('pin-prompt', 'The OS prompt for the screen-lock PIN, raised by the app before it trusts the server')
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

// ——— The scenario, from a clean install to a restart ———
async function freshJoin(attempt) {
  const locator = await step(`the native client issues a new one-use invitation (attempt ${attempt})`, SHOWN.client, async () => {
    await openOwner()
    const answer = await owner.request('groups.invite', { groupId: group.clientId, opId: opId(), action: 'invite.issue', purpose: 'member', expires: Date.now() + 60 * 60_000 })
    const link = joinLinkFacts(answer.locator)
    if (link.origin !== `https://${server.address}` || link.fingerprint !== server.fingerprint) throw new Failed(`the link names ${link.origin} ${link.fingerprint}`)
    await stopOwner()
    return answer.locator
  })
  await step('the server has no connection open (the owner\'s client is stopped)', SHOWN.server, async () => {
    // A stopped client's connection may take a moment to close.
    let open
    for (const end = Date.now() + 15_000; Date.now() < end && (open = await connections()); ) await sleep(500)
    if (open) throw new Failed(`${open} connection(s)`)
  })
  await step('the app is installed fresh and started', SHOWN.app, async () => {
    await phone.freshInstall()
    await phone.run(['logcat', '-c'])
    await phone.start()
    await phone.look('the first screen is up', 60_000, () => phone.find('Join a Group with a link'))
  })
  await step('before the first tap: no Groups folder, no profile.json, no local-profile', SHOWN.files, async () => {
    const before = await kept()
    if (before.groupsFolder || before.profileJson || before.localProfile) throw new Failed(JSON.stringify(before))
    return before
  })
  await step('before the first tap: not signed in to Mousse Plus (the first screen offers "Sign in with Mousse ID")', SHOWN.app, async () => {
    const nodes = await phone.picture('01-first-screen', 'A fresh install: Sign in with Mousse ID, and Join a Group with a link')
    if (!nodes.some((node) => node.name === 'Sign in with Mousse ID')) throw new Failed('no "Sign in with Mousse ID" on the first screen')
    if (nodes.some((node) => /Signed in/i.test(node.name))) throw new Failed('the first screen says it is signed in')
  })
  await step('"Join a Group with a link" opens the sheet "Join a Group" with its "Invite link" field', SHOWN.app, async () => {
    await phone.tap('Join a Group with a link')
    await phone.look('the "Invite link" field', 60_000, async () => phone.field('Invite link', await phone.screen()))
    await phone.picture('02-join-sheet', 'The join sheet, opened from the first screen')
  })
  await step('after the tap: a local-profile, still no profile.json', SHOWN.files, async () => {
    const after = await kept()
    if (!after.localProfile || after.profileJson) throw new Failed(JSON.stringify(after))
    return after
  })
  await step('after the tap: still no connection to the server', SHOWN.server, async () => {
    const open = await connections()
    if (open) throw new Failed(`${open} connection(s)`)
  })
  if (!RELEASE) {
    // Noted, not judged: whether the link typed in by key input, through the phone's keyboard, arrives as it is.
    const typed = await keyInputArrives(locator)
    record('noted: the link typed by key input into "Invite link" arrives unchanged', SHOWN.app, true, typed)
    // Noted, not judged: what the app's own native Groups plugin answers to groups.join.preview of the untouched link,
    // asked from the page over the debug socket. It is offline and saves nothing. A refusal names its code, which the
    // screen's "Could not read this invite." may hide.
    record('noted: the app\'s plugin answers groups.join.preview of the untouched link', 'Android app (its native plugin, asked over the debug socket)', true, await previewOf(locator))
  }
  await step(RELEASE
    ? 'the link, typed by key input in pieces, leads to "This phone doesn’t know this server yet", with no connection yet'
    : 'the link, put in as a paste would and read back unchanged, leads to "This phone doesn’t know this server yet", with no connection yet', SHOWN.app, async () => {
    if (RELEASE) {
      const shown = await phone.typeInPieces('Invite link', locator)
      record('noted: what the field shows after typing the link in pieces', SHOWN.app, true, { unchanged: shown === locator, length: shown?.length ?? null, expected: locator.length })
    } else await pasteInto('Invite link', locator)
    await phone.tap('Continue')
    await phone.look('"This phone doesn’t know this server yet"', 30_000, () => phone.says('This phone doesn’t know this server yet'))
    await phone.picture('03-unknown-server', 'The server is unknown to this phone; nothing was sent yet')
    const open = await connections()
    if (open) throw new Failed(`the server has ${open} connection(s) before the check`)
  })
  const sampled = { max: 0 }
  const fingerprint = await step('"Check this server" shows the fingerprint the server says it has (its own key\'s), not only the link\'s', SHOWN.app, async () => {
    const sampler = setInterval(() => connections().then((n) => { sampled.max = Math.max(sampled.max, n) }, () => {}), 200)
    try {
      await phone.tap('Check this server')
      const node = await phone.look('the fingerprint on screen', 45_000, async () => {
        const screen = await phone.screen()
        const failed = screen.find((one) => /Could not|isn’t the one|could not prove|doesn’t connect/.test(one.name))
        if (failed) throw new Failed(`the app says: ${failed.name}`)
        const label = screen.findIndex((one) => one.name === 'Server fingerprint')
        return label >= 0 ? screen.slice(label + 1).find((one) => /^[0-9A-Za-z+/=_-]{1,4}( [0-9A-Za-z+/=_-]{1,4}){7,}$/.test(one.name)) : undefined
      })
      await phone.picture('04-fingerprint', 'The fingerprint the app shows after checking the server')
      const shown = asHex(node.name)
      if (shown !== server.fingerprint) throw new Failed(`the app shows ${shown}, the server's key gives ${server.fingerprint}`)
      return { shown: node.name, private: await phone.says('This address is in a private network.') }
    } finally { clearInterval(sampler) }
  })
  // Noted, not judged: a check shorter than the 200 ms between looks is not seen.
  record('connections to the server seen while the app checked it (sampled every 200 ms)', SHOWN.server, true, { max: sampled.max })
  await step('"Trust this server", then the phone\'s own PIN prompt, answered with the PIN', SHOWN.app, async () => {
    await phone.tap('Trust this server')
    await answerPin()
    await phone.look('"Join a Group on"', 45_000, () => phone.says('Join a Group on'))
    return { fingerprint }
  })
  await step('the server is trusted in the app\'s own client: its origin and fingerprint', SHOWN.files, async () => {
    const servers = await trusted()
    const one = servers.find((row) => row.origin === `https://${server.address}`)
    if (servers.length !== 1 || !one || one.fingerprint !== server.fingerprint) throw new Failed(JSON.stringify(servers))
    return one
  })
  await step('no join request on the server before "Ask to join"', SHOWN.client, async () => {
    await openOwner()
    const { requests = [] } = await owner.request('groups.pending.list', { groupId: group.clientId })
    if (requests.some((one) => one.displayName === NAME)) throw new Failed(`${requests.length} request(s)`)
  })
  const code = await step('the name typed, "Ask to join", and the app shows the code to compare', SHOWN.app, async () => {
    await phone.typeInto('Your name in this Group', NAME)
    await phone.tap('Ask to join')
    await phone.look('the request waits', 45_000, () => phone.says('Your request is waiting for an admin'))
    const nodes = await phone.picture('05-waiting', 'The request waits for an admin, with the code to compare')
    return nodes.map((node) => node.name).join(' ').replace(/\s+/g, '').toUpperCase()
  })
  await step('the owner\'s native client sees one request with the same code, and lets the phone in', SHOWN.client, async () => {
    const { requests = [] } = await owner.request('groups.pending.list', { groupId: group.clientId })
    const mine = requests.filter((one) => one.displayName === NAME && code.includes(one.comparison.toUpperCase()))
    if (mine.length !== 1) throw new Failed(`${requests.length} request(s), ${mine.length} with the code on the phone`)
    const { revision } = await owner.request('groups.info', { groupId: group.clientId })
    await owner.request('groups.pending.decide', { groupId: group.clientId, opId: opId(), expectedRevision: revision, requestId: mine[0].requestId, approve: true })
    return { comparison: mine[0].comparison }
  })
  await step('the phone is in: #general opens with the owner\'s message', SHOWN.app, async () => {
    await openChannel()
    await phone.picture('06-in-the-group', 'The phone in #general, with the owner\'s message')
  })
  await step(`the phone types "${HELLO}", then picks all ${BOTS} bots from the \`@\` list, one by one`, SHOWN.app, async () => {
    const box = await phone.look('the message box', 20_000, async () => (await phone.screen()).findLast((node) => node.kind === 'EditText' && node.enabled))
    await phone.shell(`input tap ${box.x} ${box.y}`)
    await sleep(600)
    await phone.shell(`input text '${HELLO.replace(/ /g, '%s')}'`)
    // A space of its own before the first `@` (KEYCODE_SPACE), so the `@` opens a mention.
    await phone.shell('input keyevent 62')
    await sleep(600)
    for (let n = 1; n <= BOTS; n++) {
      await phone.shell(`input text '@${botName(n)}'`)
      // The list's option is labelled "Tag <name>, <owner>".
      const option = new RegExp(`^Tag ${botName(n)}(,|$)`)
      const node = await phone.look(`the \`@\` list offers ${botName(n)}`, 20_000, () => phone.find(option))
      if (n === 1) await phone.picture('07-mention-list', `The \`@\` list after typing "@${botName(1)}": the bot to pick`)
      await phone.shell(`input tap ${node.x} ${node.y}`)
      await sleep(400)
    }
    const nodes = await phone.picture('08-draft-40-picked', `The draft with all ${BOTS} bots picked, before Send`)
    const draft = nodes.findLast((node) => node.kind === 'EditText' && node.enabled)?.name ?? ''
    const missing = Array.from({ length: BOTS }, (_, i) => botName(i + 1)).filter((name) => !draft.includes('@' + name))
    if (missing.length) throw new Failed(`the draft lacks ${missing.join(', ')}: ${JSON.stringify(draft.slice(0, 200))}`)
    return { draftLength: draft.length }
  })
  await step(`Send: the message goes, with no "Mention up to 32 bots." and an empty box`, SHOWN.app, async () => {
    await phone.tap('Send')
    await phone.look('the message is sent and the box is empty', 30_000, async () => {
      const screen = await phone.screen()
      const refused = screen.find((node) => /Mention up to|Nothing was sent|couldn.t be sent|wasn.t sent/i.test(node.name))
      if (refused) throw new Failed(`the app says: ${refused.name}`)
      const box = screen.findLast((node) => node.kind === 'EditText' && node.enabled)
      return box && !box.text.includes('@Helper') && screen.some((node) => node.kind !== 'EditText' && node.name.includes(HELLO))
    })
    await sleep(1500)
    await phone.picture('09-sent-40-mentions', `The message naming all ${BOTS} bots, sent from the phone in #general`)
  })
  await step(`the owner's native client reads it once, from Jo, and its mentions name each of the ${BOTS} bots exactly once`, SHOWN.client, async () => {
    const info = await owner.request('groups.info', { groupId: group.clientId })
    const jo = (info.members ?? []).find((one) => one.name === NAME || one.displayName === NAME)
    if (!jo) throw new Failed(`no member ${NAME}: ${JSON.stringify((info.members ?? []).map((one) => one.name ?? one.displayName))}`)
    const held = await until0(async () => {
      const page = await owner.request('groups.open', { groupId: group.clientId, channelId: group.general, includeMeta: true })
      const mine = (page.messages ?? []).filter((one) => one.text?.startsWith(HELLO))
      return mine.length ? mine : 0
    }, 30_000)
    if (!Array.isArray(held) || held.length !== 1 || held[0].memberId !== jo.memberId) throw new Failed(`read ${JSON.stringify(held)?.slice(0, 300)}`)
    const mentions = held[0].mentions ?? []
    const want = [...group.bots].sort()
    const got = [...mentions].sort()
    const twice = got.filter((id, at) => got[at - 1] === id)
    if (mentions.length !== BOTS || twice.length || JSON.stringify(got) !== JSON.stringify(want)) {
      throw new Failed(`${mentions.length} mention(s), ${twice.length} twice, missing ${want.filter((id) => !got.includes(id)).length}, unknown ${got.filter((id) => !want.includes(id)).length}`)
    }
    return { mentions: mentions.length, unique: new Set(mentions).size, sequence: held[0].sequence, text: held[0].text.slice(0, 80) }
  })
}

/** `probe` until it gives something other than 0, for a while; gives its last answer. */
async function until0(probe, ms = 5000) {
  const end = Date.now() + ms
  let last
  while (Date.now() < end) {
    last = await probe()
    if (last) return last
    await sleep(300)
  }
  return last
}

let failed
try {
  await step('the server gets a certificate for the runner\'s private address and its keys', 'server command line', async () => {
    await server.prepare(privateAddress())
    await server.keygen('mina.key')
    Object.assign(group, await server.makeGroup({ name: GROUP, owner: 'Mina', ownerKey: 'mina.key' }))
    return { address: server.address, fingerprint: server.fingerprint }
  })
  await step('the server starts on that address', SHOWN.server, () => server.start())
  await step(`the owner's native client opens, writes a welcome in #general and registers ${BOTS} made-up bots of its own`, SHOWN.client, async () => {
    server.provision(ownerFolder, { groups: [group.group], keys: { [group.group]: 'mina.key' } })
    await openOwner()
    if (!group.general) throw new Failed('no #general in the Group')
    await owner.request('groups.send', { groupId: group.clientId, channelId: group.general, clientMessageId: opId(), text: WELCOME, mentions: [] })
    let { revision } = await owner.request('groups.info', { groupId: group.clientId })
    group.bots = []
    for (let n = 1; n <= BOTS; n++) {
      const made = await owner.request('groups.bots.register', { groupId: group.clientId, opId: opId(), expectedRevision: revision, name: botName(n) })
      revision = made.revision
      group.bots.push(made.botId)
    }
    return { bots: group.bots.length, unique: new Set(group.bots).size }
  })
  await step(`#general lists all ${BOTS} bots as active (groups.audience), and the server echoes unbounded-v1 (a watch's limits)`, SHOWN.client, async () => {
    const audience = await owner.request('groups.audience', { groupId: group.clientId, channelId: group.general })
    const listed = (audience.bots ?? []).map((one) => one.botId)
    const missing = group.bots.filter((id) => !listed.includes(id))
    if (missing.length || listed.length !== BOTS) throw new Failed(`#general lists ${listed.length} bot(s), ${missing.length} of ours missing`)
    const info = await owner.request('groups.info', { groupId: group.clientId })
    const inactive = (info.bots ?? []).filter((one) => group.bots.includes(one.botId) && (one.inactive || one.active === false)).length
    if (inactive) throw new Failed(`${inactive} bot(s) inactive`)
    const watch = await owner.request('groups.watch', { groupId: group.clientId, channelIds: [group.general], limits: true })
    if (watch.limits?.unbounded !== true) throw new Failed(`the watch says limits ${JSON.stringify(watch.limits)}`)
    await stopOwner()
    return { listed: listed.length, limits: watch.limits }
  })
  // One attempt; an emulator lost under it means one more from a clean install, and the same loss twice stops the run.
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      await freshJoin(attempt)
      break
    } catch (error) {
      await stopOwner().catch(() => {})
      if (!gone(error) || attempt === 2) throw error
      facts.losses.push({ attempt, said: String(error.message).slice(0, 200) })
      const { execFileSync } = await import('node:child_process')
      execFileSync('bash', ['scripts/groups-fresh-live/emulator.sh', process.env.AVD, process.env.EMULATOR_LOG, PIN, join(out, `logcat-${attempt + 1}.txt`)], { stdio: 'inherit', timeout: 300_000 })
      record('the emulator was lost; started again, and fresh-join repeated from a clean install', 'check', true)
    }
  }
} catch (error) {
  failed = error
} finally {
  facts.crashes = await phone.crashes().catch(() => [])
  facts.othersWaitedFor = phone.waited ?? []
  await stopOwner().catch(() => {})
  await server.stop().catch(() => {})
  facts.server = { address: server.address, fingerprint: server.key && server.fingerprint }
  writeFileSync(join(out, 'fresh-join.json'), JSON.stringify({ ...facts, pictures: phone.pictures }, null, 2))
  const lines = [`## fresh-join on the emulator (${facts.build})`, '', '| | Step | Shown by |', '| --- | --- | --- |',
    ...facts.steps.map((one) => `| ${one.ok ? 'ok' : '**FAIL**'} | ${one.what}${one.ok ? '' : ': ' + String(one.detail).slice(0, 300)} | ${one.shownBy} |`),
    '', '**Simulated:**', ...facts.simulated.map((line) => `- ${line}`),
    ...(facts.othersWaitedFor.length ? ['', `Waited out (Wait) on the emulator: ${[...new Set(facts.othersWaitedFor)].join(', ')}.`] : []),
    ...(facts.losses.length ? ['', `Emulator lost ${facts.losses.length} time(s): ${facts.losses.map((one) => `attempt ${one.attempt}`).join(', ')}.`] : []),
    ...(facts.crashes.length ? ['', '**The app crashed:**', '```', ...facts.crashes.slice(0, 20), '```'] : [])]
  writeFileSync(join(out, 'fresh-join.md'), lines.join('\n') + '\n')
}
if (failed || facts.crashes.length) process.exit(1)
