import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Lock, Unlock, X } from '../components/icons'
import { Button, IconButton, Notice } from '../components/primitives'
import { Sheet } from '../components/Sheet'
import { isAudience, joinNames, readersWords } from './audience'
import { useCannotCheck } from './Readers'
import { operationId, type ChannelInfo, type GroupAudience, type GroupInfo, type PrivateConversation } from './contract'
import type { PrivateDraft } from './groupPrivateDrafts'
import { channelBots } from './groupMentions'
import { dropDraft, giveDraft, takeDraft } from './privateDraftSync'
import { choicesOf, PeopleChoice, stillThere } from './PeopleChoice'
import { settled, useRead, type Features } from './permissionCalls'
import { forgetPrivate, lockOf, sendingOf, setLock, setSending, watchPrivate, type Lock as Locked, type PrivateSending } from './privateStore'
import { codeOf, isRefusal } from './problems'
import type { Directory } from './useGroups'

export { forgetPrivate }

/** What a channel's chat needs to write privately. Without it, or where the Group lacks a part of it, there is no lock. */
export type Privacy = { directory: Directory; features: Features; open(conversation: Pick<PrivateConversation, 'conversationId'>): void
  /** Approval cards whose question is not among these messages. */
  loose?(shown: ReadonlySet<string>): ReactNode[]
}

const NEEDED = ['groups.private.preview', 'groups.private.start', 'groups.private.list', 'groups.private.open', 'groups.private.send'] as const
export const canWritePrivately = (features?: Features) => !!features && NEEDED.every(method => features.has(method))

const CANT_CHECK = 'Can’t check who may read this right now. What you wrote is saved.'
const CHECKING = 'Checking who can read this…'
/**
 * Refused before anything went. Of any other code it is not known, also of `cannot_check`: that is said too of a message
 * that went and could not be confirmed after. Nor does a refusal say anything of an earlier try of the same message.
 */
const NOT_SENT = new Set(['no_watch', 'not_available', 'access_denied', 'not_found', 'unsupported', 'stale_revision', 'invalid_request', 'update_required', 'busy', 'readers_not_ready'])
/**
 * The client refuses to start a conversation while one of its readers has no device that can read it: they never opened
 * the Group on one. Nothing went. It does not say who, so only where there is hardly a choice are they named.
 */
export function readersNotReady({ readers }: PrivateSending['audience']) {
  const owner = readers.filter(reader => reader.why === 'group_owner').map(({ name }) => `${name}, the Group’s owner,`)
  const others = [...readers.filter(({ why }) => why !== 'you' && why !== 'group_owner').map(({ name }) => name), ...owner]
  return `${others.length === 1 || others.length === 2 ? others.join(' or ') : 'Somebody who would read this'} hasn’t opened this Group on a device yet, so nothing was sent.`
}

/** Whom a send that was stopped would reach that it did not when it was written. */
export function addedReaders(before: PrivateSending['audience'], now?: GroupAudience) {
  const people = new Set(before.readers.map(reader => reader.memberId)), bots = new Set(before.bots.map(bot => bot.botId))
  return now ? [...now.readers.filter(reader => !people.has(reader.memberId)), ...now.bots.filter(bot => !bots.has(bot.botId))].map(({ name }) => name) : []
}

/** Sends once. Another attempt of the same message goes under the same ID, so it never posts twice. */
export async function attempt<T>(slot: string, sending: PrivateSending, request: () => Promise<T>): Promise<T | undefined> {
  // What an earlier try was refused with says nothing of this one.
  const { why: _, ...before } = sending
  const mine: PrivateSending = { ...before, state: 'sending' }
  setSending(slot, mine)
  try {
    const answer = await request()
    // Forgotten meanwhile (a sign-out, or removed): its end changes nothing.
    if (sendingOf(slot) !== mine) return undefined
    setSending(slot)
    return answer
  } catch (reason) {
    if (sendingOf(slot) !== mine) return undefined
    const code = codeOf(reason)
    const state = code === 'readers_changed' ? 'changed' : !mine.tried && NOT_SENT.has(code) ? 'failed' : 'maybe'
    setSending(slot, { ...mine, state, tried: mine.tried || state === 'maybe', ...(state === 'failed' && code === 'readers_not_ready' ? { why: code } : {}) })
    return undefined
  }
}

