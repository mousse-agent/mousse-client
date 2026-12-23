import type { ChannelInfo, GroupInfo } from './contract'

const wordChar = /[\p{L}\p{N}_]/u
/** The most bots one message may name. */
const maxMentions = 32

/**
 * The bots of this channel that a message names as `@Name`: any case, whole words, the longest name first. A bot only
 * hears of a message that carries its ID, never of its text. The same rule as the desktop's `resolveBotMentions`.
 */
export function mentionedBots(text: string, group: Pick<GroupInfo, 'bots'>, channel: Pick<ChannelInfo, 'botIds'>): string[] {
  const lower = text.toLowerCase()
  const bots = group.bots
    .filter(bot => !bot.inactive && bot.name && channel.botIds.includes(bot.botId))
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
