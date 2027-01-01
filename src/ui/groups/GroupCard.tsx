import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Button } from '../components/primitives'
import { Sheet } from '../components/Sheet'
import { joinNames } from './audience'
import { BotSheet } from './BotSheet'
import type { GroupInfo } from './contract'
import { GroupChip } from './GroupChip'
import { settled, useFeatures, useRead, type Features } from './permissionCalls'
import { PeopleOf } from './GroupWho'
import { OwnPicture } from './OwnPicture'
import { PersonFace } from './PersonFace'
import { GroupBotFace } from './Roster'
import { sameNames } from './sameNames'
import type { Directory } from './useGroups'

type Bot = GroupInfo['bots'][number]
const ROLES = { owner: 'Owner', admin: 'Admin', member: 'Member' }
const MOST_NAMES = 4
const CHECKING = 'Checking…'
const NOBODY: Pick<GroupInfo, 'groupId' | 'myMemberId' | 'members' | 'bots'> = { groupId: '', myMemberId: '', members: [], bots: [] }

/**
 * The card of a person or a bot of the Group, from below: who it is, as the desktop's card says it, and nothing that the
 * Group's own lists and settings don't show this person too. `message`: what writes to a person privately, where it can.
 */
export function useGroupCard({ directory, features: known, group, message }: {
  directory: Directory
  /** What works in the Group. A screen that has not asked leaves it out: then it is asked for with the first card. */
  features?: Features
  group?: GroupInfo
  message(memberId: string, features: Features): (() => void) | undefined
}): { cardOf(id: string): (() => void) | undefined; card: ReactNode } {
  const { groupId, myMemberId, members, bots } = group ?? NOBODY
  const [id, setId] = useState<string>()
  const [settings, setSettings] = useState<string>()
  const asked = useFeatures(directory, !known && (id ?? settings) ? groupId : '', true), features = known ?? asked
  const cardOf = useCallback((id: string) => (members.some(m => m.memberId === id) || bots.some(b => b.botId === id) ? () => setId(id) : undefined), [members, bots])
  const person = members.find(m => m.memberId === id), bot = bots.find(b => b.botId === id)
  const { use, roles } = useWhoCanUse({ directory, features, groupId, myMemberId, members, bot, office: !!group && group.role !== 'member', listed: !!settings })
  // Somebody who leaves takes their card along.
  const gone = id !== undefined && !person && !bot
  useEffect(() => { if (gone) setId(undefined) }, [gone])
  // On from a person to a bot of theirs: what was pressed is not there any more.
  const body = useRef<HTMLDivElement>(null)
  useEffect(() => { if (document.activeElement === document.body) body.current?.focus() }, [id])

  const leave = (label: string, to: () => void) => <Button onClick={() => { setId(undefined); to() }}>{label}</Button>
  const about = (...said: (string | false | undefined)[]) => said.filter(Boolean).join(' · ')
  const mark = (all: readonly { id: string; name: string }[]) => { const start = sameNames(all).get(id!); return start && `ID ${start}` }
  let now: { face: ReactNode; name: string; about: string; body: ReactNode } | undefined
  if (person) {
    const theirs = bots.filter(b => b.ownerMemberId === id), write = message(person.memberId, features)
    now = {
      face: <PersonFace id={person.memberId} name={person.name} />, name: person.name,
      about: about(ROLES[person.role], mark(members.map(m => ({ id: m.memberId, name: m.name })))),
      body: <>
        {theirs.length > 0 && <div className="mg-profile__bots" role="group" aria-label="Bots">{theirs.map(b => <GroupChip key={b.botId} id={b.botId} people={{ members, bots }} size={24} />)}</div>}
        {write && leave('Message', write)}
        {id === myMemberId && features.had('groups.picture.set') && <OwnPicture group={group!} changed={() => directory.reread?.()} />}
      </>,
    }
  } else if (bot) {
    const mine = bot.ownerMemberId === myMemberId, owner = members.find(m => m.memberId === bot.ownerMemberId)?.name
    now = {
      face: <GroupBotFace bot={bot} size={52} />, name: bot.name,
      about: about(mine ? 'Your bot' : owner && `${owner}’s bot`, bot.inactive && 'Inactive', mark(bots.map(b => ({ id: b.botId, name: b.name })))),
      body: <>
        {use && <p role="status" className={use === CHECKING ? 'is-checking' : undefined}>{use}</p>}
        {mine && !bot.inactive && features.has('groups.rights.read') && leave('Agent settings', () => setSettings(bot.botId))}
      </>,
    }
  }
  // What it shows stays while it slides away.
  const last = useRef(now)
  if (now) last.current = now
  const shown = last.current
  return {
    cardOf,
    card: <PeopleOf group={group}>
      <Sheet open={!!now} onClose={() => setId(undefined)} swipeToClose
        title={shown && <span className="mg-profile">{shown.face}<span><span className="mg-profile__name" dir="auto">{shown.name}</span> <small>{shown.about}</small></span></span>}>
        <div ref={body} className="mg-profile__body" tabIndex={-1}>{shown?.body}</div>
      </Sheet>
      {settings && group && <BotSheet directory={directory} features={features} group={group} roles={roles} botId={settings} onClose={() => setSettings(undefined)} />}
    </PeopleOf>,
  }
}