/** A private message on its way or not sent, over its box: nothing written is ever dropped without the person's tap. */
export function SendingCard({ slot, now, again, keep, drop, disabled }: {
  slot: string
  /** Who would read it now. */
  now?: GroupAudience
  again(sending: PrivateSending): void
  /** Puts its words back in the box; missing while the box holds others. */
  keep?(sending: PrivateSending): void
  /** The person let go of it: it is a draft on no device any more. */
  drop(sending: PrivateSending): void
  disabled: boolean
}) {
  const sending = useSyncExternalStore(watchPrivate, () => sendingOf(slot))
  if (!sending) return null
  const added = sending.state === 'changed' ? addedReaders(sending.audience, now) : []
  const names = joinNames(added)
  const words = {
    sending: 'Sending privately…',
    maybe: 'This may not have been sent.',
    failed: sending.why === 'readers_not_ready' ? readersNotReady(sending.audience) : 'This was not sent.',
    changed: added.length ? `${names} ${added.length === 1 ? 'was' : 'were'} added. Nothing was sent. ${names} would read this too.` : 'Who can read this changed. Nothing was sent.',
  }[sending.state]
  return (
    <div className="mg-private-card" role={sending.state === 'sending' ? 'status' : 'alert'}>
      <p>{words}</p>
      <blockquote dir="auto">{sending.input.text}</blockquote>
      {sending.state !== 'sending' && (
        <div className="mg-actions">
          <Button variant="primary" disabled={disabled} onClick={() => again(sending)}>{sending.state === 'changed' ? 'Send' : 'Retry'}</Button>
          {!sending.tried && keep && <Button onClick={() => { setSending(slot); giveDraft(slot, sending.draftId); keep(sending) }}>Keep as draft</Button>}
          <Button variant="ghost" onClick={() => { setSending(slot); drop(sending) }}>Remove</Button>
        </div>
      )}
    </div>
  )
}

/** Picks the bots and people a private conversation is for. */
function WhoSheet({ privacy, group, channel, lock, change, onClose }: { privacy?: Privacy; group: GroupInfo; channel: ChannelInfo; lock: Locked; change(lock: Locked): void; onClose(): void }) {
  return (
    <Sheet open title="Ask privately" onClose={onClose} footer={<Button variant="primary" onClick={onClose}>Done</Button>}>
      <div className="mg-sheet mg-stack">
        <p>Choose who it is for. Everyone who can read it is named over the message box.</p>
        <PeopleChoice directory={privacy?.directory} features={privacy?.features} groupId={group.groupId} choices={choicesOf(group, channel, { to: lock })} to={lock} set={to => change({ ...lock, ...to })} />
      </div>
    </Sheet>
  )
}

/**
 * The lock of a channel's message box. Closed, the next message starts a private conversation, and the box names its
 * readers before anything goes. It is never sent to the channel instead: what can't go privately stays in the box.
 */
