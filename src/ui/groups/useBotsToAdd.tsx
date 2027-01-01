import { useEffect, useMemo, useState, type ReactNode } from 'react'
import type { ComposerNames } from '../components/Composer'
import type { BotToken, Nameable } from '../lib/composerText'
import { AddYourBot } from './BotSheet'
import type { ChannelInfo, GroupInfo } from './contract'
import { channelBots } from './groupMentions'
import { useGroupComputers } from './ownerAdds'
import { settled, UNKNOWN, useRead, type Features } from './permissionCalls'
import { GroupBotFace } from './Roster'
import type { Directory } from './useGroups'

/** Where somebody begins to be named: an `@` that starts a word, as `nameQuery` finds it. */
const NAMING = /(?<![^\s([{'"])@/gu
const ENDS = /^[\p{L}\p{N}\p{M}_-]/u

/** What was asked for from the box: that bot, for the words from `start` on. `mine`: this person's bots that were here then. */
type Asked = { nodeId: string; mousseBotId: string; name: string; start: number; words: string; mine: readonly string[]; open: boolean; done?: true }

/**
 * This person's own bots that are not in the Group yet, for the `@` list of a channel's box, as on the desktop: of each of
 * their computers that can add one. They are asked for once somebody is being named. A pick opens the sheet that adds it;
 * once the bot is in the channel, it is named where that was asked for. `named`: whom the box names already.
 */
export function useBotsToAdd({ from, group, channel, text, named, on }: {
  from?: { directory: Directory; features: Features }
  group: GroupInfo; channel: ChannelInfo; text: string; named: readonly BotToken[]
  /** What is written here is for the channel. */
  on: boolean
}): Required<Pick<ComposerNames, 'toAdd'>> & Pick<ComposerNames, 'arrived'> & { sheet: ReactNode } {
  const { groupId, myMemberId } = group, { channelId } = channel, { directory, features = UNKNOWN } = from ?? {}
  const naming = on && [...text.matchAll(NAMING)].some(({ index }) => !named.some(one => one.start === index))
  const givesRoles = features.has('groups.roles.list')
  const mine = group.bots.filter(bot => bot.ownerMemberId === myMemberId && !bot.inactive).map(bot => bot.botId)
  const { computers, bots } = useGroupComputers({ groupId, memberId: myMemberId }, naming && givesRoles, mine.join())
  const [asked, setAsked] = useState<Asked>()
  const open = !!asked?.open
  const roles = useRead(directory, open && givesRoles ? groupId : undefined, () => directory!.session.request('groups.roles.list', { groupId }), { keep: true, ready: !!directory && settled(directory, groupId) })

  const several = new Set(bots.map(({ computer }) => computer.nodeId)).size > 1
  const toAdd = useMemo(() => (on ? bots.map(({ computer, bot }): Nameable => ({
    id: `${computer.nodeId}:${bot.mousseBotId}`, name: bot.name,
    detail: `Your bot${several ? ` on ${computer.name}` : ''} · not in this Group yet`,
    ...(bot.look ? { face: <GroupBotFace bot={{ botId: bot.mousseBotId, look: bot.look }} size={24} /> } : {}),
    adds: ({ start, end }) => setAsked({ nodeId: computer.nodeId, mousseBotId: bot.mousseBotId, name: bot.name, start, words: text.slice(start, end), mine, open: true }),
  })).sort((a, b) => a.name.localeCompare(b.name)) : []), [on, bots, several, text, mine.join()])

  // Whoever was asked for, or the one that was chosen in the sheet in its place.
  const came = asked ? channelBots(group, channel).filter(bot => mine.includes(bot.botId) && !asked.mine.includes(bot.botId)) : []
  const there = came.find(bot => bot.name === asked?.name) ?? (asked?.done ? came[0] : undefined)
  const id = there?.botId, name = there?.name
  const arrived = useMemo((): ComposerNames['arrived'] => {
    if (!asked || !on || id === undefined || name === undefined) return undefined
    const { start, words } = asked
    // Its name may have been typed out meanwhile. Words that are gone name nobody.
    const end = [`@${name}`, words].filter(one => text.slice(start, start + one.length).toLowerCase() === one.toLowerCase())
      .map(one => start + one.length).find(end => !ENDS.test(text.slice(end)))
    return end === undefined ? undefined : { token: { id, name, start, end }, named: () => setAsked(undefined) }
  }, [asked, on, id, name, text])
  const lost = id !== undefined && !arrived
  useEffect(() => { if (lost) setAsked(undefined) }, [lost])

  return {
    toAdd, arrived,
    sheet: asked && open && directory && (
      <AddYourBot directory={directory} computers={computers} offered={givesRoles} group={group} roles={roles} channels={group.channels}
        first={{ nodeId: asked.nodeId, mousseBotId: asked.mousseBotId, channelId }}
        // Asked for and not confirmed yet, it may still come: it is named then.
        onClose={() => setAsked(now => now && { ...now, open: false })}
        done={() => { setAsked(now => now && { ...now, open: false, done: true }); if (directory.reread) directory.reread(); else directory.refresh() }} />
    ),
  }
}
