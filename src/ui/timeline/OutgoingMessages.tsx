// A thread's messages with pictures, videos or files that this phone is sending, and a new thread's first message
// (`outgoingMessages.ts`), among the thread's rows where their copies will be, so the reply starts under them: the person's bubble with the real
// thumbnails in the tiles the sent message has (SentFiles.tsx), so nothing moves when the computer's copy takes its
// place, and the upload's mark on each tile. One that was not sent stays with why, Retry and Delete, and never goes back
// into the composer over what the person is writing.
import { AttachmentTile } from '../components/AttachmentTile'
import { FoldedText, PERSON_FOLD } from '../components/FoldedText'
import { UploadMark, type UploadPhase } from '../components/UploadMark'
import { SendingClock } from '../components/SendingClock'
import { createContext, useContext, useMemo } from 'react'
import type { ChatItem } from '../../connection/types'
import { wordsBesideImages } from '../../connection/timelineItems'
import { removeOutgoing, unshownOutgoing, useOutgoingMessages, type OutgoingMessage } from '../lib/outgoingMessages'
import type { RowOnTheWay } from '../lib/sendsOnTheWay'
import { formatTimestamp } from './format'
import { PersonMarkdown } from './PersonText'
import './sentFiles.css'

const plainTail = (text: string) => text

function phaseOf(message: OutgoingMessage): UploadPhase {
  if (message.state === 'failed') return { kind: 'failed', ...(message.retry ? { onRetry: message.retry } : {}) }
  if (message.state === 'sent') return { kind: 'done' }
  return { kind: 'sending', ...(message.percent !== undefined ? { percent: message.percent } : {}) }
}

const personTail = (text: string) => <PersonMarkdown text={text} />

export function Outgoing({ scope, message, waiting, onDelete }: { scope: string; message: OutgoingMessage; waiting?: boolean; onDelete?(): void }) {
  const text = wordsBesideImages(message.text, message.tiles).trim()
  const phase = phaseOf(message)
  const failed = message.state === 'failed'
  const attached = message.tiles.length > 0
  return (
    <div className="m-tl-user m-tl-outgoing" data-testid="outgoing-message" data-state={message.state} aria-busy={!failed || undefined}>
      <div className={`m-tl-user__bubble${attached ? ' m-tl-user__bubble--attached' : ''}`}>
        {attached && (
          <div className="m-tile-row m-tl-user__tiles" role="region" aria-label={message.tiles.length === 1 ? 'Attachment' : 'Attachments'}>
            {message.tiles.map((tile, index) => (
              <span key={index} className="m-tl-tile-slot">
                <AttachmentTile kind={tile.kind} name={tile.name} src={tile.src} durationMs={tile.durationMs} size={tile.size} />
                <UploadMark phase={phase} name={tile.name} />
              </span>
            ))}
          </div>
        )}
        {/* Words alone (a new thread's first message) are drawn as the computer's copy will be, so nothing changes when
            it takes their place. */}
        {text && (
          <div className="m-tl-user__text">
            {attached
              ? <FoldedText text={text} shape={PERSON_FOLD} renderTail={plainTail}>{text}</FoldedText>
              : <FoldedText text={text} shape={PERSON_FOLD} renderTail={personTail}><PersonMarkdown text={text} /></FoldedText>}
          </div>
        )}
      </div>
      <div className="m-tl-toolbar m-tl-toolbar--user m-tl-outgoing__status" role={failed ? 'status' : undefined}>
        {failed ? (
          <>
            <span>Not sent{message.error ? `: ${message.error.replace(/\.$/, '')}` : ''}.</span>
            {message.retry && <button type="button" onClick={message.retry}>Retry</button>}
            <button type="button" onClick={onDelete ?? (() => removeOutgoing(scope, message.id))}>Delete</button>
          </>
        ) : waiting ? (
          <>
            <span role="status">Waiting to send</span>
            {(onDelete ?? message.takeBack) && <button type="button" onClick={onDelete ?? message.takeBack}>Delete</button>}
          </>
        ) : (
          // The ring on the tiles (or the live line under a new thread's first message) is the only sign it is sending:
          // the row shows the time, as the sent message's does.
          <time className="m-tl-toolbar__time" dateTime={new Date(message.createdAt).toISOString()}>{formatTimestamp(message.createdAt)}{message.state === 'sending' && <SendingClock />}</time>
        )}
      </div>
    </div>
  )
}

/** A row drawn for an outgoing message among the thread's (`withRowsOnTheWay`); `pending:` rows are not selectable. */
export const OUTGOING_ROW_PREFIX = 'pending:outgoing:'

/** The outgoing messages the thread draws among its rows, by row id, and the thread they belong to. `waiting`: the link is down. */
export const OutgoingRowsContext = createContext<{ scope: string; byRow: ReadonlyMap<string, OutgoingMessage>; waiting?: boolean } | undefined>(undefined)

/** The outgoing message a row stands for, when it is one: the Timeline draws it in the person's place. */
export function OutgoingRow({ id }: { id: string }) {
  const rows = useContext(OutgoingRowsContext)
  const message = rows?.byRow.get(id)
  return message ? <Outgoing scope={rows!.scope} message={message} waiting={rows!.waiting && message.state === 'sending'} /> : null
}

/**
 * The thread's outgoing messages that it does not show yet (`items` are the thread's: a message whose copy is already
 * among them is not drawn, on the same frame the copy first is, so the two never show together), as rows to draw where
 * their copies will be, and the context the Timeline draws them from.
 */
export function useOutgoingRows(scope: string, items: readonly ChatItem[], waiting = false): { rows: RowOnTheWay[]; context: { scope: string; byRow: ReadonlyMap<string, OutgoingMessage>; waiting: boolean } } {
  const all = useOutgoingMessages(scope)
  return useMemo(() => {
    const messages = unshownOutgoing(all, items)
    const byRow = new Map(messages.map((message) => [`${OUTGOING_ROW_PREFIX}${message.id}`, message]))
    const rows = messages.map((message): RowOnTheWay => ({
      item: { id: `${OUTGOING_ROW_PREFIX}${message.id}`, role: 'user', kind: 'message', text: '', createdAt: message.createdAt, status: 'done' },
      ...(message.after !== undefined ? { after: message.after } : {}),
    }))
    return { rows, context: { scope, byRow, waiting } }
  }, [all, items, scope, waiting])
}