/** Who can use a bot: by name for those who may set it, and for everyone else whether they can. */
function useWhoCanUse({ directory, features, groupId, myMemberId, members, bot, office, listed }: Pick<GroupInfo, 'groupId' | 'myMemberId' | 'members'> & {
  directory: Directory; features: Features; bot?: Bot
  /** This person sets what the Group's own bots do. */
  office: boolean
  /** The roles are needed for something else too. */
  listed: boolean
}) {
  const ready = settled(directory, groupId), { request } = directory.session
  const botId = bot && !bot.inactive && features.has('groups.rights.read') ? bot.botId : undefined
  const { value, failed } = useRead(directory, botId && JSON.stringify([groupId, botId]), () => request('groups.rights.read', { groupId, botId: botId! }), { keep: true, ready })
  const roles = useRead(directory, (listed || value?.canEdit) && features.has('groups.roles.list') ? groupId : undefined, () => request('groups.roles.list', { groupId }), { keep: true, ready })
  function said(): string | undefined {
    if (!value) return botId && !failed ? CHECKING : undefined
    // An answer from when this person could set it names whom it is not for them to know.
    if (value.canEdit && !(value.personal ? bot?.ownerMemberId === myMemberId : office)) return CHECKING
    const abilities = value.set === false ? [] : value.abilities.filter(one => !one.paused)
    if (!value.canEdit) return abilities.length ? 'You can use it' : 'You can’t use it yet'
    const to = abilities.flatMap(one => one.to)
    if (to.some(holder => holder.kind === 'everyone')) return 'Everyone can use it'
    if (!roles.value && to.some(holder => holder.kind === 'role')) return roles.failed ? undefined : CHECKING
    // A role that was deleted and a person who left have no name here, and nothing that was given to them.
    const named = new Set(to.flatMap(holder =>
      (holder.kind === 'role' ? roles.value!.roles.find(role => role.roleId === holder.roleId)?.name
        : holder.kind === 'person' && holder.memberId !== myMemberId ? members.find(m => m.memberId === holder.memberId)?.name : undefined) ?? []))
    // The owner of a personal bot always can.
    const me = value.personal || to.some(holder => holder.kind === 'person' && holder.memberId === myMemberId)
    if (!named.size) return me ? 'Only you can use it' : 'Nobody can use it yet'
    const names = [...(me ? ['You'] : []), ...named]
    return `${joinNames(names.length > MOST_NAMES ? [...names.slice(0, MOST_NAMES - 1), `${names.length - MOST_NAMES + 1} more`] : names)} can use it`
  }
  return { use: said(), roles }
}
