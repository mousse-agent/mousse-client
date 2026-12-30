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
// mousse-client#536: long names. The server's command line makes the Group under a short name; the owner's native client
// opts in to long names (`groups.names`) and renames it, then adds a role and, once the phone is in, a channel with
// long names. Made-up names, each with a marker at its end that a name cut to the old limit (120, 64 for a role) lacks.
const BASE = 'Harbour Bakery'
const GROUP = 'Harbour Bakery and the Riverside Sourdough Collective of the Old Town Market, where the morning bakers, the night proofers and the weekend stall keepers plan every single loaf together each week GROUP-NAME-ENDS-HERE'
const CHANNEL = 'weekend market stall rota for the spring season with deliveries to the riverside cafes, the school kitchen, the harbour office and the Sunday farmers market loading bay behind the old fish hall CHANNEL-NAME-ENDS-HERE'
// mousse-spaces#252: a long-names connection writes role names of any length. Its marker lies past the old 64.
const ROLE = 'Morning bakers and proofers of the riverside oven team, with the weekend helpers and Sunday cover ROLE-NAME-ENDS-HERE'
const WELCOME = 'Welcome to Harbour Bakery'
// One per attempt: after a lost emulator the server keeps the first attempt's message, from a Jo of its own.
let HELLO = 'Hello from a fresh phone'
const NAME = 'Jo'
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
  // Before any connection opens: this process reads and writes long names from now on.
  const said = await owner.request('groups.names', { long: true })
  if (said?.long !== true) throw new Failed(`groups.names answered ${JSON.stringify(said)}`)
  const { groups = [] } = await owner.request('groups.list', {})
  const listed = groups.find((one) => one.name === GROUP || one.name === BASE)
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
  HELLO = attempt === 1 ? 'Hello from a fresh phone' : `Hello from a fresh phone, attempt ${attempt}`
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
  await step('the phone sends a message', SHOWN.app, async () => {
    const box = await phone.look('the message box', 20_000, async () => (await phone.screen()).findLast((node) => node.kind === 'EditText' && node.enabled))
    await phone.shell(`input tap ${box.x} ${box.y}`)
    await sleep(600)
    await phone.shell(`input text '${HELLO.replace(/ /g, '%s')}'`)
    await sleep(600)
    await phone.tap('Send')
    await phone.look('the message shows once', 30_000, async () => (await phone.screen()).filter((node) => node.name === HELLO).length === 1)
  })
  await step('the owner\'s native client reads it once, from Jo', SHOWN.client, async () => {
    const info = await owner.request('groups.info', { groupId: group.clientId })
    // After a lost emulator there is a Jo of each attempt: this one is the Jo who sent this attempt's message.
    const jos = (info.members ?? []).filter((one) => one.name === NAME || one.displayName === NAME)
    let jo = jos[0]
    if (!jo) throw new Failed(`no member ${NAME}: ${JSON.stringify((info.members ?? []).map((one) => one.name ?? one.displayName))}`)
    const held = await until0(async () => {
      const page = await owner.request('groups.open', { groupId: group.clientId, channelId: group.general })
      const mine = (page.messages ?? []).filter((one) => one.text === HELLO)
      return mine.length ? mine : 0
    }, 30_000)
    jo = jos.find((one) => Array.isArray(held) && one.memberId === held[0]?.memberId) ?? jo
    if (!Array.isArray(held) || held.length !== 1 || held[0].memberId !== jo.memberId) throw new Failed(`read ${JSON.stringify(held)}`)
    group.jo = jo.memberId
  })
  // #536's own checks first; the 64 KiB message last: the emulator was lost three times in a row as it began.
  await longNames()
  await longMessage()
  if (group.roleError) throw group.roleError
}

/**
 * mousse-client#536 turns on long message bodies through its mousse-spaces pin (Stage L; the chat box lifts its 16 KiB
 * limit when the watch says `limits.longBody`, #525). A made-up message of 64 KiB, pasted as the link is.
 */