export function usePrivateBox(privacy: Privacy | undefined, { group, channel, slot, text, mentions, writable, quote, putBack }: {
  group: GroupInfo; channel: ChannelInfo; slot: string; text: string; mentions: string[]; writable: boolean
  quote(messageId: string): string | undefined
  putBack(text: string): void
}) {
  const offered = canWritePrivately(privacy?.features)
  const locked = useSyncExternalStore(watchPrivate, () => lockOf(slot))
  const lock = locked && { ...locked, ...stillThere(locked, choicesOf(group, channel, { to: locked })) }
  const sending = useSyncExternalStore(watchPrivate, () => sendingOf(slot))
  const [choosing, setChoosing] = useState(false)
  const [unlocking, setUnlocking] = useState(false)
  const live = useRef(true)
  useEffect(() => { live.current = true; return () => { live.current = false } }, [])
  const { groupId } = group, { channelId } = channel
  const botIds = lock ? [...new Set([...lock.botIds, ...mentions])].sort() : []
  const memberIds = lock ? [...lock.memberIds].sort() : []
  // A send that was stopped is asked for again with those it was for.
  const about = sending?.state === 'changed' ? sending.input : lock && { botIds, memberIds, under: lock.under }
  const place = about && { groupId, channelId, botIds: about.botIds, memberIds: about.memberIds, ...(about.under ? { under: about.under } : {}) }
  const chosen = !!about && about.botIds.length + about.memberIds.length > 0
  const directory = privacy?.directory
  const read = useRead(directory, offered && chosen && directory && settled(directory, groupId) ? JSON.stringify(place) + (sending?.state === 'changed') : undefined, async () => {
    const answer: unknown = await directory!.session.request('groups.private.preview', place!)
    if (!isAudience(answer) || answer.unconfirmed) throw { code: 'cannot_check' }
    return answer
  })
  const audience = read.value
  // Also once the Group said that it does not offer them now: then nobody will ask it.
  const failed = useCannotCheck(directory, read), cannot = failed || (!!privacy?.features.known && !offered)

  async function start(next: PrivateSending) {
    const { groupId: _, ...answer } = { groupId, ...next.input }
    const { session } = directory!
    const done = await attempt(slot, next, () => session.request('groups.private.start', { groupId, channelId, ...answer }))
    if (!done) return
    void dropDraft(session, { groupId, channelId }, slot, next.draftId)
    if (live.current) privacy!.open(done.conversation)
  }
  /** What the box should say, or `true` when it was taken. */
  function send(typed: string, named: string[]): true | string {
    if (sending) return sending.state === 'sending' ? 'Your last private message is still on its way.' : 'Send or remove the message above first.'
    if (cannot) return CANT_CHECK
    if (!chosen) return 'Choose a bot or a person first.'
    if (!offered || !audience || read.loading) return CHECKING
    setLock(slot)
    const draftId = takeDraft(slot)
    void start({ state: 'sending', audience, ...(draftId ? { draftId } : {}), input: {
      clientMessageId: operationId(), text: typed, mentions: named, audienceVersion: audience.version, botIds, memberIds, ...(lock?.under ? { under: lock.under } : {}),
    } })
    return true
  }
  function again(old: PrivateSending) {
    if (old.state !== 'changed') return void start(old)
    // Those named above, at the version just read. Nothing of it was sent, so it is a new message.
    if (audience) void start({ ...old, audience, input: { ...old.input, clientMessageId: old.tried ? old.input.clientMessageId : operationId(), audienceVersion: audience.version } })
  }
  const close = (next: Omit<Locked, 'botIds'> & { botIds?: string[] }) => {
    const bots = channelBots(group, channel)
    // The only bot here is the one meant.
    setLock(slot, { ...next, botIds: next.botIds ?? (bots.length === 1 && !next.memberIds.length ? [bots[0]!.botId] : []) })
  }
  const everyone = channel.isGeneral ? 'Everyone in the Group' : `Everyone in #${channel.name}`

  const toggle: ReactNode = (offered || lock) && (
    <button type="button" className={'m-composer__icon mg-lock-button' + (lock ? ' is-locked' : '')} aria-pressed={!!lock} aria-label="Write privately"
      onClick={() => { if (!lock) close({ memberIds: [] }); else if (text.trim()) setUnlocking(true); else setLock(slot) }}>
      {lock ? <Lock size={20} /> : <Unlock size={20} />}
    </button>
  )
  const quoted = lock?.under ? quote(lock.under) : undefined
  const bar: ReactNode = (
    <>
      <SendingCard slot={slot} now={audience} again={again} drop={({ draftId }) => void dropDraft(directory!.session, { groupId, channelId }, slot, draftId)} disabled={!writable || !offered || (sending?.state === 'changed' && !audience)}
        {...(text ? {} : { keep: ({ input }: PrivateSending) => { setLock(slot, { botIds: input.botIds, memberIds: input.memberIds, ...(input.under ? { under: input.under } : {}) }); putBack(input.text) } })} />
      {lock && (
        <div className="mg-lock-bar">
          <Lock size={16} aria-hidden />
          <div className="mg-lock-bar__words">
            {quoted && <span className="mg-lock-bar__about" dir="auto">About “{quoted}”</span>}
            <span role="status">
              {!chosen ? 'Choose a bot or a person.' : audience ? `Only ${readersWords(audience)} can read this.` : cannot ? CANT_CHECK : CHECKING}
            </span>
          </div>
          <Button variant="ghost" onClick={() => setChoosing(true)}>{chosen ? 'Change' : 'Choose'}</Button>
          {!text.trim() && <IconButton label="Write to everyone instead" onClick={() => setLock(slot)}><X size={18} /></IconButton>}
        </div>
      )}
      {lock && choosing && <WhoSheet privacy={privacy} group={group} channel={channel} lock={{ ...lock, botIds }} change={next => setLock(slot, next)} onClose={() => setChoosing(false)} />}
      {lock && unlocking && (
        <Sheet open title="Write to everyone?" onClose={() => setUnlocking(false)}>
          <div className="mg-sheet mg-stack">
            <p>{everyone} will be able to read this.</p>
            <Button variant="primary" onClick={() => setUnlocking(false)}>Keep private</Button>
            <Button onClick={() => { setUnlocking(false); setLock(slot) }}>Unlock</Button>
          </div>
        </Sheet>
      )}
    </>
  )
  return { offered, locked: !!lock, toggle, bar: lock || sending ? bar : null, send, ask: (under: string, memberIds: string[] = []) => close({ under, memberIds }),
    // Words that were begun privately go on, with this person too: the line over the box names every reader.
    message: (memberId: string) => { const before = text.trim() ? lock : undefined; close({ ...before, memberIds: [...new Set([...(before?.memberIds ?? []), memberId])], botIds: before?.botIds ?? [] }) } }
}

