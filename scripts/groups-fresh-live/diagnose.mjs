// Diagnosis: why the line under #general says "Can't check who can read this right now." on a private server. After
// the phone is in, and again after a restart, the app's own MousseGroups plugin is asked over the debug socket for
// session(), groups.list, groups.features, groups.audience and groups.info, each timed, with its answer or its error code;
// then features and audience once more alone, with the app in the background so its own reads are not running. The
// owner's native client is asked the same features and audience. Nothing is judged; everything is kept.
//
// node diagnose.mjs <server binary> <client binary> <out> <apk> <pin>
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createKit, GROUP, SHOWN, SIMULATED, sleep } from './kit.mjs'

const [serverBinary, clientBinary, out, apk, pin] = process.argv.slice(2)
const kit = createKit({ serverBinary, clientBinary, out, apk, pin })
const { phone } = kit
const NO_READERS = 'Can’t check who can read this right now.'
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

/** The owner's native client asked the same features and audience, timed. */
async function askOwner() {
  await kit.openOwner()
  const timed = async (op, input) => {
    const from = Date.now()
    try { const answer = scrub(await kit.owner.request(op, input)); return { ms: Date.now() - from, answer } } catch (error) { return { ms: Date.now() - from, code: error.code ?? null, message: String(error.message).slice(0, 300) } }
  }
  return {
    features: await timed('groups.features', { groupId: kit.group.clientId }),
    audience: await timed('groups.audience', { groupId: kit.group.clientId, channelId: kit.group.general }),
  }
}

async function round(name, picture) {
  const screen = await phone.picture(picture, `#general ${name}`)
  const line = screen.find((node) => node.name === NO_READERS || /can read this|Readers|read this/i.test(node.name))
  note(`${name}: the line under #general`, SHOWN.app, { says: line?.name ?? '(no such line)' })
  const attempt = (act) => act().catch((error) => ({ error: String(error.message ?? error).slice(0, 300) }))
  const together = await attempt(() => askPlugin(['list', 'features', 'audience', 'info']))
  note(`${name}: session, list, features, audience, info, asked one after the other`, SHOWN.plugin, together)
  // Alone: the app stays in front (in the background Android pauses its page), idle for 20 s so its own reads are done.
  await sleep(20_000)
  const alone = await attempt(() => askPlugin(['features', 'audience']))
  note(`${name}: features and audience again, alone (app in front, idle for 20 s)`, SHOWN.plugin, alone)
  const owner = await attempt(askOwner)
  note(`${name}: the owner's native client, the same features and audience`, SHOWN.client, owner)
  facts.rounds.push({ name, line: line?.name ?? null, together, alone, owner })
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
