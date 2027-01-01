import { useEffect, useMemo, useState, type ReactNode } from 'react'
import type { ComposerNames } from '../components/Composer'
import type { Nameable } from '../lib/composerText'
import { AddYourBot } from './BotSheet'
import type { ChannelInfo, GroupInfo } from './contract'
import { channelBots } from './groupMentions'
import { useGroupComputers } from './ownerAdds'
import { settled, UNKNOWN, useRead, type Features } from './permissionCalls'
import { GroupBotFace } from './Roster'
import type { Directory } from './useGroups'

/**
 * What was asked for from the box: that bot, for these words. Once the computer says that it was added it is that one, by
 * its `id`. Closed before that, the computer may still be asked to confirm it: then it is known by its name, as one that
 * was not among `mine` then.
 */
type Asked = { nodeId: string; mousseBotId: string; name: string; start: number; words: string; mine: readonly string[]; open: boolean; id?: string }

/**
 * This person's own bots that are not in the Group yet, for the `@` list of a channel's box, as on the desktop: of each of
 * their computers that can add one. A pick opens the sheet that adds it; once the bot is in the channel, it is named where
 * that was asked for. `wanted`: somebody is at the box, so the computers are asked before an `@` is typed. `on`: what is
 * written in it is for the channel.
 */
export function useBotsToAdd({ from, group, channel, wanted, on }: {
  from?: { directory: Directory; features: Features }
  group: GroupInfo; channel: ChannelInfo; wanted: boolean; on: boolean
}): Required<Pick<ComposerNames, 'toAdd'>> & Pick<ComposerNames, 'arrived'> & { sheet: ReactNode } {
  const { groupId, myMemberId } = group, { channelId } = channel, { directory, features = UNKNOWN } = from ?? {}
  const givesRoles = features.has('groups.roles.list')
  const own = group.bots.filter(bot => bot.ownerMemberId === myMemberId && !bot.inactive).map(bot => bot.botId).join()
  const mine = useMemo(() => own.split(','), [own])
  const { computers, bots } = useGroupComputers({ groupId, memberId: myMemberId }, on && wanted && givesRoles, own)
  const [asked, setAsked] = useState<Asked>()
  const open = !!asked?.open
  const roles = useRead(directory, open && givesRoles ? groupId : undefined, () => directory!.session.request('groups.roles.list', { groupId }), { keep: true, ready: !!directory && settled(directory, groupId) })

  const several = new Set(bots.map(({ computer }) => computer.nodeId)).size > 1
  const toAdd = useMemo(() => (on ? bots.map(({ computer, bot }): Nameable => ({
    id: `${computer.nodeId}:${bot.mousseBotId}`, name: bot.name,
    detail: `Your bot${several ? ` on ${computer.name}` : ''} · not in this Group yet`,
    ...(bot.look ? { face: <GroupBotFace bot={{ botId: bot.mousseBotId, look: bot.look }} size={24} /> } : {}),
    adds: at => setAsked({ ...at, nodeId: computer.nodeId, mousseBotId: bot.mousseBotId, name: bot.name, mine, open: true }),
  })).sort((a, b) => a.name.localeCompare(b.name)) : []), [on, bots, several, mine])

  const there = asked && !open ? channelBots(group, channel).find(({ botId, name }) => (asked.id ? botId === asked.id : name === asked.name && mine.includes(botId) && !asked.mine.includes(botId))) : undefined
  const id = there?.botId, name = there?.name
  // Words that are for somebody alone by then, or a change to a message, name nobody who comes late.
  useEffect(() => { if (id !== undefined && !on) setAsked(undefined) }, [id, on])
  const arrived = useMemo((): ComposerNames['arrived'] => (
    asked && on && id !== undefined && name !== undefined ? { id, name, start: asked.start, words: asked.words, named: () => setAsked(undefined) } : undefined
  ), [asked, on, id, name])

  return {
    toAdd, arrived,
    sheet: asked && open && directory && (
      <AddYourBot directory={directory} computers={computers} offered={givesRoles} group={group} roles={roles} channels={group.channels}
        first={{ nodeId: asked.nodeId, mousseBotId: asked.mousseBotId, channelId }}
        onClose={waits => setAsked(waits && { ...asked, name: waits.name, open: false })}
        done={id => { setAsked(id ? { ...asked, id, open: false } : undefined); if (directory.reread) directory.reread(); else directory.refresh() }} />
    ),
  }
}
