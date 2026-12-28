import { useState, type ReactNode } from 'react'
import { guardTextCharacters } from '../bots/textGuard'
import { Button, Field, Notice } from '../components/primitives'
import { Sheet } from '../components/Sheet'
import { joinNames, reasonWords } from './audience'
import type { ApprovalCard as Card, ApprovalDecision, GroupAudience, GroupInfo } from './contract'
import { goesOut, settled, useChange, useRead, type Features } from './permissionCalls'
import { Roster } from './Roster'
import type { Directory } from './useGroups'

/** The cards of this person's own bots. The Group's client gives them to the bot's owner alone. */
export function useApprovals(directory: Directory, features: Features, groupId: string) {
  return useRead(directory, features.has('groups.approvals.list') ? 'approvals' : undefined, () => directory.session.request('groups.approvals.list', {}), { keep: true, ready: settled(directory, groupId) })
}

/** Characters that hide or turn text around show as what they are: what is approved is what is read. */
export const plain = (text: string) => text.split(/(\s+)/u).map(word => guardTextCharacters(word, 'data')).join('')
const size = (bytes: number) => (bytes < 1000 ? `${bytes} B` : bytes < 1_000_000 ? `${Math.round(bytes / 1000)} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`)
const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
const CHANGES = { readers: 'who will read it', question: 'the question', text: 'the answer', rights: 'who can ask', source: 'where it comes from' }

/** Everyone who will read it, by name: never a count. Bots there read it too; the one that answers wrote it. */
export function willRead(audience: GroupAudience, answering?: string): string {
  const bots = audience.bots.filter(bot => bot.botId !== answering).map(bot => bot.name)
  const names = audience.everyone ? ['everyone in the Group'] : audience.readers.map(reader => {
    const why = reasonWords(reader, audience.bots)
    return reader.why === 'you' ? 'you' : why && reader.why !== 'started' ? `${reader.name} (${why})` : reader.name
  })
  return joinNames([...names, ...bots, ...(audience.everyone || audience.laterReadEarlier ? ['people who join later'] : [])])
}

/**
 * An answer from the owner's private notes, as it would go out: the whole text, every file, the real readers. Drawn from
 * what the client says of the card, outside any message, so nothing a bot writes can look like it or press it.
 */
