import { LazyBotFace } from '../bots/face/LazyBotFace'
import type { TaggableBot } from '../lib/composerText'
import type { ChannelInfo, GroupInfo } from './contract'
import { parseWireBotLook } from './groupLooks'

/** The most bots one message may name, as on the desktop. */
export const MAX_MENTIONS = 32

/** The bots of a channel that can be named: neither marked inactive nor reported not active. */
export function channelBots(group: Pick<GroupInfo, 'bots'>, channel: Pick<ChannelInfo, 'botIds'>) {
  return group.bots.filter(bot => !bot.inactive && bot.active !== false && channel.botIds.includes(bot.botId))
}

/** What the `@` list offers: each bot with its face and whose it is, and its ID where even both are the same. */
export function mentionChoices(group: Pick<GroupInfo, 'bots' | 'members'>, channel: Pick<ChannelInfo, 'botIds'>): TaggableBot[] {
  const owners = new Map(group.members.map(member => [member.memberId, member.name]))
  const bots = channelBots(group, channel)
  const label = ({ name, ownerMemberId }: GroupInfo['bots'][number]) => `${name}\n${owners.get(ownerMemberId)}`.toLowerCase()
  return bots.map(bot => {
    const look = parseWireBotLook(bot.look)
    const same = bots.filter(other => label(other) === label(bot)).length > 1
    const detail = [owners.get(bot.ownerMemberId), same && bot.botId].filter(Boolean).join(' · ')
    return {
      id: bot.botId, name: bot.name, ...(detail ? { detail } : {}),
      ...(look ? { face: <LazyBotFace look={look} state="idle" size={18} view="head" still /> } : {}),
    }
  })
}
