// The cheap first run of the fresh-install check, before any emulator: the server and the native client built from the
// mousse-spaces revision the phone pins, the server started on the runner's private address, the Group made, an
// invitation issued by the native client, and its Join link read back. `node server-check.mjs <server> <client> <out>`.
//
// What showed each fact is said with it: the server (its own command line and its files), the native client (its
// answers over its pipe) or the check itself (reading the link's bytes). Nothing of the phone app is used here.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { joinLinkFacts } from './locator.mjs'
import { Failed, NativeClient, opId, privateAddress, Server } from './spaces.mjs'
import { ABILITIES, addOwnBot, saveLong } from './own-bot.mjs'

const [serverBinary, clientBinary, outArg] = process.argv.slice(2)
if (!serverBinary || !clientBinary || !outArg) throw new Failed('usage: server-check.mjs <server binary> <client binary> <out folder>')
const out = resolve(outArg)
mkdirSync(out, { recursive: true })

const facts = []
/** One fact, with what showed it. A fact that fails ends the check; what came before stays in the report. */
async function step(what, shownBy, act) {
  const from = Date.now()
  try {
    const detail = await act()
    facts.push({ what, shownBy, ok: true, ms: Date.now() - from, ...(detail === undefined ? {} : { detail }) })
    console.log(`ok   ${what} [${shownBy}]${detail === undefined ? '' : ' ' + JSON.stringify(detail)}`)
    return detail
  } catch (error) {
    facts.push({ what, shownBy, ok: false, ms: Date.now() - from, problem: error.message })
    console.log(`FAIL ${what} [${shownBy}]: ${error.message}`)
    throw error
  }
}

