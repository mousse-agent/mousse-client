// A thread's messages with pictures, videos or files that this phone is sending, and a new thread's first message
// (`outgoingMessages.ts`), among the thread's rows where their copies will be, so the reply starts under them: the person's bubble with the real
// thumbnails in the tiles the sent message has (SentFiles.tsx), so nothing moves when the computer's copy takes its
// place, and the upload's mark on each tile. One that was not sent stays with why, Retry and Delete, and never goes back
// into the composer over what the person is writing.
import { AttachmentTile } from '../components/AttachmentTile'
import { SentTiles } from './SentFiles'
import { FoldedText, PERSON_FOLD } from '../components/FoldedText'
import { UploadMark, useUploadPhase, type UploadPhase } from '../components/UploadMark'
import { SendingClock } from '../components/SendingClock'
import { createContext, useContext, useMemo } from 'react'
import { isLinkDown, isUnreachable, type ChatItem } from '../../connection/types'
import { THREAD_SEND, type ComputerStore, type ThreadSendMeta } from '../../connection/computerStore'
import type { OutboxItem } from '../../connection/outbox'
import { wordsBesideImages } from '../../connection/timelineItems'
import { removeOutgoing, unshownOutgoing, useOutgoingMessages, type OutgoingMessage } from '../lib/outgoingMessages'
import type { RowOnTheWay } from '../lib/sendsOnTheWay'
import { formatTimestamp } from './format'
import { PersonMarkdown } from './PersonText'
import { useLinkCard } from '../links/LinkPreview'
import './sentFiles.css'

const plainTail = (text: string) => text

const WAITING: UploadPhase = { kind: 'waiting' }

function phaseOf(message: OutgoingMessage, uploading: UploadPhase): UploadPhase {
  if (message.state === 'failed') return { kind: 'failed', ...(message.retry ? { onRetry: message.retry } : {}) }
  if (message.state === 'sent') return { kind: 'done' }
  return message.percent !== undefined ? { kind: 'sending', percent: message.percent } : uploading
}

const personTail = (text: string) => <PersonMarkdown text={text} />

/**
 * The person's message on its way. `waiting`: it waits for the link, and says so. `inLine`: it goes behind others, so its
 * tiles show a clock until its own files start going up.
 */