const LONG_BODY = (() => {
  const head = 'LONG-BODY-STARTS The weekend bake list, line by line: '
  const tail = ' LONG-BODY-ENDS-HERE'
  let middle = ''
  for (let n = 1; head.length + middle.length + tail.length < 65_536; n++) middle += `Loaf ${n}: rye, spelt or white, proofed overnight. `
  return (head + middle).slice(0, 65_536 - tail.length) + tail
})()
async function longMessage() {
  const said = { characters: LONG_BODY.length, bytes: Buffer.byteLength(LONG_BODY) }
  await step(`the phone pastes a ${Math.round(said.bytes / 1024)} KiB message into #general, and "Shorten your message" does not show`, SHOWN.app, async () => {
    // The keyboard closed first, and a moment before any screen read: the emulator died here three times with it up.
    const ime = async () => /mInputShown=true/.test(await phone.shell('dumpsys input_method | grep mInputShown').catch(() => ''))
    if (await ime()) await phone.shell('input keyevent KEYCODE_BACK')
    await sleep(3000)
    // From Group info, back to #general.
    if (await phone.find('Close')) { await phone.tap('Close'); await sleep(1000) }
    await openChannel()
    const box = await phone.look('the message box', 20_000, async () => (await phone.screen()).findLast((node) => node.kind === 'EditText' && node.enabled))
    await phone.shell(`input tap ${box.x} ${box.y}`)
    await sleep(600)
    const page = await phone.page()
    try {
      await page.send('Input.insertText', { text: LONG_BODY })
      const value = await page.evaluate('document.activeElement?.value?.length ?? null')
      if (value !== LONG_BODY.length) throw new Failed(`the box holds ${value} characters, not ${LONG_BODY.length}`)
    } finally { page.close() }
    await sleep(1500)
    const nodes = await phone.picture('07-long-message-draft', 'A 64 KiB made-up message in the box, before Send')
    if (has(nodes, 'Shorten your message')) throw new Failed('"Shorten your message" shows')
    return said
  })
  await step('the phone sends it, and the owner\'s native client reads it back whole (or the client refuses it with limit and the draft stays)', SHOWN.client, async () => {
    await phone.tap('Send')
    const first = LONG_BODY.slice(0, 32), last = LONG_BODY.slice(-32)
    const read = async (meta) => {
      const page = await owner.request('groups.open', { groupId: group.clientId, channelId: group.general, ...(meta ? { includeMeta: true } : {}) })
      return (page.messages ?? []).filter((one) => typeof one.text === 'string' && one.text.startsWith(first))
    }
    const held = await until0(async () => { const found = await read(false); return found.length ? found : 0 }, 60_000)
    if (Array.isArray(held) && held.length) {
      let text = held[0].text
      if (text.length !== LONG_BODY.length) {
        const meta = await read(true).catch(() => [])
        if (meta[0]?.text) text = meta[0].text
      }
      const got = { length: text.length, first: text.slice(0, 32), last: text.slice(-32), copies: held.length, memberIsJo: held[0].memberId === group.jo }
      if (text !== LONG_BODY || held.length !== 1 || !got.memberIsJo) throw new Failed(`read back ${JSON.stringify(got)}`)
      await phone.picture('08-long-message-sent', 'The 64 KiB message sent in #general')
      return got
    }
    // Not on the server: only a local refusal with the draft kept is a finding; anything else fails.
    const nodes = await phone.picture('08-long-message-not-sent', 'The 64 KiB message not sent: what the chat shows')
    const page = await phone.page()
    let kept
    try { kept = await page.evaluate('[...document.querySelectorAll("textarea")].map((one) => one.value.length)') } finally { page.close() }
    const notices = nodes.filter((node) => /limit|long|room|shorten|send/i.test(node.name) && node.name.length < 300).map((node) => node.name)
    if (!Array.isArray(kept) || !kept.includes(LONG_BODY.length)) throw new Failed(`not sent, and the draft is gone: ${JSON.stringify({ kept, notices })}`)
    record('finding: the 64 KiB message was not sent (a local refusal, likely limit); the draft stays in the box', SHOWN.app, true, { kept, notices })
    // Empty the box for what follows.
    const again = await phone.page()
    try { await again.evaluate('(() => { const box = [...document.querySelectorAll("textarea")].find((one) => one.value.length > 60000); if (box) { box.focus(); box.select(); } return true })()'); await again.send('Input.insertText', { text: '' }) } finally { again.close() }
    return { sent: false }
  })
}

