// Part B of the report: the real debug APK with made-up MousseGroups answers (fake/entry.ts), injected over the WebView's
// debug socket before the page loads. Every step is done by real taps (`adb shell input`); the driver only says what
// the made-up client and its server do (a send that fails, a removal, offline) through `window.__report`.
// The screen-lock PIN prompt is the emulator OS's own, raised by the real plugin.
//
//   node scripts/groups-report/part-b.mjs <out dir> <bundled fake script> <PIN>
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Phone, sleep } from './phone.mjs'

const [out = 'report-out', bundled, PIN] = process.argv.slice(2)
if (!bundled || !/^\d{4,16}$/.test(PIN ?? '')) throw new Error('usage: part-b.mjs <out dir> <bundled fake script> <PIN>')
mkdirSync(out, { recursive: true })
const fake = readFileSync(bundled, 'utf8')
const phone = new Phone({ out })
const steps = []
const PROMPT = 'Confirm this change in your Group'
const REAL_PIN = 'real app, real OS PIN prompt from the real plugin, made-up answer after it'
const MADE_UP = 'real app, made-up MousseGroups answers'
let page
let prompts = 0

// ——— What the driver does ———

/** The app, closed and started anew, with the made-up client in place before its page loads. */
async function launch(options = {}) {
  page?.close()
  await phone.close().catch(() => {})
  await phone.start()
  page = await phone.page()
  await page.send('Page.enable')
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__reportOptions = ${JSON.stringify(options)};\n${fake}` })
  await page.send('Page.reload', { ignoreCache: false })
  await phone.look('the page is up with the made-up client', 60_000, () => page.evaluate(
    "!!window.__report && document.readyState === 'complete' && (document.getElementById('root')?.childElementCount ?? 0) > 0",
  ).catch(() => false))
  await sleep(1500)
}
const report = (expression) => page.evaluate(`window.__report.${expression}`)

/** Into Groups from the sign-in screen, and the list. */
async function openGroups() {
  await phone.tap('Open Groups', 30_000)
  await phone.look('the Groups list shows Atlas', 30_000, () => phone.find('Open #design'))
}

/** The #design chat, from wherever the app is now (the sign-in screen, the list, or the chat itself). */
async function atChat() {
  if ((await shown('They look lovely.')) > 0 && (await composer())) return
  if (await phone.find('Open Groups')) await openGroups()
  await openDesign()
}

async function openDesign() {
  await phone.tap('Open #design')
  await phone.look('the chat of #design is open', 30_000, async () => (await phone.screen()).some(node => node.name === 'They look lovely.'))
}

const composer = async () => (await phone.screen()).findLast(node => node.kind === 'EditText' && node.enabled)
const shown = async (text) => (await phone.screen()).filter(node => node.name === text || node.name.includes(text)).length

/** Types plain words into the message box by real key input. */
async function write(text) {
  if (!/^[A-Za-z0-9 .,?]+$/.test(text)) throw new Error('only plain words can be typed')
  const box = await phone.look('the message box is there', 20_000, composer)
  await phone.shell(`input tap ${box.x} ${box.y}`)
  await sleep(600)
  await phone.shell(`input text '${text.replace(/ /g, '%s')}'`)
  await sleep(600)
}

/** Scrolls the screen until `name` is there. */
async function seek(name, swipes = 8) {
  for (let i = 0; i <= swipes; i++) {
    const node = await phone.find(name)
    if (node) return node
    await phone.shell('input swipe 540 1700 540 900 400')
    await sleep(700)
  }
  return phone.look(`"${name}" is on screen`, 1000, () => phone.find(name))
}

/** The OS asks for the screen-lock PIN: typed (yes) or refused with Back (no). */
async function answerPin(yes) {
  await phone.look('the OS asks for the screen-lock PIN', 20_000, async () => (await phone.screen()).some(node => node.name === PROMPT))
  await phone.picture(`pin-${++prompts}-${yes ? 'to-confirm' : 'to-refuse'}`, 'The OS prompt for the screen-lock PIN, raised by the real plugin')
  if (yes) {
    await phone.shell(`input text ${PIN}`)
    await phone.shell('input keyevent 66')
  } else {
    await phone.shell('input keyevent 4')
  }
  await phone.look('the OS prompt has gone', 20_000, async () => !(await phone.screen()).some(node => node.name === PROMPT))
}

/** Opens a bot's sheet from Group info by its button (the bot's name, then its owner's). */
async function openBot(name) {
  const button = await phone.look(`${name}’s button in Group info`, 20_000, async () => (await phone.screen()).find(node => node.kind === 'Button' && node.name.startsWith(`${name} `)))
  if (!button.enabled) throw new Error(`${name}’s button in Group info is disabled`)
  await phone.shell(`input tap ${button.x} ${button.y}`)
}

async function back(times = 1) {
  for (let i = 0; i < times; i++) { await phone.shell('input keyevent 4'); await sleep(800) }
}

// ——— The steps ———

/** `pending`: what it checks is not on this head yet. Its result is kept, but it is never counted as passed or failed. */
let lost = false
let restarts = 0
/** Each time the emulator was lost: during which step, and whether it was that step's repeat. */
const losses = []
const gone = (error) => /no devices\/emulators found|device offline|error: closed|device '.*' not found/.test(String(error?.message ?? error))
/** A lost emulator, started again (twice at most), with the screen unlocked by the PIN. Says whether it is back. */
async function bringBack() {
  if (restarts >= 2) return false
  restarts++
  const { execFileSync } = await import('node:child_process')
  try {
    execFileSync('bash', ['scripts/groups-report/emulator.sh', process.env.AVD, process.env.EMULATOR_LOG, PIN, join(out, `logcat-${restarts + 1}.txt`)], { stdio: 'inherit', timeout: 300_000 })
    page = undefined
    // The app installed anew, with nothing kept from before.
    await phone.run(['uninstall', 'com.ryspa.mousse.client'], { timeout: 60_000 }).catch(() => {})
    await phone.run(['install', '-r', process.env.APK], { timeout: 180_000 })
    await phone.shell('log -t groups-report part-B-continues-on-a-new-emulator').catch(() => {})
    // A freshly booted emulator may still say "System UI isn't responding": waited for, as a person would.
    for (let clean = 0, i = 0; clean < 2 && i < 30; i++) {
      const busy = (await phone.screen().catch(() => [])).find(node => /isn.t responding/.test(node.name))
      if (busy) {
        clean = 0
        const wait = await phone.find('Wait')
        if (wait) await phone.shell(`input tap ${wait.x} ${wait.y}`)
      } else clean++
      await sleep(2000)
    }
    return true
  } catch { return false }
}

async function step(name, coverage, body, options = {}) {
  if (lost) { steps.push({ name, coverage, ok: false, said: 'not tried: the emulator was gone (see emulator.log and dmesg.txt)' }); return }
  const before = steps.length
  await attempt(name, coverage, body, options)
  const last = steps.at(-1)
  // The emulator went away under the step: started again with the app installed anew, and the step done once more
  // from its beginning. Never continued in the middle, and the half step is not counted.
  if (steps.length > before && lost) {
    losses.push({ step: name, repeat: false, said: last.said.slice(0, 200) })
    if (!(await bringBack())) { last.said += ' (the emulator was lost and could not be started again)'; return }
    steps.pop()
    lost = false
    await launch().catch(() => {})
    await attempt(name, coverage, body, options)
    const again = steps.at(-1)
    if (lost) {
      // The same step lost it twice: no coincidence. Nothing more is tried.
      losses.push({ step: name, repeat: true, said: again.said.slice(0, 200) })
      again.ok = false
      again.said = `the emulator was lost twice during this step; stopped here, it may be the app (${again.said.slice(0, 160)})`
      return
    }
    again.said += ' (repeated from its beginning on a new emulator, with the app installed anew, after the emulator was lost during it)'
  }
}

async function attempt(name, coverage, body, { pending = false } = {}) {
  const started = Date.now()
  const seconds = () => Math.round((Date.now() - started) / 1000)
  try {
    const said = await body()
    // A step that looks right while the app calls the made-up client in a loop is no pass.
    const loop = await page?.evaluate('window.__report?.loop() ?? null').catch(() => null)
    if (loop) throw new Error(`the app loops: ${loop}`)
    steps.push({ name, coverage, ok: pending ? null : true, said: `${pending ? 'not on this head yet; it would pass: ' : ''}${said ?? 'as expected'}`, seconds: seconds() })
  } catch (error) {
    steps.push({ name, coverage, ok: pending ? null : false, said: `${pending ? 'not on this head yet: ' : ''}${String(error.message ?? error)}`, seconds: seconds() })
    console.error(`FAIL ${name}: ${error.message ?? error}`)
    await phone.picture(`failed-${steps.length}`, `What was on screen when "${name}" failed`).catch(() => {})
    // What the page and the made-up client say then: the calls, those not answered, and what is disabled and why.
    const probe = await page?.evaluate(`JSON.stringify({
      calls: window.__report?.calls().slice(-40), inflight: window.__report?.inflight(),
      fieldsets: [...document.querySelectorAll('fieldset')].map(f => ({ className: f.className, disabled: f.disabled, text: f.innerText.slice(0, 120) })),
      text: document.body.innerText.slice(0, 4000),
    })`).catch(error => JSON.stringify({ error: String(error.message ?? error) }))
    writeFileSync(join(out, `failed-${steps.length}-page.json`), (probe ?? '{}') + '\n')
    // Without the emulator nothing more can be checked: said once, and the rest is not tried.
    if (gone(error)) { lost = true; return }
    // The next step starts from the start, so one failure does not hide the rest.
    await launch().catch(() => {})
  }
}

await phone.run(['logcat', '-c'])
await phone.shell('log -t groups-report part-B-begins')
await launch()

await step('Groups list from the sign-in screen', MADE_UP, async () => {
  await phone.picture('b01-sign-in-open-groups', 'The sign-in screen offers Open Groups once the Groups session has a profile')
  await openGroups()
  await phone.picture('b02-groups-list', 'The Groups list: Atlas with its channels')
})

await step('A channel with its reader line', MADE_UP, async () => {
  await atChat()
  await phone.look('the reader line names who can read', 20_000, () => phone.find(/^Can read:/))
  await phone.picture('b03-channel-readers', 'The #design chat, with the line that names who can read it')
})

await step('Send a message: it shows once', MADE_UP, async () => {
  const text = 'The poster files are ready'
  await atChat()
  await write(text)
  await phone.tap('Send')
  await phone.look('the message shows', 20_000, async () => (await shown(text)) > 0)
  await sleep(2500)
  const count = await shown(text)
  await phone.picture('b04-sent-once', 'The message, shown once after it was sent')
  if (count !== 1) throw new Error(`the message shows ${count} times`)
})

await step('A send that fails, then Retry', MADE_UP, async () => {
  const text = 'Printing at noon'
  await atChat()
  await report("sendMode('fail')")
  await write(text)
  await phone.tap('Send')
  await phone.look('Retry is offered', 30_000, () => phone.find('Retry'))
  await phone.picture('b05-send-failed', 'A send that failed: the words are kept, with Retry')
  await report("sendMode('now')")
  await phone.tap('Retry')
  await phone.look('the message went', 30_000, async () => !(await phone.find('Retry')) && (await shown(text)) > 0)
  await sleep(2000)
  const count = await shown(text)
  await phone.picture('b06-retried-once', 'After Retry: the message, shown once')
  if (count !== 1) throw new Error(`the message shows ${count} times after Retry`)
})

await step('Ask privately: the readers are named before it goes, the reply is under the message', MADE_UP, async () => {
  const question = 'Which poster should we use for Saturday?'
  await atChat()
  await seek(question)
  // The question in the middle of the screen, clear of the chat's header.
  let words = (await phone.screen()).find(node => node.name === question)
  if (words.y < 1000) {
    await phone.shell(`input swipe 540 900 540 ${900 + (1000 - words.y)} 600`)
    await sleep(800)
  }
  // Its own Select toggle (the named button beside a message, just before its words), as a person without a long
  // press uses it. If that selects nothing, a long press beside the words, where no text is picked.
  const nodes = await phone.screen()
  const at = nodes.findIndex(node => node.name === question)
  words = nodes[at]
  const select = nodes.slice(0, at).findLast(node => node.name === 'Select message')
  if (select && Math.abs(select.y - words.y) < 400) await phone.shell(`input tap ${select.x} ${select.y}`)
  if (!(await phone.look('Ask privately is offered', 5000, () => phone.find('Ask privately')).catch(() => undefined))) {
    if (await phone.find('Close')) await back()
    const x = Math.min(1040, words.x + Math.round(words.width / 2) + 20)
    await phone.shell(`input swipe ${x} ${words.y} ${x} ${words.y} 1000`)
  }
  await phone.tap('Ask privately')
  await phone.tap('Choose')
  await phone.tap(/^Scout/)
  await phone.tap('Done')
  await phone.look('the readers are named before sending', 20_000, () => phone.find(/^Only you/))
  await phone.picture('b07-private-readers', 'Asking privately: every reader named before anything goes')
  const text = 'What did the print shop charge'
  await write(text)
  await phone.tap('Send')
  await phone.look('the private conversation shows it', 30_000, async () => (await shown(text)) > 0)
  await phone.picture('b08-private-sent', 'The private conversation, with what was asked')
  if (!(await report(`sent(${JSON.stringify(text)})`))) throw new Error('the made-up client never got the private message')
  await back()
  await sleep(1500)
  await phone.picture('b09-private-under-message', 'Back in the chat: the private conversation under the message')
})

await step('A bot’s sheet: who can ask, PIN refused (nothing changes), PIN confirmed (saved)', REAL_PIN, async () => {
  await launch()
  await openGroups()
  await phone.tap('Group info for Atlas')
  await openBot('Notes')
  await phone.tap(/^Create events/)
  await phone.tap('Kim')
  await phone.tap('Done')
  await phone.picture('b10-bot-sheet-changed', 'Notes’s sheet: Kim may now ask it to create events, not saved yet')
  await phone.tap('Save')
  await answerPin(false)
  await phone.look('the refusal is said', 20_000, () => phone.find(/didn’t confirm it, so nothing was changed/))
  const before = await report("rights('notes')")
  if (before.abilities.find(one => one.abilityId === 'event').to.length) throw new Error('saved although the PIN was refused')
  await phone.picture('b11-pin-refused', 'PIN refused: nothing was changed')
  await phone.tap('Save')
  await answerPin(true)
  await phone.look('saved', 30_000, async () => !(await phone.find('Save')))
  const after = await report("rights('notes')")
  const to = after.abilities.find(one => one.abilityId === 'event').to
  if (!to.some(one => one.memberId === 'kim')) throw new Error(`not saved after the PIN: ${JSON.stringify(to)}`)
  await phone.picture('b12-pin-confirmed-saved', 'PIN confirmed: saved')
})

await step('Private notes of one’s own bot: Nobody, then Jo (you), saved with the PIN', REAL_PIN, async () => {
  await launch()
  await openGroups()
  await phone.tap('Group info for Atlas')
  await openBot('Notes')
  const heading = await seek('Private notes')
  const below = async () => (await phone.screen()).filter(node => node.enabled && node.y > heading.y).sort((a, b) => a.y - b.y)
  const nobody = (await below()).find(node => /Nobody/.test(node.name))
  if (!nobody) throw new Error('Private notes does not say Nobody')
  await phone.picture('b13a-private-notes-nobody', 'Notes’s private notes: Nobody')
  await phone.shell(`input tap ${nobody.x} ${nobody.y}`)
  await phone.look('the choice offers Jo (you)', 20_000, () => phone.find('Jo (you)'))
  const opened = await phone.screen()
  if (!opened.some(node => /Nobody/.test(node.name))) throw new Error('opened, it does not say Nobody')
  if (opened.some(node => node.name === 'Only me')) throw new Error('opened, it says Only me')
  await phone.picture('b13b-private-notes-open', 'Opened: Nobody, and Jo (you) to choose')
  await phone.tap('Jo (you)')
  await phone.tap('Done')
  await phone.tap('Save')
  await answerPin(true)
  await phone.look('saved', 30_000, async () => !(await phone.find('Save')))
  const rights = await report("rights('notes')")
  if (!(rights.privateAnswers ?? []).some(one => one.memberId === 'jo')) throw new Error(`private notes not saved for Jo: ${JSON.stringify(rights.privateAnswers)}`)
  const answer = rights.abilities.find(one => one.abilityId === 'answer').to
  if (JSON.stringify(answer) !== JSON.stringify([{ kind: 'everyone' }])) throw new Error(`Answer questions changed: ${JSON.stringify(answer)}`)
  await phone.look('Private notes reads Jo (you)', 20_000, () => phone.find(/Jo \(you\)/))
  await phone.picture('b13c-private-notes-saved', 'Saved with the PIN: private notes read Jo (you); Answer questions is as before')
}, { pending: process.env.PRIVATE_NOTES_STEP !== 'on' })

await step('Roles', MADE_UP, async () => {
  await launch()
  await openGroups()
  await phone.tap('Group info for Atlas')
  // Shown whether or not it can be changed now: that is said beside it.
  const role = await phone.look('the roles are listed', 20_000, async () => (await phone.screen()).find(node => /@Design/.test(node.name)))
  await phone.picture('b13-roles', 'The Group’s roles: @Design')
  writeFileSync(join(out, 'b13-roles-calls.json'), JSON.stringify(await report('calls()'), null, 1) + '\n')
  if (!role.enabled) throw new Error('@Design is listed but cannot be opened (disabled)')
})

await step('An approval card: Allow Once with the PIN', REAL_PIN, async () => {
  await launch()
  await openGroups()
  await openDesign()
  await seek('Allow Once')
  await phone.picture('b14-approval-card', 'An approval card for Jo’s bot Notes, under Lee’s question')
  await phone.tap('Allow Once')
  await answerPin(true)
  await phone.look('the card was decided', 30_000, async () => (await report('card()')).some(card => card.state === 'sent'))
  await sleep(1500)
  await phone.picture('b15-approval-allowed', 'After Allow Once and the PIN')
})

await step('Removed while the channel is open: the text goes, no message box, a late answer brings nothing back', MADE_UP, async () => {
  await launch()
  await openGroups()
  await openDesign()
  await phone.picture('b16-before-removal', 'The chat open, just before the removal')
  // A list read that begins before the removal and answers after it.
  await report("hold('groups.list')")
  await report("tell({ groupId: 'atlas', reason: 'revision', revision: '8' })")
  await phone.look('a list read is under way', 20_000, async () => (await report('waiting()')).includes('groups.list'))
  await report('remove()')
  await phone.look('the chat let go of the Group', 30_000, async () => (await shown('They look lovely.')) === 0 && !(await composer()))
  await phone.picture('b17-removed', 'Removed: the messages and the message box are gone')
  await report("release('groups.list')")
  await sleep(4000)
  const late = (await shown('They look lovely.')) > 0 || !!(await composer())
  await phone.picture('b18-late-answer', 'After the late answer from before the removal')
  if (late) throw new Error('the late answer brought the chat back')
})

await step('App restart in between', MADE_UP, async () => {
  await launch()
  await openGroups()
  await openDesign()
  await phone.picture('b19-after-restart', 'After closing and starting the app again')
})

await step('Offline: saved messages stay, read-only', MADE_UP, async () => {
  // Read once online, so there is something saved; then offline.
  await launch()
  await openGroups()
  await openDesign()
  await launch({ offline: true })
  await openGroups()
  await openDesign()
  const screen = await phone.picture('b20-offline', 'Offline: the saved messages of #design; nothing can be sent')
  if (!screen.some(node => node.name === 'They look lovely.')) throw new Error('the saved messages are not shown')
  const send = screen.find(node => node.name === 'Send')
  if (send?.enabled) throw new Error('Send is enabled offline')
  if (screen.some(node => node.name === 'Write privately')) throw new Error('private writing is offered offline')
  return 'saved messages shown; Send disabled; no private writing'
})

await step('Dark theme', MADE_UP, async () => {
  await phone.shell('cmd uimode night yes')
  try {
    await launch()
    await openGroups()
    await openDesign()
    await phone.picture('b21-dark', 'The #design chat in the dark theme')
  } finally { await phone.shell('cmd uimode night no') }
})

await step('Large text (1.3)', MADE_UP, async () => {
  await phone.shell('settings put system font_scale 1.3')
  try {
    await launch()
    await openGroups()
    await openDesign()
    await phone.picture('b22-large-text', 'The #design chat with text at 1.3')
  } finally { await phone.shell('settings put system font_scale 1.0') }
})

await phone.shell('log -t groups-report part-B-ends').catch(() => {})
await sleep(2000)
// The device's log as streamed to the runner from each emulator's boot: it must cover part B, and hold no crash.
const { readdirSync } = await import('node:fs')
const logs = readdirSync(out).filter(name => /^logcat-\d+\.txt$/.test(name)).sort().map(name => readFileSync(join(out, name), 'utf8')).join('\n')
const covered = logs.includes('part-B-begins') && logs.includes('part-B-ends')
const crashed = logs.split('\n').filter(line => /FATAL EXCEPTION|ANR in|Fatal signal|AndroidRuntime: Process: com\.ryspa/.test(line) && /com\.ryspa\.mousse\.client|AndroidRuntime/.test(line))
steps.push({
  name: 'No crash in the device log during part B', coverage: 'real app',
  ok: covered && !crashed.length,
  said: !covered ? `the streamed log does not cover part B (${logs.length} characters; begin ${logs.includes('part-B-begins')}, end ${logs.includes('part-B-ends')})` : crashed.length ? crashed.slice(0, 10).join(' / ') : `none in ${logs.split('\n').length} lines`,
})
writeFileSync(join(out, 'b-steps.json'), JSON.stringify({ steps, pictures: phone.pictures, losses, restarts }, null, 2) + '\n')
for (const one of steps) console.log(`${one.ok ? 'ok  ' : one.ok === null ? 'NOT ' : 'FAIL'} ${one.name} [${one.coverage}]: ${one.said}`)
page?.close()
if (steps.some(one => one.ok === false)) process.exitCode = 1