/** A refusal here is of the message or conversation, and says no more than that it is not there. */
export const isGone = (code?: string) => !!code && (isRefusal(code) || code === 'not_available')
export const NOT_AVAILABLE = 'This message isn’t available.'
export function NotAvailable() { return <Notice tone="info">{NOT_AVAILABLE}</Notice> }

/** Private drafts of this box that another device holds too, or instead: each is kept until the person says otherwise. */
export function OtherDrafts({ drafts, empty, open, remove }: { drafts: PrivateDraft[]; empty: boolean; open(draft: PrivateDraft): void; remove(draft: PrivateDraft): void }) {
  return (
    <>
      {drafts.map(one => (
        <div key={one.id} className="mg-private-card" role="group" aria-label="Private draft from another device">
          <p>Written on another device</p>
          <blockquote dir="auto">{one.draft.text}</blockquote>
          <div className="mg-actions">
            <Button disabled={!empty} onClick={() => open(one)}>Open</Button>
            <Button variant="ghost" onClick={() => remove(one)}>Remove</Button>
          </div>
        </div>
      ))}
    </>
  )
}

/** One line on who will read it, before private words go to everybody in the channel. They go into its box, not out. */
export function BringSheet({ text, place, bring, onClose }: { text: string; place: string; bring(): void; onClose(): void }) {
  return (
    <Sheet open title={`Bring to ${place}`} onClose={onClose}>
      <div className="mg-sheet mg-stack">
        <p>Everyone who can read {place} will be able to read this, and people added later.</p>
        <blockquote className="mg-bring" dir="auto">{text}</blockquote>
        <Button variant="primary" onClick={bring}>Put in the message box</Button>
        <Button onClick={onClose}>Cancel</Button>
      </div>
    </Sheet>
  )
}