/** mousse-client#536: the phone shows the full long names, as its accessibility tree says, not names cut to 120 (64). */
const has = (nodes, name) => nodes.some((node) => node.name.includes(name))
async function longNames() {
  await step(`the owner's native client makes a channel with a ${CHANNEL.length}-character name, with the phone in it, and reads it back whole`, SHOWN.client, async () => {
    const { revision, myMemberId } = await owner.request('groups.info', { groupId: group.clientId })
    const made = await owner.request('groups.channels.create', { groupId: group.clientId, opId: opId(), expectedRevision: revision, name: CHANNEL, memberIds: [myMemberId, group.jo].sort(), botIds: [] })
    const seen = await owner.request('groups.channels.info', { groupId: group.clientId, channelId: made.channelId })
    if (seen.name !== CHANNEL) throw new Failed(`read back ${seen.name?.length} characters`)
    return { characters: CHANNEL.length }
  })
  const back = async () => { await phone.tap('Back'); await sleep(1500) }
  await step(`the Group list shows the Group's full ${GROUP.length}-character name and the channel's`, SHOWN.app, async () => {
    await back()
    await phone.look('the Group list with the long channel', 60_000, async () => {
      const screen = await phone.screen()
      if (has(screen, `Open #${CHANNEL}`)) return true
      const expand = screen.findLast((node) => node.enabled && node.name === `Expand ${GROUP}`)
      if (expand) await phone.shell(`input tap ${expand.x} ${expand.y}`)
    }, 1500)
    const nodes = await phone.picture('09-group-list-long-names', 'The Group list: the long Group name and the long channel name, wrapped or cut on screen only')
    for (const name of [GROUP, CHANNEL]) if (!has(nodes, name)) throw new Failed(`not in the accessibility tree whole: ${name.slice(0, 40)}…`)
    return { group: GROUP.length, channel: CHANNEL.length }
  })
  await step('the channel\'s header shows its full name', SHOWN.app, async () => {
    await phone.tap(`Open #${CHANNEL}`)
    await phone.look('the long channel opens', 30_000, async () => has(await phone.screen(), `Channel info for #${CHANNEL}`))
    await sleep(1500)
    const nodes = await phone.picture('10-channel-header-long-name', 'The long channel open: its header, cut on screen to one line')
    if (!has(nodes, `#${CHANNEL}`)) throw new Failed('the header does not hold the whole name')
    if (!has(nodes, GROUP)) throw new Failed('the header does not hold the whole Group name')
  })
  await step('Group info shows the full Group name at its top, and its People', SHOWN.app, async () => {
    await back()
    await phone.tap(`Group info for ${GROUP}`, 30_000)
    await phone.look('Group info with the Group name', 30_000, async () => has(await phone.screen(), GROUP))
    await sleep(1500)
    const nodes = await phone.picture('11-group-info-top', 'The top of Group info: the long Group name, wrapped to three lines at most')
    if (!has(nodes, GROUP)) throw new Failed('the Group name is not whole')
    const people = await phone.look('People in Group info', 30_000, async () => {
      const now = await phone.screen()
      if (has(now, 'People') && has(now, 'Mina')) return now
      await phone.shell('input swipe 540 1800 540 1100 400')
      await sleep(800)
    })
    return { group: GROUP.length, people: people.filter((node) => ['Mina', 'Jo'].includes(node.name)).map((node) => node.name) }
  })
  // A role that fails is kept for the end: the 64 KiB message still runs.
  await rolesDiagnostic().catch((error) => { group.roleError = error })
}

/**
 * The long role in Group info, whole. What the plugin answers (groups.features, groups.roles.list), whether the session
 * is writable and one Try again go into roles-diagnostic.txt either way: at mousse-spaces 1df9283b the roles did not load.
 */
