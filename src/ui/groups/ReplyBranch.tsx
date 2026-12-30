import type { CSSProperties } from 'react'
import { LazyBotFace } from '../bots/face/LazyBotFace'
import { Lock } from '../components/icons'
import { chatColor } from '../sidebar/model'
import type { GroupInfo, PrivateConversation } from './contract'
import { parseWireBotLook } from './groupLooks'

type Replier = NonNullable<PrivateConversation['repliers']>[number]
/** This many faces at most: with more people, one less and how many are left. */
const FACES = 4

function Face({ replier, group }: { replier: Replier; group: Pick<GroupInfo, 'members' | 'bots'> }) {
  // A bot is itself, never its owner. Somebody who left has the usual initial.
  const bot = replier.botId ? group.bots.find(one => one.botId === replier.botId) : undefined
  const look = parseWireBotLook(bot?.look)
  if (look) return <LazyBotFace look={look} state="idle" size={20} view="head" still className="mg-branch__face" />
  const name = replier.botId ? bot?.name ?? 'Former bot' : group.members.find(one => one.memberId === replier.memberId)?.name ?? 'Former member'
  return <span className="mg-branch__face is-initial" style={{ '--chat-hue': `var(--hue-${chatColor(name) + 1})` } as CSSProperties}>{[...name][0]?.toUpperCase()}</span>
}

export const repliesWords = (count: number) => `${count.toLocaleString()} ${count === 1 ? 'reply' : 'replies'}`

/**
 * Under a message, the way to a private conversation about it: a branch, who really replied, how many replies there are,
 * and Open. Only for its readers. The number and the faces are the Group's own, for this person: neither is worked out
 * from what is loaded or from who could read it.
 */
export function ReplyBranch({ conversation: { count, unread, repliers = [] }, group, open }: { conversation: PrivateConversation; group: GroupInfo; open(): void }) {
  const shown = repliers.length > FACES ? repliers.slice(0, FACES - 1) : repliers
  const more = repliers.length - shown.length
  return (
    <button type="button" className="mg-branch" onClick={open}
      aria-label={`${count.toLocaleString()} private ${count === 1 ? 'reply' : 'replies'}${unread ? `, ${unread} unread` : ''}. Open`}>
      <svg className="mg-branch__line" width="16" height="24" viewBox="0 0 16 24" fill="none" aria-hidden="true"><path d="M2 0v14a8 8 0 0 0 8 8h5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
      {repliers.length > 0 && (
        <span className="mg-branch__faces" aria-hidden="true">
          {shown.map(one => <Face key={one.botId ? `bot:${one.botId}` : `member:${one.memberId}`} replier={one} group={group} />)}
          {more > 0 && <span className="mg-branch__face is-more">+{more}</span>}
        </span>
      )}
      <span className="mg-branch__count">{repliesWords(count)}</span>
      <Lock size={14} aria-hidden />
      <span className="mg-branch__open">Open</span>
      {unread > 0 && <span className="mg-branch__unread" aria-hidden="true" />}
    </button>
  )
}
