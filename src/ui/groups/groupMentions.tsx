import { useMemo, useRef } from 'react'
import type { ComposerNames } from '../components/Composer'
import { Users } from '../components/icons'
import { namedBots, type BotToken, type Nameable } from '../lib/composerText'
import type { ChannelInfo, GroupInfo, MessageNames } from './contract'
import { namedLook } from './GroupChip'
import { sameNames } from './sameNames'

/** The most bots one message may name, as on the desktop. */
export const MAX_MENTIONS = 32

/** The bots of a channel that can be named: neither marked inactive nor reported not active. */
export function channelBots(group: Pick<GroupInfo, 'bots'>, channel: Pick<ChannelInfo, 'botIds'>) {
  return group.bots.filter(bot => !bot.inactive && bot.active !== false && channel.botIds.includes(bot.botId))
}

/** These by kind, as a message carries whom it names. One who is no member is a bot, also when it has left. */
export function namesOf(ids: readonly string[], { members }: Pick<GroupInfo, 'members'>): MessageNames & { mentions: string[] } {
  const everyone = (['channel', 'here'] as const).find(id => ids.includes(id)), people = ids.filter(id => members.some(member => member.memberId === id))
  return {
    mentions: ids.filter(id => id !== 'channel' && id !== 'here' && !people.includes(id)),
    ...(people.length ? { people } : {}), ...(everyone ? { everyone } : {}),
  }
}

/** Whom a draft names. */
export const draftNames = (text: string, picks: readonly BotToken[] = [], group: Pick<GroupInfo, 'members'>) => namesOf(namedBots(text, picks), group)

/**
 * Whom a message box can name, never oneself: `bots` in a private one, whose readers are named over it, `people` too, and
 * `everyone` at once where all of the channel see what is written. Who wrote there last comes first, then the alphabet, and
 * `@channel` at the end. `said`: the messages over the box, the nearest last. `own`: this person's bots that are not in the
 * Group yet (`useBotsToAdd`), and whether naming somebody makes them a reader.
 */
export function useBoxNames(group: GroupInfo, channel: Pick<ChannelInfo, 'botIds'> & Partial<ChannelInfo>, who: 'bots' | 'people' | 'everyone', said: readonly { memberId: string; botId?: string }[], own: Pick<ComposerNames, 'toAdd' | 'arrived' | 'readersFollow'> = {}): ComposerNames {
  const latest = useRef({ group, channel, said })
  latest.current = { group, channel, said }
  const names = useMemo(() => ({
    all() {
      const { group, channel, said } = latest.current, { myMemberId, members } = group, { memberIds = [] } = channel
      const whose = (id: string) => (id === myMemberId ? 'Your bot' : `${members.find(({ memberId }) => memberId === id)?.name ?? 'Former member'}’s bot`)
      const row = (id: string, detail?: string): Nameable => { const { name, face } = namedLook(id, group)!; return { id, name, detail, face: face(24) } }
      const names = [
        ...channelBots(group, channel).map(bot => row(bot.botId, whose(bot.ownerMemberId))),
        ...(who === 'bots' ? [] : members.filter(({ memberId }) => memberId !== myMemberId && memberIds.includes(memberId)).map(({ memberId }) => row(memberId))),
      ]
      const marks = sameNames(names), last = new Map(said.map(({ memberId, botId }, index) => [botId ?? memberId, index]))
      return [
        ...names.map(one => ({ ...one, detail: [one.detail, marks.get(one.id)].filter(Boolean).join(' · ') }))
          .sort((a, b) => (last.get(b.id) ?? -1) - (last.get(a.id) ?? -1) || a.name.localeCompare(b.name)),
        ...(who === 'everyone' ? [{ id: 'channel', name: 'channel', face: <Users size={20} aria-hidden />, detail: `${channel.isGeneral ? 'Everyone in the Group' : `Everyone in #${channel.name}`}, ${memberIds.length === 1 ? '1 person' : `${memberIds.length} people`}` }] : []),
      ]
    },
    look(id: string) {
      const { group } = latest.current, bot = group.bots.some(({ botId }) => botId === id)
      if (who === 'bots' && !bot) return undefined
      if (id === 'channel' || id === 'here') return {}
      const look = namedLook(id, group)
      return look && { style: look.style, face: look.face(16) }
    },
  }), [who])
  const { toAdd, arrived, readersFollow } = own
  return useMemo(() => ({ ...names, ...(toAdd ? { toAdd } : {}), ...(arrived ? { arrived } : {}), ...(readersFollow ? { readersFollow } : {}) }), [names, toAdd, arrived, readersFollow])
}
