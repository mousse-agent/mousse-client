// Diagnosis: does the line under #general ("Can't check who can read this right now.") correct itself on a private
// server? After the phone is in, and again after a restart, the line is read about twice a second for 30 s from the
// moment #general shows, with nothing touched and nothing asked over the debug socket. Still "Can't check" then: back to
// the list and into #general again for 15 s more, and only then the app's own MousseGroups plugin is asked once.
// Nothing is judged; everything is kept.
//
// node diagnose.mjs <server binary> <client binary> <out> <apk> <pin>
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createKit, GROUP, SHOWN, SIMULATED, sleep, WELCOME } from './kit.mjs'

const [serverBinary, clientBinary, out, apk, pin] = process.argv.slice(2)
const kit = createKit({ serverBinary, clientBinary, out, apk, pin })
const { phone } = kit
const NO_READERS = 'Can’t check who can read this right now.'
const CHECKING = 'Checking who can read this…'
const facts = { simulated: SIMULATED, notes: [], rounds: [] }
const note = (what, shownBy, detail) => {
  facts.notes.push({ what, shownBy, detail })
  console.log(`---- ${what} [${shownBy}] ${JSON.stringify(detail).slice(0, 600)}`)
}

/** Leaves out what is secret or noise in the answers: keys, links, session IDs. Made-up data otherwise. */
const scrub = (value) => JSON.parse(JSON.stringify(value ?? null, (key, inner) => (/(sessionId|locator|key|secret|token|signature)$/i.test(key) ? '(left out)' : inner)))

/** The page asks the plugin, one call after the other, each timed. `which`: the calls to make. */
async function askPlugin(which) {
  const page = await phone.page()
  try {
    return scrub(await page.evaluate(`(async () => {
      const plugin = window.Capacitor?.Plugins?.MousseGroups
      if (!plugin) return { error: 'no MousseGroups plugin on the page' }
      const timed = async (call) => { const from = performance.now(); try { const answer = await call(); return { ms: Math.round(performance.now() - from), answer } } catch (error) { return { ms: Math.round(performance.now() - from), code: error?.code ?? null, message: String(error?.message ?? error).slice(0, 300) } } }
      const out = {}
      out.session = await timed(() => plugin.session())
      const session = out.session.answer
      if (!session?.sessionId) return out
      const ask = (method, input) => timed(() => plugin.request({ sessionId: session.sessionId, method, input }))
      const list = await ask('groups.list', {})
      const group = list.answer?.groups?.find((one) => one.name === ${JSON.stringify(GROUP)})
      const channel = group?.channels?.find((one) => one.isGeneral || one.name === 'general')
      if (${JSON.stringify(which)}.includes('list')) out.list = list
      if (!group) return { ...out, list }
      for (const name of ${JSON.stringify(which)}) {
        if (name === 'features') out.features = await ask('groups.features', { groupId: group.groupId })
        if (name === 'audience') out.audience = channel ? await ask('groups.audience', { groupId: group.groupId, channelId: channel.channelId }) : { error: 'no #general in the list' }
        if (name === 'info') out.info = await ask('groups.info', { groupId: group.groupId })
      }
      return out
    })()`))
  } finally { page.close() }
}

/**
 * The readers line under #general, read about twice a second for `ms` from now, touching nothing and asking nothing over
 * the debug socket. Each distinct text with the time since the start, and the text at the end.
 */
async function sample(ms) {
  const from = Date.now()
  const seen = []
  while (Date.now() - from < ms) {
    const names = (await phone.screen().catch(() => [])).map((node) => node.name)
    const line = names.find((text) => text === NO_READERS || text === CHECKING || text.startsWith('Can read') || text.startsWith('Could read at')) ?? '(no readers line on screen)'
    if (seen.at(-1)?.text !== line) seen.push({ atMs: Date.now() - from, text: line })
    await sleep(500)
  }
  return { seen, last: seen.at(-1)?.text ?? null, samplingMs: ms }
}

async function round(name, picture) {
  // Started the moment #general shows: openChannel returns as soon as the owner's message is on screen.
  const first = await sample(30_000)
  await phone.picture(picture, `#general ${name}, after 30 s untouched`)
  note(`${name}: the readers line, read about twice a second for 30 s, untouched`, SHOWN.app, first)
  const result = { name, first }
  if (first.last === NO_READERS) {
    await phone.tap('Back').catch(() => phone.shell('input keyevent 4'))
    await phone.look('the Groups list', 30_000, () => phone.find('Open #general'))
    await phone.tap('Open #general')
    await phone.look('#general again', 30_000, () => phone.says(WELCOME))
    result.again = await sample(15_000)
    await phone.picture(`${picture}-again`, `#general ${name}, opened again, after 15 s`)
    note(`${name}: back to the list and into #general again, 15 s more`, SHOWN.app, result.again)
    if (result.again.last === NO_READERS) {
      result.plugin = await askPlugin(['list', 'features', 'audience', 'info']).catch((error) => ({ error: String(error.message ?? error).slice(0, 300) }))
      note(`${name}: still "Can’t check": the app's own plugin asked once, one call after the other`, SHOWN.plugin, result.plugin)
    }
  }
  facts.rounds.push(result)
}

let failed
try {
  note('the server, the Group and the owner\'s first message', SHOWN.server, await kit.bringUp())
  await kit.joinedClean()
  note('the phone is in, in #general', SHOWN.app, { in: true })
  await round('right after joining', 'a-06-in-the-group')
  await phone.close()
  await phone.start()
  await kit.openChannel()
  await round('after a restart', 'a-07-after-restart')
} catch (error) {
  failed = error
  note('the diagnosis stopped', 'check', String(error.message ?? error))
  await phone.picture('a-failed', 'On screen when the diagnosis stopped').catch(() => {})
} finally {
  facts.crashes = await phone.crashes().catch(() => [])
  await kit.stopOwner().catch(() => {})
  await kit.server.stop().catch(() => {})
  writeFileSync(join(kit.out, 'diagnose.json'), JSON.stringify(facts, null, 2))
  const lines = ['## Diagnosis: who can read #general on a private server', '',
    ...facts.notes.map((one) => `- **${one.what}** [${one.shownBy}]\n\n  \`\`\`json\n  ${JSON.stringify(one.detail)}\n  \`\`\``),
    '', '**Simulated:**', ...SIMULATED.map((line) => `- ${line}`),
    ...(facts.crashes.length ? ['', '**The app crashed:**', '```', ...facts.crashes.slice(0, 20), '```'] : [])]
  writeFileSync(join(kit.out, 'diagnose.md'), lines.join('\n') + '\n')
}
if (failed) process.exit(1)
