import { useEffect, useRef, useState } from 'react'
import { ChevronRight, Hand } from '../components/icons'
import { Notice } from '../components/primitives'
import type { ApprovalCard, GroupInfo, GroupPermissionCalls, GroupPermissionMethod } from './contract'
import { settled, useRead } from './permissionCalls'
import { Switch } from './Roster'
import type { Directory } from './useGroups'
import { canNotify, setMayBeAsked, setNotice, setWaitingCount, tellWaiting, wantsNotice } from './waitingNotices'

type Agreement = GroupPermissionCalls['groups.approvals.list'][1]['agreements'][number]
/** `offered`: some Group of this person can ask them. */
export type Waiting = { offered: boolean; cards: ApprovalCard[]; agreements: Agreement[]; groups: Map<string, Pick<GroupInfo, 'members' | 'bots'>> }
export type WaitingPlace = { groupId: string; channelId?: string; conversationId?: string; botId?: string }

/** Those with something to do: a yes or no, or a proposal that could not be made and wants closing. */
const open = (card: ApprovalCard) => (card.state === 'open' || card.state === 'nothing') && card.expires > Date.now()

/**
 * All that waits for this person as a bot's owner, wherever it is. It belongs to them, not to a Group, so it is asked for
 * once any of their Groups offers it.
 */
export function useWaiting(directory: Directory, looking: boolean) {
  const { groups, session, status, approvalsHeard, accessHeard } = directory
  const offered = useRef(false)
  // Groups that said they can't ask this person, by the revision they said it at: not asked again until they
  // change, or what this person may do does.
  const never = useRef(new Map<string, string>())
  async function all(): Promise<Waiting> {
    const { cards, agreements } = await session.request('groups.approvals.list', {})
    // Names for somebody a role or an office would let in. Without them the row still says what it is.
    const known: Waiting['groups'] = new Map()
    if (document.visibilityState === 'visible') for (const id of new Set(agreements.map(one => one.groupId))) await session.request('groups.info', { groupId: id }).then(info => { known.set(id, info) }, () => {})
    return { offered: true, cards: cards.filter(open), agreements, groups: known }
  }
  const read = useRead<Waiting>(directory, session.asksOwner ? 'waiting' : undefined, async () => {
    const none: Waiting = { offered: false, cards: [], agreements: [], groups: new Map() }
    for (const { groupId, unreachable, discovered, revision } of groups) {
      const now = `${accessHeard?.get(groupId)}:${revision}`
      // The client offers them only while the Group's live watch is up: there is nothing to ask without it.
      if (unreachable || discovered || session.listsPrivate?.(groupId) === false || !settled(directory, groupId) || never.current.get(groupId) === now) continue
      const methods = await session.request('groups.features', { groupId }).then(answer => answer.methods, (): GroupPermissionMethod[] | undefined => undefined)
      if (!methods?.includes('groups.approvals.list')) {
        if (methods) never.current.set(groupId, now)
        continue
      }
      return all()
    }
    return none
  }, { keep: true, ready: status === 'ready' })
  const { value, mark, accept } = read
  offered.current = !!value?.offered
  // Told that something waits, maybe while the person is elsewhere: only that is asked, and nothing else is read.
  const ask = useRef(all)
  ask.current = all
  useEffect(() => {
    if (!approvalsHeard || !offered.current) return
    const began = mark()
    void ask.current().then(answer => accept(began, answer, true), () => {})
  }, [approvalsHeard, mark, accept])
  useEffect(() => {
    if (!value) return
    setMayBeAsked(session.profileId, value.offered)
    const ids = [...value.cards.map(card => card.digest), ...value.agreements.map(one => one.agreementId)]
    setWaitingCount(ids.length)
    if (value.offered) tellWaiting(session.profileId, ids, looking)
  }, [value, session.profileId, looking])
  useEffect(() => () => setWaitingCount(0), [session.profileId])
  return read
}

/** Keeps what waits known while another tab is open. Draws nothing. */
export function WaitingWatch({ directory }: { directory: Directory }) {
  useWaiting(directory, false)
  return null
}

/** On top of the Groups: each thing that waits, and where. What it is about shows only once it is opened. */
export function WaitingList({ directory, waiting, failed, show }: { directory: Directory; waiting: Waiting; failed: boolean; show(place: WaitingPlace): void }) {
  const [notify, setNotify] = useState(wantsNotice)
  const [refused, setRefused] = useState(false)
  const { cards, agreements, groups } = waiting
  if (!waiting.offered || (!cards.length && !agreements.length)) return null
  const group = (groupId: string) => directory.groups.find(one => one.groupId === groupId)
  const row = (key: string, words: string, place: WaitingPlace, where: string) => (
    <button key={key} type="button" className="mg-row" disabled={!group(place.groupId) || !!group(place.groupId)?.unreachable} onClick={() => show(place)}>
      <Hand size={18} aria-hidden /><span className="mg-name">{words}<small className="mg-plain">{where}</small></span><ChevronRight size={18} aria-hidden />
    </button>
  )
  return (
    <section className="mg-waiting" aria-label="Waiting for you">
      <h3>{`Waiting for you · ${cards.length + agreements.length}`}</h3>
      {failed && <Notice tone="info">This may be out of date.</Notice>}
      <div className="mg-card">
        {cards.map(card => {
          const place = group(card.groupId), channel = place?.channels.find(one => one.channelId === card.channelId)
          return row(card.approvalId, `${card.botName ?? 'Your bot'} needs your OK`, { groupId: card.groupId, channelId: card.channelId, ...(card.conversationId ? { conversationId: card.conversationId } : {}) },
            [card.conversationId ? 'Private' : channel && `#${channel.name}`, place?.name].filter(Boolean).join(' · '))
        })}
        {agreements.map(one => {
          const known = groups.get(one.groupId)
          const who = known?.members.find(m => m.memberId === one.memberId)?.name ?? 'Somebody new'
          const bot = known?.bots.find(b => b.botId === one.botId)?.name ?? 'your bot'
          return row(one.agreementId, one.kind === 'joined_role' ? `${who} would like to use ${bot}` : `${who} owns the Group now and would read ${bot}’s answers`, { groupId: one.groupId, botId: one.botId }, group(one.groupId)?.name ?? '')
        })}
        {canNotify() && (
          <Switch label="Notify me on this phone" checked={notify} toggle={() => { void setNotice(!notify).then(on => { setNotify(on); setRefused(!notify && !on) }) }}>
            <span className="mg-name">Notify me on this phone<small className="mg-plain">Only while Mousse is running. It never says what it is about.</small></span>
          </Switch>
        )}
      </div>
      {refused && <p role="status">Notifications for Mousse are off in this phone’s settings.</p>}
    </section>
  )
}
