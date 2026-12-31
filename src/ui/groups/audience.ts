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

/** Whether somebody reads it because of an office, not because they were chosen. */
export const readsAlong = ({ why }: GroupReader) => ['bot_owner', 'runs_computer', 'group_owner'].includes(why)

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
 * counted, bots too, never cut off. Somebody who reads it for another reason than being in it is named first, then the bots.
 */
export function readersWords(audience: GroupAudience, most = Infinity): string {
  const said = (r: GroupReader) => (r.why === 'you' ? 'you' : reasonWords(r, audience.bots) && r.why !== 'started' ? `${r.name} (${reasonWords(r, audience.bots)})` : r.name)
  const rank = (r: GroupReader) => (r.why === 'you' ? 0 : readsAlong(r) ? 1 : 2)
  const at = (...ranks: number[]) => audience.readers.filter(r => ranks.includes(rank(r))).map(said)
  const bots = audience.bots.map(bot => bot.name)
  const names = most === Infinity ? [...at(0), ...bots, ...at(1, 2)] : [...at(0), ...at(1), ...bots, ...at(2)]
  if (names.length <= most) return joinNames(names)
  const rest = names.length - most + 1
  return `${names.slice(0, most - 1).join(', ')} and ${rest} others`
}

/** Who reads it beside `me`: bots, who was chosen, and last, with why, who reads along. */
export function others({ readers, bots }: GroupAudience, me: string): { memberId: string; botId?: string; name: string; why?: string }[] {
  const people = readers.filter(reader => reader.memberId !== me)
  return [
    ...bots.map(({ botId, name }) => ({ memberId: '', botId, name })),
    ...people.filter(reader => !readsAlong(reader)).map(({ memberId, name }) => ({ memberId, name })),
    ...people.filter(readsAlong).map(reader => ({ memberId: reader.memberId, name: reader.name, why: reasonWords(reader, bots) })),
  ]
}

/** Them by name. With more than `most`, some of those who were chosen are counted, never who reads along. */
export function othersWords(all: ReturnType<typeof others>, most: number): string {
  const along = all.filter(one => one.why), chosen = all.filter(one => !one.why)
  const kept = all.length > most ? chosen.slice(0, Math.max(0, most - 1 - along.length)) : chosen
  const more = chosen.length - kept.length
  return joinNames([...kept.map(one => one.name), ...along.map(one => `${one.name} (${one.why})`), ...(more ? [`${more} more`] : [])])
}

/** The readers of a channel open to the whole Group: its people as one, and its bots by name, or counted. */
export function everyoneWords(place: string, { bots }: Pick<GroupAudience, 'bots'>, most: number): string {
  return joinNames([`everyone in ${place}`, ...(bots.length < most ? bots.map(bot => bot.name) : [`${bots.length} bots`])])
}
