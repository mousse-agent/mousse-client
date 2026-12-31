// mousse-client#570 prerequisite, with no emulator: can the runner's native client (the creator) do what the phone
// journeys need? A second native client stands in for the phone's member here.
//   1. start a private conversation under a #general message that includes the other member (`groups.private.start`, `under`),
//   2. reply in it so the member's `groups.private.list` row has repliers and count > 0,
//   3. take the member out of it (`groups.private.people`),
//   4. post in another channel.
// node private-prereq.mjs <server binary> <client binary> <out>
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { Failed, NativeClient, opId, privateAddress, Server, sleep, until } from './spaces.mjs'
import { createPrivateUnder, removeFromPrivate, joinNative } from './private.mjs'

const [serverBinary, clientBinary, outArg] = process.argv.slice(2)
const out = resolve(outArg)
mkdirSync(out, { recursive: true })
const facts = []
async function step(what, act) {
  try {
    const detail = await act()
    facts.push({ what, ok: true, ...(detail === undefined ? {} : { detail }) })
    console.log(`ok   ${what}${detail === undefined ? '' : ' ' + JSON.stringify(detail).slice(0, 600)}`)
    return detail
  } catch (error) {
    facts.push({ what, ok: false, problem: String(error.message ?? error) })
    console.log(`FAIL ${what}: ${error.message ?? error}`)
    throw error
  }
}

const server = new Server({ binary: resolve(serverBinary), folder: join(out, 'server'), log: join(out, 'server.log') })
const group = { name: 'Harbour Bakery' }
let owner, kit, failed
try {
  await step('server up with a Group', async () => {
    await server.prepare(privateAddress())
    await server.keygen('mina.key')
    Object.assign(group, await server.makeGroup({ name: group.name, owner: 'Mina', ownerKey: 'mina.key' }))
    await server.start()
  })
  const hello = await step('owner native client opens; private ops offered', async () => {
    server.provision(join(out, 'mina'), { groups: [group.group], keys: { [group.group]: 'mina.key' } })
    owner = new NativeClient({ binary: resolve(clientBinary), folder: join(out, 'mina') })
    const said = await owner.ready
    const wanted = ['groups.private.channels', 'groups.private.start', 'groups.private.send', 'groups.private.people', 'groups.private.list', 'groups.channels.create']
    const missing = wanted.filter((op) => !said.capabilities?.includes(op))
    if (missing.length) throw new Failed(`not offered: ${missing.join(', ')}`)
    const { groups = [] } = await owner.request('groups.list', {})
    group.clientId = groups.find((one) => one.name === group.name)?.groupId
    const info = await owner.request('groups.info', { groupId: group.clientId })
    group.general = info.channels.find((one) => one.isGeneral || one.name === 'general')?.channelId
    return { version: said.version, features: await owner.request('groups.features', { groupId: group.clientId }).catch((e) => e.code) }
  })
  const member = await step('a second native member (Kit) joins by a Join link and is let in', async () => {
    const answer = await owner.request('groups.invite', { groupId: group.clientId, opId: opId(), action: 'invite.issue', purpose: 'member', expires: Date.now() + 3600_000 })
    server.provision(join(out, 'kit'), { groups: [] })
    kit = new NativeClient({ binary: resolve(clientBinary), folder: join(out, 'kit') })
    return joinNative({ owner, member: kit, groupId: group.clientId, locator: answer.locator, name: 'Kit' })
  })
  await step('both announce their seal keys (groups.private.channels)', async () => {
    const a = await owner.request('groups.private.channels', { groupId: group.clientId })
    const b = await kit.request('groups.private.channels', { groupId: member.groupId })
    return { ownerChannels: a.channelIds.length, kitChannels: b.channelIds.length }
  })
  const made = await step('owner: #general message, private conversation under it with Kit, two replies', () =>
    createPrivateUnder(owner, { groupId: group.clientId, channelId: group.general, memberId: member.memberId, text: 'Fresh loaves at 7', replies: ['Can you hold two for me?', 'Sure, they are set aside'] }))
  const row = await step('Kit lists it under that message with repliers and count > 0', async () => {
    const rows = await until('the row', 20_000, async () => {
      const { conversations = [] } = await kit.request('groups.private.list', { groupId: member.groupId, channelId: group.general })
      return conversations.find((one) => one.conversationId === made.conversationId && one.count !== '0' && Number(one.count) > 0) ?? undefined
    })
    if (rows.under !== made.under) throw new Failed(`under ${rows.under}, not ${made.under}`)
    if (!rows.repliers?.length) throw new Failed('no repliers')
    return { count: rows.count, repliers: rows.repliers.length, under: rows.under === made.under, audienceVersion: rows.audience?.version }
  })
  await step('owner takes Kit out of it (groups.private.people)', () => removeFromPrivate(owner, { groupId: group.clientId, conversationId: made.conversationId }))
  await step('Kit no longer lists it', async () => {
    await until('the row gone', 20_000, async () => {
      const { conversations = [] } = await kit.request('groups.private.list', { groupId: member.groupId, channelId: group.general })
      return conversations.every((one) => one.conversationId !== made.conversationId) || undefined
    })
  })
  await step('owner makes #deliveries with Kit and posts there; Kit reads it', async () => {
    const { revision } = await owner.request('groups.info', { groupId: group.clientId })
    const ownerId = (await owner.request('groups.private.channels', { groupId: group.clientId })).memberId
    const { channelId } = await owner.request('groups.channels.create', { groupId: group.clientId, opId: opId(), expectedRevision: revision, name: 'deliveries', memberIds: [ownerId, member.memberId], botIds: [] })
    await owner.request('groups.send', { groupId: group.clientId, channelId, clientMessageId: opId(), text: 'Van leaves at 9', mentions: [] })
    await sleep(500)
    const page = await until('Kit reads it', 20_000, async () => {
      const got = await kit.request('groups.open', { groupId: member.groupId, channelId }).catch(() => undefined)
      return got?.messages?.some((one) => one.text === 'Van leaves at 9') || undefined
    })
    return { channelId, read: page }
  })
} catch (error) {
  failed = error
} finally {
  await owner?.stop().catch(() => {})
  await kit?.stop().catch(() => {})
  await server.stop().catch(() => {})
  writeFileSync(join(out, 'prereq.json'), JSON.stringify(facts, null, 2))
  writeFileSync(join(out, 'prereq.md'), ['## #570 prerequisite (native clients only)', '', ...facts.map((one) => `- ${one.ok ? 'ok' : '**FAIL**'} ${one.what}${one.ok ? '' : ': ' + one.problem}`)].join('\n') + '\n')
}
if (failed) process.exit(1)