export function Outgoing({ scope, message, waiting, inLine, onDelete }: { scope?: string; message: OutgoingMessage; waiting?: boolean; inLine?: boolean; onDelete?(): void }) {
  const text = wordsBesideImages(message.text, message.tiles).trim()
  const link = useLinkCard(text)
  // A message with no record of its own (one in the outbox or the queue) finds how far its files are by its key.
  const uploading = useUploadPhase(message.state === 'sending' && message.percent === undefined ? message.id : undefined, inLine ? WAITING : undefined)
  const phase = waiting ? WAITING : phaseOf(message, uploading)
  const failed = message.state === 'failed'
  const attached = message.tiles.length > 0
  return (
    <div className="m-tl-user m-tl-outgoing" data-testid="outgoing-message" data-state={message.state} aria-busy={!failed || undefined}>
      <div className="m-tl-user__message">
        {attached && (
          <SentTiles count={message.tiles.length} picture={message.tiles[0]?.kind === 'picture'}>
            {message.tiles.map((tile, index) => (
              <span key={index} className="m-tl-tile-slot">
                <AttachmentTile kind={tile.kind} name={tile.name} src={tile.src} durationMs={tile.durationMs} size={tile.size} />
                <UploadMark phase={phase} name={tile.name} />
              </span>
            ))}
          </SentTiles>
        )}
        {/* Words alone (a new thread's first message) are drawn as the computer's copy will be, so nothing changes when
            it takes their place. */}
        {(link.card || link.words) && (
          <div className="m-tl-user__bubble">
            {link.card}
            {link.words && (
              <div className="m-tl-user__text">
                {attached
                  ? <FoldedText text={link.words} shape={PERSON_FOLD} renderTail={plainTail}>{link.words}</FoldedText>
                  : <FoldedText text={link.words} shape={PERSON_FOLD} renderTail={personTail}><PersonMarkdown text={link.words} /></FoldedText>}
              </div>
            )}
          </div>
        )}
      </div>
      <div className="m-tl-toolbar m-tl-toolbar--user m-tl-outgoing__status" role={failed ? 'status' : undefined}>
        {failed ? (
          <>
            <span>Not sent{message.error ? `: ${message.error.replace(/\.$/, '')}` : ''}.</span>
            {message.retry && <button type="button" onClick={message.retry}>Retry</button>}
            <button type="button" onClick={onDelete ?? message.drop ?? (() => { if (scope) removeOutgoing(scope, message.id) })}>Delete</button>
          </>
        ) : waiting ? (
          <>
            <span role="status">Waiting to send</span>
            {onDelete && <button type="button" onClick={onDelete}>Delete</button>}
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

/** A message in the computer's outbox: on its way, waiting for the link (`waiting`) or not sent. */
export function OutboxText({ store, scope, item, waiting, onSent }: { store?: ComputerStore; scope: string; item: OutboxItem<ThreadSendMeta>; waiting: boolean; onSent?(): void }) {
  return (
    <Outgoing scope={scope} waiting={waiting} onDelete={() => store?.outbox.forget(THREAD_SEND, item.key)}
      message={{ id: item.key, text: item.meta.text, tiles: item.meta.files ?? [], createdAt: item.queuedAt, state: item.state === 'failed' ? 'failed' : 'sending',
        error: isLinkDown(item.cause) || isUnreachable(item.cause) ? undefined : item.error,
        retry: () => store?.retryThreadText(item.key, onSent ?? (() => undefined)),
      }}
    />
  )
}

/** A row drawn for an outgoing message among the thread's (`withRowsOnTheWay`); `pending:` rows are not selectable. */
export const OUTGOING_ROW_PREFIX = 'pending:outgoing:'

/** The outgoing messages the thread draws among its rows, by row id, and the thread they belong to. */
export const OutgoingRowsContext = createContext<{ scope: string; byRow: ReadonlyMap<string, OutgoingMessage> } | undefined>(undefined)

/** The outgoing message a row stands for, when it is one: the Timeline draws it in the person's place. */
export function OutgoingRow({ id }: { id: string }) {
  const rows = useContext(OutgoingRowsContext)
  const message = rows?.byRow.get(id)
  return message ? <Outgoing scope={rows!.scope} message={message} /> : null
}

/**
 * The thread's outgoing messages that it does not show yet (`items` are the thread's: a message whose copy is already
 * among them is not drawn, on the same frame the copy first is, so the two never show together), as rows to draw where
 * their copies will be, and the context the Timeline draws them from. Those in `waiting` show with all that waits for
 * the computer instead (OutboxText). `keys` names every one of them, shown or not.
 */
export function useOutgoingRows(scope: string, items: readonly ChatItem[], waiting: ReadonlySet<string>): { rows: RowOnTheWay[]; keys: ReadonlySet<string>; context: { scope: string; byRow: ReadonlyMap<string, OutgoingMessage> } } {
  const all = useOutgoingMessages(scope)
  return useMemo(() => {
    const messages = unshownOutgoing(all, items).filter((message) => !waiting.has(message.id))
    const byRow = new Map(messages.map((message) => [`${OUTGOING_ROW_PREFIX}${message.id}`, message]))
    const rows = messages.map((message): RowOnTheWay => ({
      item: { id: `${OUTGOING_ROW_PREFIX}${message.id}`, role: 'user', kind: 'message', text: '', createdAt: message.createdAt, status: 'done', ...(message.state === 'sending' ? { sending: true } : {}) },
      ...(message.after !== undefined ? { after: message.after } : {}),
    }))
    return { rows, keys: new Set(all.map((message) => message.id)), context: { scope, byRow } }
  }, [all, items, scope, waiting])
}
