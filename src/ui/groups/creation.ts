import type { Directory } from './useGroups'

export type GroupDestination = 'hosted' | { serverHandle: string }
export type GroupCreateRequest = {
  opId: string
  target: GroupDestination
  name: string
  displayName: string
}

export type ServerCandidate = {
  candidateId: string
  host: string
  fingerprint: string
  trust: 'verified' | 'unverified' | 'mismatch'
  capabilities: string[]
}

export type CreationResult =
  | { state: 'created'; groupId: string; channelId?: string }
  | { state: 'pending' | 'cancelling' }
  | { state: 'failed'; errorCode?: string }

export type Usage = { used: number; limit: number }
export type CreationSession = {
  port: {
    'groups.create'(input: GroupCreateRequest): Promise<CreationResult>
  } & ({
    kind: 'hosted'
    usage(): Promise<Usage>
    'groups.cancel'(input: GroupCreateRequest): Promise<CreationResult>
  } | {
    kind: 'private'
    review(value: string): Promise<ServerCandidate>
    confirm(candidateId: string): Promise<{ state: string; serverHandle?: string }>
  })
  pending?: { request: GroupCreateRequest }
}

export async function bounded<T>(reply: Promise<T>) {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([reply, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error()), 10_000)
    })])
  } finally {
    clearTimeout(timer)
  }
}

function complete(ids: string[], actual: string[]) {
  const members = new Set(ids)
  return ids.length === actual.length && members.size === ids.length && new Set(actual).size === ids.length
    && actual.every(id => id && members.has(id))
}

// The receipt alone is not a grant. Only select a fresh owner view with the
// actual default channel and a roster matching the same revision.
export async function verifyCreated(directory: Directory, receipt: Extract<CreationResult, { state: 'created' }>, active: () => boolean) {
  const fresh = await directory.revalidate()
  if (!fresh?.current() || fresh.status !== 'ready' || !active() || fresh.session.creation !== directory.session.creation) return
  const summary = fresh.groups.find(g => g.groupId === receipt.groupId)
  const general = summary?.channels.find(c => c.isGeneral)
  if (!summary || summary.role !== 'owner' || !general || general.name !== 'general'
    || (receipt.channelId !== undefined && receipt.channelId !== general.channelId)) return
  const { groupId, myMemberId, revision } = summary
  const { channelId } = general
  const [group, channel] = await bounded(Promise.all([
    fresh.session.request('groups.info', { groupId }),
    fresh.session.request('groups.channels.info', { groupId, channelId }),
  ]))
  if (!active() || !fresh.current() || group.groupId !== groupId || group.name !== summary.name
    || group.role !== 'owner' || group.myMemberId !== myMemberId
    || !group.members.some(m => m.memberId === myMemberId && m.role === 'owner')
    || group.revision !== revision || channel.revision !== revision
    || channel.groupId !== groupId || channel.channelId !== channelId || !channel.isGeneral || channel.name !== 'general'
    || group.channels.filter(c => c.isGeneral).length !== 1
    || !group.channels.some(c => c.isGeneral && c.channelId === channelId && c.name === channel.name)
    || !complete(group.members.map(m => m.memberId), channel.memberIds)
    || !complete(group.bots.map(b => b.botId), channel.botIds)
    || group.bots.some(b => !channel.memberIds.includes(b.ownerMemberId))) return
  return { summary, channelId, current: fresh.current }
}

// Only normalize bracketed IPv6. Preserve explicit ports, including :443,
// and reject alternate numeric host spellings that the URL parser rewrites.
function displayServerHost(host: string) {
  if (typeof host !== 'string' || host.length > 259) return
  const match = /^(\[[0-9a-f:]+\]|[a-z0-9.-]+)(:[1-9]\d{0,4})?$/i.exec(host)
  if (!match) return
  try {
    const { hostname } = new URL('https://' + host)
    if (host.startsWith('[')) return hostname + (match[2] ?? '')
    return hostname === match[1].toLowerCase() ? host : undefined
  } catch {
    return
  }
}

export function trustedHost(candidate: ServerCandidate) {
  if (candidate.trust !== 'verified' || !candidate.candidateId?.trim() || !candidate.fingerprint?.trim()
    || !Array.isArray(candidate.capabilities) || !candidate.capabilities.includes('create')) return
  return displayServerHost(candidate.host)
}
