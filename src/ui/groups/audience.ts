import type { GroupAudience, GroupReader, ReaderReason } from './groupPermissions'

const REASONS = new Set<ReaderReason>(['you', 'started', 'chosen', 'member', 'bot_owner', 'runs_computer', 'group_owner'])

/** Readers as they must be to be shown: anything else is not known, never a shorter list. */
export function isAudience(value: unknown): value is GroupAudience {
  if (typeof value !== 'object' || value === null) return false
  const { version, everyone, readers, bots, laterReadEarlier } = value as Partial<GroupAudience>
  return Number.isSafeInteger(version) && typeof everyone === 'boolean' && typeof laterReadEarlier === 'boolean'
    && Array.isArray(readers) && (everyone || readers.length > 0)
    && readers.every(r => typeof r?.memberId === 'string' && typeof r.name === 'string' && !!r.name && REASONS.has(r.why))
    && Array.isArray(bots) && bots.every(b => typeof b?.botId === 'string' && typeof b.name === 'string')
}

/** Why somebody reads it, when that is more than being in it. */
export function reasonWords({ why, botId }: GroupReader, bots: GroupAudience['bots']): string | undefined {
  const bot = bots.find(b => b.botId === botId)?.name
  if (why === 'bot_owner') return bot ? `${bot}’s owner` : 'Owner of a bot here'
  if (why === 'runs_computer') return bot ? `Runs ${bot}’s computer` : 'Runs a bot’s computer'
  if (why === 'group_owner') return 'Group owner'
  if (why === 'started') return 'Started this'
  return undefined
}

export const joinNames = (names: readonly string[]) =>
  names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`

/**
 * The readers in one line: "you, Scout, Sam (Scout’s owner) and Ana (Group owner)". With more than `most`, the rest are
 * counted, never cut off, and somebody who reads it for another reason than being in it is named first.
 */
export function readersWords(audience: GroupAudience, most = Infinity): string {
  const said = (r: GroupReader) => (r.why === 'you' ? 'you' : reasonWords(r, audience.bots) && r.why !== 'started' ? `${r.name} (${reasonWords(r, audience.bots)})` : r.name)
  const rank = (r: GroupReader) => (r.why === 'you' ? 0 : ['bot_owner', 'runs_computer', 'group_owner'].includes(r.why) ? 1 : 2)
  const all = most === Infinity ? audience.readers : [...audience.readers].sort((a, b) => rank(a) - rank(b))
  const you = all.filter(r => r.why === 'you'), others = all.filter(r => r.why !== 'you')
  const names = [...you.map(said), ...(most === Infinity ? audience.bots.map(b => b.name) : []), ...others.map(said)]
  if (names.length <= most) return joinNames(names)
  const rest = names.length - most + 1
  return `${names.slice(0, most - 1).join(', ')} and ${rest} others`
}
