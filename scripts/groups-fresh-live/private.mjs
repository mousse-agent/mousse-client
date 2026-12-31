// The creator's side of mousse-client#570's journeys, over the native client (crates/mousse-spaces-client,
// src/groups/private.rs at the pinned mousse-spaces revision): a private conversation under a channel message, its
// replies, and a member taken out of it. Shared by private-prereq.mjs and reply-pills.mjs.
import { Failed, opId, sleep, until } from './spaces.mjs'

/** A native client joins by `locator` as `name`; the owner lets it in. Gives { groupId, memberId }. */
export async function joinNative({ owner, member, groupId, locator, name }) {
  const operationId = opId()
  const asked = await member.request('groups.join', { operationId, locator, displayName: name })
  const request = await until('the owner sees the request', 20_000, async () => {
    const { requests = [] } = await owner.request('groups.pending.list', { groupId })
    return requests.find((one) => one.displayName === name && one.comparison === asked.comparison)
  })
  const { revision } = await owner.request('groups.info', { groupId })
  await owner.request('groups.pending.decide', { groupId, opId: opId(), expectedRevision: revision, requestId: request.requestId, approve: true })
  const joined = await until('the member is in', 30_000, async () => {
    const status = await member.request('groups.join.status', { operationId })
    if (status.state === 'failed' || status.state === 'cancelled') throw new Failed(`join ${status.state} ${status.errorCode ?? ''}`)
    return status.state === 'joined' ? status : undefined
  }, 1000)
  return { groupId: joined.groupId, memberId: joined.memberId }
}

/** Retries `act` a few times on a busy server; a refusal with a code other than these fails at once. */
async function retried(act, codes = ['timeout', 'unavailable', 'busy', 'uncertain', 'stale_revision']) {
  for (let tries = 0; ; tries++) {
    try { return await act() } catch (error) {
      if (tries >= 4 || !codes.includes(error.code)) throw error
      await sleep(1000 * (tries + 1))
    }
  }
}

/**
 * The owner writes `text` in the channel, starts a private conversation under it with `memberId`, and replies in it
 * with each of `replies`. Gives { under, conversationId, unsealed }.
 */
export async function createPrivateUnder(owner, { groupId, channelId, memberId, text, start = 'Just between us', replies = [] }) {
  await owner.request('groups.private.channels', { groupId })
  const sent = await retried(() => owner.request('groups.send', { groupId, channelId, clientMessageId: opId(), text, mentions: [] }))
  const under = sent.messageId ?? sent.receipt?.messageId
  if (!/^[0-9a-f]{32}$/.test(under ?? '')) throw new Failed(`groups.send gave no message ID: ${JSON.stringify(Object.keys(sent))}`)
  const clientMessageId = opId()
  const started = await retried(() => owner.request('groups.private.start', { groupId, channelId, memberIds: [memberId], botIds: [], clientMessageId, text: start, mentions: [], audienceVersion: 1, under }))
  const conversationId = started.conversationId
  const row = await rowOf(owner, { groupId, channelId, conversationId })
  for (const reply of replies) {
    await retried(() => owner.request('groups.private.send', { groupId, conversationId, clientMessageId: opId(), text: reply, mentions: [], audienceVersion: Number(row.audience.version) }))
  }
  return { under, conversationId, unsealed: started.unsealedDevices ?? [] }
}

/** The owner's own row of a conversation, from `groups.private.list`. */
export async function rowOf(client, { groupId, channelId, conversationId }) {
  return until('the conversation is listed', 20_000, async () => {
    const { conversations = [] } = await client.request('groups.private.list', { groupId, channelId })
    return conversations.find((one) => one.conversationId === conversationId)
  })
}

/** The owner takes every chosen member out of the conversation (the starter and owner stay readers). */
export async function removeFromPrivate(owner, { groupId, conversationId, channelId }) {
  const channels = channelId ? [channelId] : (await owner.request('groups.private.channels', { groupId })).channelIds
  let row
  for (const one of channels) {
    const { conversations = [] } = await owner.request('groups.private.list', { groupId, channelId: one })
    row = conversations.find((c) => c.conversationId === conversationId)
    if (row) break
  }
  if (!row) throw new Failed('the owner does not list the conversation')
  const before = row.audience.readers.map((one) => one.why)
  const answer = await owner.request('groups.private.people', { groupId, conversationId, memberIds: [], botIds: [], opId: opId(), audienceVersion: Number(row.audience.version) })
  return { readersBefore: before, unsealed: answer.unsealedDevices ?? [] }
}
