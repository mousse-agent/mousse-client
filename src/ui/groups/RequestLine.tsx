import { useState } from 'react'
import { Button, Notice } from '../components/primitives'
import { joinNames } from './audience'
import { operationId, type GroupInfo, type GroupRequest, type RequestNotice } from './contract'
import { permissionTrouble } from './permissionCalls'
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

/** Where a request stands, under the message that asked. The Group gives it only to those who can read its answer. */
export function RequestLine({ request, group, directory, changed, open, ask }: {
  request: GroupRequest
  group: GroupInfo
  directory: Directory
  /** After a change: read them again. */
  changed(): void
  open(conversationId: string): void
  /** Starts a private message about the question, to these people. */
  ask?(memberIds: string[]): void
}) {
  const [busy, setBusy] = useState(false)
  const [trouble, setTrouble] = useState('')
  // One ID for each press: the same one again after a lost answer.
  const [opIds] = useState(() => new Map<string, string>())
  const { groupId, requestId, notice, confirm } = request
  const bot = group.bots.find(b => b.botId === request.botId)?.name ?? 'The bot'
  const nameOf = (id?: string) => group.members.find(m => m.memberId === id)?.name
  const owner = nameOf(request.owner)
  const mine = request.askerId === group.myMemberId
  const can = new Set(request.can)

  async function act(key: string, send: (opId: string) => Promise<unknown>) {
    const opId = opIds.get(key) ?? operationId()
    opIds.set(key, opId)
    setBusy(true)
    setTrouble('')
    try {
      await send(opId)
      opIds.delete(key)
    } catch (reason) {
      setTrouble(permissionTrouble(reason))
    } finally {
      setBusy(false)
      changed()
    }
  }
  const call = directory.session.request
  const cancel = can.has('cancel') && <Button variant="ghost" disabled={busy} onClick={() => void act('cancel', opId => call('groups.requests.cancel', { groupId, requestId, opId }))}>Cancel</Button>
  const said = trouble && <Notice>{trouble}</Notice>

  if (request.state === 'done') return null
  if (request.state === 'cancelled') return mine ? <p className="mg-request">Cancelled.</p> : null
  if (request.state !== 'notice' || !notice) {
    return <div className="mg-request" role="status"><span>{request.state === 'working' ? `${bot} is working on it.` : `${bot} will answer this.`}</span>{cancel}{said}</div>
  }
  if (confirm && (notice === 'confirm_passing_on' || notice === 'confirm_action')) {
    const decide = (yes: boolean) => void act(`${confirm.digest}:${yes}`, opId => call('groups.requests.confirm', { groupId, requestId, opId, digest: confirm.digest, yes }))
    const to = group.bots.find(b => b.botId === confirm.toBotId)?.name
    const passing = notice === 'confirm_passing_on'
    const owned = confirm.as === 'resource_owner'
    return (
      <section className="mg-confirm" aria-label={passing ? 'Ask another bot?' : 'Confirm action'}>
        <strong>{passing ? `${bot} wants to ask ${to ?? 'another bot'} this.` : `${bot} wants to do this.`}</strong>
        <p>{confirm.ability}</p>
        <dl>{confirm.input.map((field, index) => <div key={index}><dt>{field.label}</dt><dd dir="auto">{field.value}</dd></div>)}</dl>
        {confirm.receivers.length > 0 && <p>These people will see it: {joinNames(confirm.receivers.map(reader => reader.name))}.</p>}
        {can.has('confirm') && (
          <div className="mg-actions">
            <Button variant="primary" disabled={busy} onClick={() => decide(true)}>{passing ? 'Ask' : owned ? 'Allow Once' : 'Confirm'}</Button>
            <Button disabled={busy} onClick={() => decide(false)}>{passing ? 'Don’t ask' : owned ? 'Reject' : 'Don’t do it'}</Button>
          </div>
        )}
        {said}
      </section>
    )
  }
  const asksOwner = ask && request.owner && owner && request.owner !== group.myMemberId && ['refused', 'no_answer', 'too_many'].includes(notice)
  return (
    <div className="mg-request" role="status">
      <span>{requestWords(notice, bot, owner)}</span>
      {notice === 'answered_privately' && request.opens && <Button variant="ghost" onClick={() => open(request.opens!)}>Open</Button>}
      {asksOwner && <Button variant="ghost" onClick={() => ask([request.owner!])}>Ask {owner}</Button>}
      {can.has('ask_privately') && ask && <Button variant="ghost" onClick={() => ask([])}>Ask in a new private conversation</Button>}
      {can.has('do_this_myself') && <Button variant="ghost" disabled={busy} onClick={() => void act('mine', opId => call('groups.requests.mine', { groupId, requestId, opId }))}>Do this myself</Button>}
      {cancel}
      {said}
    </div>
  )
}