// The tree gives "@" and the name as pieces of their own (or joined): either way the whole name.
const roleShown = (nodes) => has(nodes, `@${ROLE}`) || (nodes.some((node) => node.name === ROLE) && nodes.some((node) => node.name === '@'))
async function rolesDiagnostic() {
  const said = {}
  const page = await phone.page().catch((error) => { said.page = String(error.message ?? error); return undefined })
  if (page) {
    try {
      Object.assign(said, await page.evaluate(`(async () => {
        const plugin = window.Capacitor?.Plugins?.MousseGroups
        if (!plugin) return { error: 'no MousseGroups plugin on the page' }
        const caught = (error) => ({ code: error?.code ?? null, message: String(error?.message ?? error).slice(0, 500) })
        const session = await plugin.session().catch(caught)
        const out = { session: { writable: session?.writable, sessionId: !!session?.sessionId, code: session?.code, message: session?.message } }
        if (!session?.sessionId) return out
        const ask = (method, input) => plugin.request({ sessionId: session.sessionId, method, input }).catch(caught)
        const list = await ask('groups.list', {})
        const groups = (typeof list?.result === 'string' ? JSON.parse(list.result) : list?.result ?? list)?.groups ?? []
        const group = groups.find((one) => one.name === ${JSON.stringify(GROUP)})
        out.groupFound = !!group
        if (!group) { out.list = JSON.stringify(list).slice(0, 800); return out }
        out.features = await ask('groups.features', { groupId: group.groupId })
        out.rolesList = await ask('groups.roles.list', { groupId: group.groupId })
        return out
      })()`))
    } catch (error) { said.evaluate = String(error.message ?? error).slice(0, 300) } finally { page.close() }
  }
  const roleOnScreen = async () => {
    for (let i = 0; i < 5; i++) {
      const now = await phone.screen()
      if (roleShown(now) || has(now, 'Could not load the roles.')) return now
      await phone.shell('input swipe 540 1800 540 1100 400')
      await sleep(800)
    }
    return phone.screen()
  }
  // The roles read waits on the Group's features: a moment, as a person would.
  await sleep(5000)
  let shown = await roleOnScreen()
  said.firstLook = roleShown(shown) ? 'role shown' : has(shown, 'Could not load the roles.') ? 'Could not load the roles.' : 'neither'
  await phone.picture('12-group-info-roles', `Group info, roles: ${said.firstLook}`)
  if (said.firstLook === 'Could not load the roles.') {
    await phone.tap('Try again').catch((error) => { said.tryAgain = String(error.message ?? error) })
    await sleep(8000)
    shown = await roleOnScreen()
    said.afterTryAgain = roleShown(shown) ? 'role shown' : has(shown, 'Could not load the roles.') ? 'Could not load the roles.' : 'neither'
    await phone.picture('13-group-info-roles-again', `Group info, roles after Try again: ${said.afterTryAgain}`)
  }
  writeFileSync(join(out, 'roles-diagnostic.txt'), JSON.stringify(said, null, 2) + '\n')
  const loaded = roleShown(shown)
  // Its start on screen without its whole name: loaded, but cut in the tree. That is #536's to answer for.
  if (!loaded && has(shown, ROLE.slice(0, 24))) throw new Failed(`the role shows cut: ${shown.find((node) => node.name.includes(ROLE.slice(0, 24)))?.name.length} characters`)
  record(`Group info shows the role "@…" whole, ${ROLE.length} characters`, SHOWN.app, loaded, loaded ? { firstLook: said.firstLook, afterTryAgain: said.afterTryAgain } : said)
  if (!loaded) throw new Failed('the roles did not load (see roles-diagnostic.txt)')
}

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
  await step(`the server gets a certificate for the runner\'s private address and its keys, and a Group renamed to ${GROUP.length} characters`, 'server command line', async () => {
    await server.prepare(privateAddress())
    await server.keygen('mina.key')
    Object.assign(group, await server.makeGroup({ name: BASE, owner: 'Mina', ownerKey: 'mina.key' }))
    // The native client has no groups.rename: the owner's key renames it here, at revision 1, with the server stopped.
    // A local write is not held to the old writer limit (only a connection without long-names-v1 is).
    const renamed = await server.cli(server.data, 'mina.key', group.group, 'apply', await server.cli('op'), '1', 'rename', GROUP)
    if (!/^[0-9a-f]{32} \d+$/.test(renamed)) throw new Failed('the server command line did not rename the Group')
    return { address: server.address, fingerprint: server.fingerprint }
  })
  await step('the server starts on that address', SHOWN.server, () => server.start())
  await step(`the owner\'s native client opts in to long names, reads the Group's ${GROUP.length}-character name whole, and writes a welcome in #general`, SHOWN.client, async () => {
    server.provision(ownerFolder, { groups: [group.group], keys: { [group.group]: 'mina.key' } })
    const info = await openOwner()
    if (!group.general) throw new Failed('no #general in the Group')
    if (info.name !== GROUP) throw new Failed(`read back ${info.name?.length} characters`)
    await owner.request('groups.send', { groupId: group.clientId, channelId: group.general, clientMessageId: opId(), text: WELCOME, mentions: [] })
    return { characters: GROUP.length }
  })
  await step(`the owner\'s native client adds a role of ${ROLE.length} characters`, SHOWN.client, async () => {
    const { myMemberId } = await owner.request('groups.info', { groupId: group.clientId })
    const { version } = await owner.request('groups.roles.list', { groupId: group.clientId })
    await owner.request('groups.roles.save', { groupId: group.clientId, opId: opId(), expectedVersion: version, name: ROLE, memberIds: [myMemberId] })
    const { roles = [] } = await owner.request('groups.roles.list', { groupId: group.clientId })
    if (!roles.some((one) => one.name === ROLE)) throw new Failed(`roles read back: ${roles.map((one) => one.name.length)}`)
    await stopOwner()
    return { characters: ROLE.length }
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