export function ApprovalCard({ card, group, directory, features, changed, now = Date.now() }: {
  card: Card; group: GroupInfo; directory: Directory; features: Features; changed(): void; now?: number
}) {
  const [editing, setEditing] = useState(false)
  const bot = group.bots.find(one => one.botId === card.botId)?.name ?? 'Your bot'
  const { approvalId, digest } = card
  // Of this card as it is now: one that changed has a digest of its own, and is decided by itself.
  const { busy, trouble, held, lost, input, run, again } = useChange(directory.session.request, `approval:${approvalId}:${digest}`, () => goesOut(directory))
  const decide = (decision: ApprovalDecision) => void run(decision, 'groups.approvals.decide', { approvalId, digest, decision }).then(changed)
  const revise = (what: string, change: { text?: string; memberIds?: string[]; withoutOthersSource?: true }) => void run(what, 'groups.approvals.revise', { approvalId, digest, ...change }).then(changed)
  const off = (what: string) => busy || (!!held && held !== what)
  const decides = features.has('groups.approvals.decide')
  const said = trouble && <Notice>{trouble}</Notice>
  /** `own`: the changes with a button in `children`. A lost one that has none here can still be finished. */
  const shell = (own: string[], children: ReactNode) => (
    <section className="mg-confirm mg-approval" aria-label={`${bot} needs your OK`}>
      {children}{said}
      {lost && !own.includes(lost) && <Button busy={busy} onClick={() => void again().then(changed)}>Try again</Button>}
    </section>
  )

  if (card.state === 'today' && card.until !== undefined) {
    return card.until <= now ? null : shell(
      features.has('groups.approvals.end') ? ['end'] : [],
      <><p>{bot} can repeat this answer here until {clock(card.until)}.</p>
        {features.has('groups.approvals.end') && <div className="mg-actions"><Button disabled={off('end')} onClick={() => void run('end', 'groups.approvals.end', { approvalId }).then(changed)}>End now</Button></div>}</>,
    )
  }
  if (card.state === 'sending') return shell([], <p role="status">Sending…</p>)
  if (card.state === 'nothing') {
    const others = card.nothing === 'others_source'
    const words = { not_found: `${bot} found nothing to answer ${card.askerName} with.`, failed: `${bot} couldn’t write an answer for ${card.askerName}.`,
      too_long: `${bot}’s answer is too long to offer.`, others_source: 'This includes something you can’t share here. Nothing was sent.' }[card.nothing ?? 'failed']
    const without = others && features.has('groups.approvals.revise')
    return shell(
      [...(without ? ['without'] : []), ...(decides ? ['reject'] : [])],
      <><p>{words}</p><blockquote dir="auto">{plain(card.question)}</blockquote>
        <div className="mg-actions">
          {without && <Button variant="primary" disabled={off('without')} onClick={() => revise('without', { withoutOthersSource: true })}>Try without it</Button>}
          {decides && <Button disabled={off('reject')} onClick={() => decide('reject')}>{others ? 'Reject' : 'Close'}</Button>}
        </div></>,
    )
  }
  if (card.state === 'void') return shell([], <p>Something changed, so this was not sent. Check it again.</p>)
  if (card.state !== 'open') return null
  const over = card.expires <= now
  // Without confirmed readers there is nothing to approve.
  const known = !card.audience.unconfirmed && (card.audience.everyone || card.audience.readers.length > 0)
  const marked = new Set(card.changed)
  return shell(
    ['revise', ...(decides ? ['reject', 'once', ...(card.canToday ? ['today'] : [])] : [])],
    <>
      <strong>{bot} wants to answer {card.askerName}</strong>
      {marked.size > 0 && <p className="mg-approval__changed">Something changed, so this was not sent. Check it again: {joinNames([...marked].map(one => CHANGES[one]))}.</p>}
      <blockquote dir="auto" className={marked.has('question') ? 'is-changed' : undefined}>{plain(card.question)}</blockquote>
      <div className={'mg-approval__text' + (marked.has('text') ? ' is-changed' : '')} dir="auto">{plain(card.text)}</div>
      {card.files.length > 0 && <ul className="mg-approval__files" aria-label="Files">{card.files.map((file, index) => <li key={index}><code>{plain(file.name)}</code>, {size(file.bytes)}{file.hiddenDetails && <small>May contain hidden details</small>}</li>)}</ul>}
      <p className={marked.has('readers') ? 'is-changed' : undefined}><b>Who will read this:</b> {!known ? 'Can’t check right now.' : willRead(card.audience, card.botId)}</p>
      {/* An answer changed, and not known to be: that is finished before anything is decided. */}
      {held === 'revise' && !busy && (
        <div className="mg-unfinished">
          <p>You changed this:</p>
          {typeof input?.text === 'string' && <div className="mg-approval__text" dir="auto">{plain(input.text)}</div>}
          {Array.isArray(input?.memberIds) && <p>And who reads it.</p>}
          <Button busy={busy} onClick={() => void again().then(changed)}>Try again</Button>
        </div>
      )}
      {over && !held ? <p>This has ended. Nothing was sent.</p> : decides && (
        <div className="mg-actions">
          <Button disabled={off('reject')} onClick={() => decide('reject')}>Reject</Button>
          {card.canToday && <Button disabled={!known || off('today')} onClick={() => decide('today')}>Allow for Today</Button>}
          <Button variant="primary" disabled={!known || off('once')} onClick={() => decide('once')}>Allow Once</Button>
        </div>
      )}
      {!over && decides && card.canToday && <small>Today: the same words to the same people, until midnight.</small>}
      {!over && features.has('groups.approvals.revise') && !held && <Button variant="ghost" disabled={busy} onClick={() => setEditing(true)}>Change it</Button>}
      {editing && <ReviseSheet card={card} busy={busy} onClose={() => setEditing(false)}
        save={change => { setEditing(false); revise('revise', change) }} />}
    </>,
  )
}

/** Other words or fewer readers make a new card, which is approved by itself. Nothing goes from here. */
function ReviseSheet({ card, busy, save, onClose }: { card: Card; busy: boolean; save(change: { text?: string; memberIds?: string[] }): void; onClose(): void }) {
  const { readers, everyone } = card.audience
  const fixed = (why: string) => why !== 'member' && why !== 'chosen'
  const [text, setText] = useState(card.text)
  const optional = everyone ? [] : readers.filter(reader => !fixed(reader.why) && reader.memberId !== card.askerId)
  const [ids, setIds] = useState(optional.map(reader => reader.memberId))
  const fewer = ids.length < optional.length
  const changed = text !== card.text
  return (
    <Sheet open title="Change the answer" onClose={onClose} footer={<Button variant="primary" busy={busy} disabled={!text.trim() || (!changed && !fewer)}
      onClick={() => save({ ...(changed ? { text } : {}), ...(fewer ? { memberIds: readers.filter(r => !optional.includes(r) || ids.includes(r.memberId)).map(r => r.memberId) } : {}) })}>Make a new card</Button>}>
      <div className="mg-sheet mg-stack">
        <p>Nothing is sent yet. You OK the new card by itself.</p>
        <Field label="Answer"><textarea className="m-input" rows={6} value={text} onChange={event => setText(event.target.value)} /></Field>
        {optional.length > 0 && <Roster title="People" entries={optional.map(reader => ({ id: reader.memberId, name: reader.name, detail: '', self: false }))} selection={{ ids, set: setIds }} />}
      </div>
    </Sheet>
  )
}
