import { useEffect, useRef, useState } from 'react'
import { Button, Notice } from '../components/primitives'
import { plain } from './ApprovalCards'
import { joinNames, reasonWords } from './audience'
import type { GroupInfo, GroupRequest, RequestNotice } from './contract'
import { goesOut, useChange, type Features } from './permissionCalls'
import type { Directory } from './useGroups'

/** The fixed lines. Only Mousse's own words and the names it knows: nothing here comes from a bot. */
export function requestWords(notice: RequestNotice, bot: string, owner?: string): string {
  switch (notice) {
    case 'refused': return `${bot} can’t help with that here.`
    case 'other_reader_not_allowed': return `${bot} can’t answer that with everyone in this conversation.`
    case 'answered_privately': return `${bot} answered privately.`
    case 'confirm_passing_on': return `${bot} wants to ask another bot this.`
    case 'confirm_action': return `${bot} wants to do this.`
    case 'waiting_for_owner': return owner ? `Waiting for ${owner}.` : 'Waiting for an answer.'
    case 'no_answer': return `${bot} has no answer to share.`
    case 'cannot_check': return 'Can’t check who may read this right now. Your question is saved.'
    case 'bot_away': return `${bot} is away. Your question will wait.`
    case 'too_many': return `${bot} can’t take more questions from you today.`
    case 'steered_without_right': return 'This work can’t go on any more.'
    case 'may_have_run': return 'This may have gone through. Check before trying again.'
  }
}

/** Whether something has ended by now, and tells once when it does. */
function useEnded(expires: number | undefined, tell: () => void) {
  const [looks, look] = useState(0)
  const told = useRef(tell)
  told.current = tell
  useEffect(() => {
    if (expires === undefined || expires <= Date.now()) return
    // A timer can't wait longer than this. It then looks again.
    const timer = setTimeout(() => { look(n => n + 1); if (expires <= Date.now()) told.current() }, Math.min(expires - Date.now(), 2 ** 31 - 1))
    return () => clearTimeout(timer)
  }, [expires, looks])
  return expires !== undefined && expires <= Date.now()
}

/** Where a request stands, under the message that asked. The Group gives it only to those who can read its answer. */
export function RequestLine({ request, group, directory, features, changed, open, ask }: {
  request: GroupRequest
  group: GroupInfo
  directory: Directory
  features: Features
  /** After a change: read them again. */
  changed(): void
  /** Missing where this person can open no private conversation, or is in it. */
  open?(conversationId: string): void
  /** Starts a private message about the question, to these people. */
  ask?(memberIds: string[]): void
}) {
  const { groupId, requestId, notice, confirm } = request
  const { busy, trouble, held, lost, run, again } = useChange(directory.session.request, `request:${requestId}`, () => goesOut(directory, groupId))
  const off = (what: string) => busy || (!!held && held !== what)
  const over = useEnded(confirm?.expires, changed)
  const bot = group.bots.find(b => b.botId === request.botId)?.name ?? 'The bot'
  const nameOf = (id?: string) => group.members.find(m => m.memberId === id)?.name
  const owner = nameOf(request.owner)
  const mine = request.askerId === group.myMemberId
  // What the Group says this person can do here, and this phone can ask for.
  const can = new Set(request.can.filter(one => (one === 'cancel' ? features.has('groups.requests.cancel') : one === 'confirm' ? features.has('groups.requests.confirm') : one !== 'do_this_myself' || features.has('groups.requests.mine'))))

  const cancel = can.has('cancel') && <Button variant="ghost" disabled={off('cancel')} onClick={() => void run('cancel', 'groups.requests.cancel', { groupId, requestId }).then(changed)}>Cancel</Button>
  /** `own`: the changes with a button here. A lost one that has none can still be finished. */
  const said = (...own: (string | false)[]) => (
    <>
      {trouble && <Notice>{trouble}</Notice>}
      {lost && !own.includes(lost) && <Button variant="ghost" busy={busy} onClick={() => void again().then(changed)}>Try again</Button>}
    </>
  )

  if (request.state === 'done') return null
  if (request.state === 'cancelled') return mine ? <p className="mg-request">Cancelled.</p> : null
  if (request.state !== 'notice' || !notice) {
    return <div className="mg-request" role="status"><span>{request.state === 'working' ? `${bot} is working on it.` : `${bot} will answer this.`}</span>{cancel}{said(!!cancel && 'cancel')}</div>
  }
  if (confirm && (notice === 'confirm_passing_on' || notice === 'confirm_action')) {
    const decide = (yes: boolean) => void run(`${confirm.digest}:${yes}`, 'groups.requests.confirm', { groupId, requestId, digest: confirm.digest, yes }).then(changed)
    const to = group.bots.find(b => b.botId === confirm.toBotId)?.name
    const passing = notice === 'confirm_passing_on'
    const owned = confirm.as === 'resource_owner'
    // It goes to exactly the bot and the people named here. Where they can't all be named there is nothing to say yes to.
    const known = !passing || (!!to && confirm.receivers.length > 0 && !owned)
    const receivers = confirm.receivers.map(reader => {
      const why = reasonWords(reader, group.bots)
      return reader.memberId === group.myMemberId ? 'you' : why ? `${reader.name} (${why})` : reader.name
    })
    return (
      <section className="mg-confirm" aria-label={passing ? 'Ask another bot?' : 'Confirm action'}>
        <strong>{passing ? `${bot} wants to ask ${to ?? 'another bot'} this.` : `${bot} wants to do this.`}</strong>
        <p>{plain(confirm.ability)}</p>
        <dl>{confirm.input.map((field, index) => <div key={index}><dt>{plain(field.label)}</dt><dd dir="auto">{plain(field.value)}</dd></div>)}</dl>
        {receivers.length > 0 && <p>These people will see it: {joinNames(receivers)}.</p>}
        {!known && <p>Can’t check who will see it right now.</p>}
        {over && !held ? <p>This has ended. Nothing was sent.</p> : can.has('confirm') && (
          <div className="mg-actions">
            <Button variant="primary" disabled={!known || off(`${confirm.digest}:true`)} onClick={() => decide(true)}>{passing ? 'Ask' : owned ? 'Allow Once' : 'Confirm'}</Button>
            <Button disabled={off(`${confirm.digest}:false`)} onClick={() => decide(false)}>{passing ? 'Don’t ask' : owned ? 'Reject' : 'Don’t do it'}</Button>
          </div>
        )}
        {said(can.has('confirm') && `${confirm.digest}:true`, can.has('confirm') && `${confirm.digest}:false`)}
      </section>
    )
  }
  const asksOwner = ask && request.owner && owner && request.owner !== group.myMemberId && ['refused', 'no_answer', 'too_many'].includes(notice)
  return (
    <div className="mg-request" role="status">
      <span>{requestWords(notice, bot, owner)}</span>
      {(notice === 'answered_privately' || (notice === 'may_have_run' && can.has('open_place'))) && request.opens && open && <Button variant="ghost" onClick={() => open(request.opens!)}>Open</Button>}
      {asksOwner && <Button variant="ghost" onClick={() => ask([request.owner!])}>Ask {owner}</Button>}
      {can.has('ask_privately') && ask && <Button variant="ghost" onClick={() => ask([])}>Ask in a new private conversation</Button>}
      {can.has('do_this_myself') && <Button variant="ghost" disabled={off('mine')} onClick={() => void run('mine', 'groups.requests.mine', { groupId, requestId }).then(changed)}>Do this myself</Button>}
      {cancel}
      {said(!!cancel && 'cancel', can.has('do_this_myself') && 'mine')}
    </div>
  )
}
