import { useState } from 'react'
import { Button, Notice } from '../components/primitives'
import { Sheet } from '../components/Sheet'
import { joinNames } from './audience'
import type { GroupInfo, GroupReceiptLine } from './contract'
import { settled, useRead } from './permissionCalls'
import type { Directory } from './useGroups'

const RESULT: Record<GroupReceiptLine['result'], string> = {
  read: 'Answered', done: 'Done', refused: 'Refused', unknown: 'May have gone through', sent_with_ok: 'Sent with an OK',
}
/** Abilities the Groups client names by ID, in the computer's words, for one no longer in the bot's rights. */
const KNOWN = new Map([['answer', 'Answer questions'], ['private_answers', 'Answer from private notes'], ['free_busy', 'See when I’m free'], ['create_event', 'Create an event']])
const when = (at: number) => new Date(at).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })

/**
 * What a bot did for whom, as the Group keeps it: who asked, what for and how it ended. It holds no words of anybody.
 * `abilities`: the bot's rights as the sheet read them, for the name of what it did. An ID is never shown.
 */
export function ReceiptsSheet({ directory, group, botId, abilities = [], onClose }: { directory: Directory; group: GroupInfo; botId: string; abilities?: readonly { abilityId: string; name: string }[]; onClose(): void }) {
  const { groupId } = group
  const { request } = directory.session
  const read = useRead(directory, JSON.stringify([groupId, botId]), () => request('groups.receipts.list', { groupId, botId }), { keep: true, ready: settled(directory, groupId) })
  const [more, setMore] = useState<{ from?: string; receipts: GroupReceiptLine[]; next?: string }>({ receipts: [] })
  const [state, setState] = useState<'idle' | 'reading' | 'failed'>('idle')
  const first = read.value
  // Older ones belong to the page they follow: a newer first page starts over.
  const older = more.from === first?.next ? more : { receipts: [], next: undefined }
  const seen = new Set<string>()
  const lines = [...first?.receipts ?? [], ...older.receipts].filter(line => !seen.has(line.id) && seen.add(line.id))
  const next = older.receipts.length ? older.next : first?.next
  async function earlier() {
    if (!next) return
    setState('reading')
    try {
      const page = await request('groups.receipts.list', { groupId, botId, cursor: next })
      setMore({ from: first?.next, receipts: [...older.receipts, ...page.receipts], ...(page.next ? { next: page.next } : {}) })
      setState('idle')
    } catch { setState('failed') }
  }
  const person = (id: string) => (id === group.myMemberId ? 'You' : group.members.find(m => m.memberId === id)?.name ?? 'Former member')
  const bot = (id: string) => group.bots.find(b => b.botId === id)?.name ?? 'a former bot'
  const ability = (id: string) => abilities.find(one => one.abilityId === id)?.name ?? KNOWN.get(id) ?? 'Something it could do then'
  return (
    <Sheet open title="What it did" onClose={onClose}>
      <div className="mg-sheet mg-stack">
        <p>Who asked, and how it ended. Never what was said. Kept for 90 days.</p>
        {!first && (read.failed ? <><Notice>Could not load this.</Notice><Button onClick={() => void read.again()}>Try again</Button></> : <p role="status">Loading…</p>)}
        {first && !lines.length && <p>Nothing yet.</p>}
        {lines.length > 0 && (
          <ul className="mg-card mg-list">
            {lines.map(line => (
              <li key={line.id} className="mg-row">
                <span className="mg-name">{person(line.askerId)}: {ability(line.ability)}
                  <small className="mg-plain">{RESULT[line.result]} · {when(line.at)}{line.botIds.length > 1 && ` · by ${joinNames(line.botIds.map(bot))}`}</small>
                </span>
              </li>
            ))}
          </ul>
        )}
        {state === 'failed' && <Notice>Could not load more.</Notice>}
        {next && <Button busy={state === 'reading'} onClick={() => void earlier()}>{state === 'failed' ? 'Try again' : 'Earlier'}</Button>}
      </div>
    </Sheet>
  )
}