const server = new Server({ binary: resolve(serverBinary), folder: join(out, 'server'), log: join(out, 'server.log') })
let owner
let failed
const group = { name: 'Harbour Bakery' }
try {
  const address = await step('the runner has a private address for the server', 'check', () => privateAddress())
  await step('the server gets a certificate for that address, its signing key and a creator key', 'server command line', async () => {
    await server.prepare(address)
    return { address: server.address, fingerprint: server.fingerprint }
  })
  await step(`the owner's key, and ${group.name} made with it`, 'server command line', async () => {
    await server.keygen('mina.key')
    Object.assign(group, await server.makeGroup({ name: group.name, owner: 'Mina', ownerKey: 'mina.key' }))
    return { group: group.group, general: group.general }
  })
  await step('the server starts and listens on the private address', 'server', () => server.start())
  await step("the native client opens with the owner's key", 'native client', async () => {
    server.provision(join(out, 'mina'), { groups: [group.group], keys: { [group.group]: 'mina.key' } })
    // As a desktop whose readers take more: both abilities, announced to the owner's other devices (there are none).
    owner = new NativeClient({ binary: resolve(clientBinary), folder: join(out, 'mina'), abilities: ABILITIES })
    const hello = await owner.ready
    if (hello?.version !== 2) throw new Failed(`hello answered version ${hello?.version}`)
    if (JSON.stringify(hello.abilities) !== JSON.stringify(ABILITIES)) throw new Failed(`hello declared ${JSON.stringify(hello.abilities)}, not ${JSON.stringify(ABILITIES)}`)
    for (const op of ['groups.personal.list', 'groups.personal.add', 'groups.rights.read', 'groups.rights.save']) if (!hello.capabilities?.includes(op)) throw new Failed(`the client does not offer ${op}`)
    for (const op of ['groups.invite', 'groups.pending.list', 'groups.pending.decide', 'groups.join.preview']) if (!hello.capabilities?.includes(op)) throw new Failed(`the client does not offer ${op}`)
    return { capabilities: hello.capabilities.length }
  })
  await step(`the native client lists ${group.name}, read from the server`, 'native client', async () => {
    const { groups = [] } = await owner.request('groups.list', {})
    // The client names a Group by its own ID, which need not be the server's wire ID; both are kept.
    const listed = groups.filter((one) => one.name === group.name)
    if (listed.length !== 1 || listed[0].unreachable) throw new Failed(`listed ${JSON.stringify(groups.map((one) => ({ name: one.name, unreachable: one.unreachable })))}`)
    group.clientId = listed[0].groupId
    return { clientId: group.clientId, sameAsServer: group.clientId === group.group }
  })
  const locator = await step('the native client issues a member invitation for an hour', 'native client', async () => {
    const answer = await owner.request('groups.invite', { groupId: group.clientId, opId: opId(), action: 'invite.issue', purpose: 'member', expires: Date.now() + 60 * 60_000 })
    if (answer?.groupId !== group.clientId || answer.purpose !== 'member' || typeof answer.locator !== 'string') throw new Failed(`answered ${JSON.stringify({ ...answer, locator: answer?.locator ? '(given)' : undefined })}`)
    group.inviteId = answer.inviteId
    return answer.locator
  })
  await step('the Join link names this server, its fingerprint, this Group and a later expiry', 'check (the link\'s own bytes)', () => {
    const link = joinLinkFacts(locator)
    const problems = []
    if (link.prefix !== 'mousse://spaces/join#msj2_' && link.prefix !== 'msj2_') problems.push(`prefix ${link.prefix}`)
    if (link.origin !== `https://${server.address}`) problems.push(`origin ${link.origin}, not https://${server.address}`)
    if (link.fingerprint !== server.fingerprint) problems.push(`fingerprint ${link.fingerprint}, not ${server.fingerprint}`)
    if (link.group !== group.group) problems.push(`Group ${link.group}, not the server's ${group.group}`)
    if (!(link.expires > Date.now())) problems.push(`expires ${link.expires}`)
    if (link.purpose !== 'join') problems.push(`purpose ${link.purpose}`)
    if (problems.length) throw new Failed(problems.join('; '))
    return { prefix: link.prefix, origin: link.origin, trust: link.trust, expiresInMin: Math.round((link.expires - Date.now()) / 60_000) }
  })
  await step('the native client reads the link back offline as a standalone link to this server', 'native client', async () => {
    const preview = await owner.request('groups.join.preview', { locator })
    if (preview?.kind !== 'standalone') throw new Failed(`kind ${preview?.kind}`)
    return { kind: preview.kind, host: preview.host, fingerprint: preview.fingerprint, expires: preview.expires }
  })
  await step('nobody has asked to join yet', 'native client', async () => {
    const { requests = [] } = await owner.request('groups.pending.list', { groupId: group.clientId })
    if (requests.length) throw new Failed(`${requests.length} request(s)`)
  })
  // mousse-client#539, step 0: the client path the phone's bot sheet relies on, before any emulator. A refusal ends the
  // run here, with the client's exact code.
  const bot = await step('[server] the owner\'s native client adds a personal bot of its own to #general, with 300 skills chosen', 'native client', async () => {
    const { channels = [] } = await owner.request('groups.info', { groupId: group.clientId })
    const general = channels.find((one) => one.isGeneral || one.name === 'general')?.channelId
    if (!general) throw new Failed('no #general in the Group')
    return addOwnBot((op, input) => owner.request(op, input), { groupId: group.clientId, channelId: general })
  })
  await step('[server] it saves 3,000 characters of about with all 300 skills on, and reads both back whole', 'native client', () =>
    saveLong((op, input) => owner.request(op, input), { groupId: group.clientId, botId: bot.botId }))
  // The link is kept for the phone's steps: a made-up Group on a throwaway server, never a real person's.
  writeFileSync(join(out, 'join-link.txt'), locator + '\n')
} catch (error) {
  failed = error
} finally {
  await owner?.stop().catch(() => {})
  await server.stop().catch(() => {})
  writeFileSync(join(out, 'server-check.json'), JSON.stringify({ address: server.address, fingerprint: server.key && server.fingerprint, group: group.group, facts }, null, 2))
  const lines = ['## Fresh install: the server side', '', '| | Step | Shown by |', '| --- | --- | --- |',
    ...facts.map((one) => `| ${one.ok ? 'ok' : '**FAIL**'} | ${one.what}${one.ok ? '' : ': ' + one.problem} | ${one.shownBy} |`), '',
    'Server and native client: built from the mousse-spaces revision in scripts/prepare-spaces.mjs. No phone, no desktop app, no Mousse Plus.',
    '', 'Steps marked [server] are mousse-client#539 SERVER coverage only: the stdio native client as a desktop that declared both abilities. They say nothing of the phone, whose coverage is in the phone job\'s report.']
  writeFileSync(join(out, 'server-check.md'), lines.join('\n') + '\n')
}
if (failed) process.exit(1)
