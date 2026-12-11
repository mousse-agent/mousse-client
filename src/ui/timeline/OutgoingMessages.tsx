// A thread's messages with pictures, videos or files that this phone is sending (`outgoingMessages.ts`), at the end of
// the thread: the person's bubble with the real thumbnails in the tiles the sent message has (SentFiles.tsx), so nothing
// moves when the computer's copy takes its place, and the upload's mark on each tile. One that was not sent stays with
// why, Retry and Delete, and never goes back into the composer over what the person is writing.
import { AttachmentTile } from '../components/AttachmentTile'
import { UploadMark, type UploadPhase } from '../components/UploadMark'
import { useMemo } from 'react'
import type { ChatItem } from '../../connection/types'
import { removeOutgoing, unshownOutgoing, useOutgoingMessages, type OutgoingMessage } from '../lib/outgoingMessages'
import { formatTimestamp } from './format'
import './sentFiles.css'

/** The words an image-only message carries for the agent: never shown as the person's. */
const IMAGE_ONLY = '[Image attachment]'

function phaseOf(message: OutgoingMessage): UploadPhase {
  if (message.state === 'failed') return { kind: 'failed', ...(message.retry ? { onRetry: message.retry } : {}) }
  if (message.state === 'sent') return { kind: 'done' }
  return { kind: 'sending', ...(message.percent !== undefined ? { percent: message.percent } : {}) }
}

function Outgoing({ scope, message }: { scope: string; message: OutgoingMessage }) {
  const text = message.text.trim() === IMAGE_ONLY ? '' : message.text.trim()
  const phase = phaseOf(message)
  const failed = message.state === 'failed'
  return (
    <div className="m-tl-user m-tl-outgoing" data-testid="outgoing-message" data-state={message.state} aria-busy={!failed || undefined}>
      <div className="m-tl-user__bubble m-tl-user__bubble--attached">
        <div className="m-tile-row m-tl-user__tiles" role="region" aria-label={message.tiles.length === 1 ? 'Attachment' : 'Attachments'}>
          {message.tiles.map((tile, index) => (
            <span key={index} className="m-tl-tile-slot">
              <AttachmentTile kind={tile.kind} name={tile.name} src={tile.src} durationMs={tile.durationMs} size={tile.size} />
              <UploadMark phase={phase} name={tile.name} />
            </span>
          ))}
        </div>
        {text && <div className="m-tl-user__text">{text}</div>}
      </div>
      <div className="m-tl-toolbar m-tl-toolbar--user m-tl-outgoing__status" role={failed ? 'status' : undefined}>
        {failed ? (
          <>
            <span>Not sent{message.error ? `: ${message.error.replace(/\.$/, '')}` : ''}.</span>
            {message.retry && <button type="button" onClick={message.retry}>Retry</button>}
            <button type="button" onClick={() => removeOutgoing(scope, message.id)}>Delete</button>
          </>
        ) : (
          // The ring on the tiles is the only sign it is sending: the row shows the time, as the sent message's does.
          <time className="m-tl-toolbar__time" dateTime={new Date(message.createdAt).toISOString()}>{formatTimestamp(message.createdAt)}</time>
        )}
      </div>
    </div>
  )
}

/** The person's messages a thread shows. */
export function personIds(items: readonly ChatItem[]): string[] {
  return items.flatMap((item) => (item.role === 'user' && !item.agent ? [item.id] : []))
}

/**
 * `items` are the thread's: a message whose copy is already among them is not drawn, on the same frame the copy first
 * is, so the two never show together.
 */
export function OutgoingMessages({ scope, items }: { scope: string; items: readonly ChatItem[] }) {
  const all = useOutgoingMessages(scope)
  const ids = useMemo(() => personIds(items), [items])
  const messages = unshownOutgoing(all, ids)
  if (!messages.length) return null
  return <>{messages.map((message) => <Outgoing key={message.id} scope={scope} message={message} />)}</>
}
