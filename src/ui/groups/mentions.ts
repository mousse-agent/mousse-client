import type { ChannelInfo, GroupInfo } from './contract'

const wordChar = /[\p{L}\p{N}_]/u
/** A bot that still takes part: neither marked inactive nor reported not active (as the roster and channel editor read it). */
export const isActiveBot = (bot: Pick<GroupInfo['bots'][number], 'inactive' | 'active'>) => !bot.inactive && bot.active !== false
/** The most bots one message may name. */
const maxMentions = 32

/**
 * The bots of this channel that a message names as `@Name`: any case, whole words, the longest name first. A bot only
 * hears of a message that carries its ID, never of its text. The same rule as the desktop's `resolveBotMentions`.
 */
export function mentionedBots(text: string, group: Pick<GroupInfo, 'bots'>, channel: Pick<ChannelInfo, 'botIds'>): string[] {
  const lower = text.toLowerCase()
  const bots = group.bots
    .filter(bot => isActiveBot(bot) && bot.name && channel.botIds.includes(bot.botId))
    .sort((a, b) => b.name.length - a.name.length)
  const claimed: [number, number][] = []
  const found = new Set<string>()
  for (const bot of bots) {
    if (found.size >= maxMentions) break
    const tag = '@' + bot.name.toLowerCase()
    for (let at = lower.indexOf(tag); at !== -1; at = lower.indexOf(tag, at + 1)) {
      const end = at + tag.length
      if ((at > 0 && wordChar.test(lower[at - 1]!)) || (end < lower.length && wordChar.test(lower[end]!))) continue
      if (claimed.some(([from, to]) => at < to && end > from)) continue
      claimed.push([at, end])
      found.add(bot.botId)
    }
  }
  return [...found].sort()
}

/** The names of the Group's bots a message names as `@Name` that are not in this channel, so do not hear of it. */
export function outsideBots(text: string, group: Pick<GroupInfo, 'bots'>, channel: Pick<ChannelInfo, 'botIds'>): string[] {
  if (!text.includes('@')) return []
  const outside = group.bots.filter(bot => isActiveBot(bot) && !channel.botIds.includes(bot.botId)).map(bot => bot.botId)
  const named = new Set(mentionedBots(text, group, { botIds: outside }))
  return group.bots.filter(bot => named.has(bot.botId)).map(bot => bot.name)
}

/** `@A`, `@A and @B`, `@A, @B, and @C`, as the desktop lists names. */
export function mentionList(names: readonly string[]): string {
  const tagged = names.map(name => '@' + name)
  if (tagged.length <= 2) return tagged.join(' and ')
  return `${tagged.slice(0, -1).join(', ')}, and ${tagged.at(-1)}`
}
