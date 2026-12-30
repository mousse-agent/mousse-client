import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { canReorderQueued, isUncertain, type QueuedMessage } from '../../connection/types'
import { splitAppendedFiles, withAppendedFiles, withoutAttachedFiles } from '../../connection/attachedFilesMarker'
import { wordsBesideImages } from '../../connection/timelineItems'
import { canEditQueued, editableWords, isOptimisticQueueItem, type ThreadQueue } from '../hooks/useThreadQueue'
import { ArrowDown, ArrowTurnForward, ArrowUp, Check, Clock, Loader2, Paperclip, Pencil, Trash2, X } from './icons'
import { QueueItemSheet } from './ComposerSheets'
import { PersonMarkdown } from '../timeline/PersonText'
import { SentAttachments } from '../timeline/SentFiles'
import { Outgoing } from '../timeline/OutgoingMessages'
import { AgentMessageGroup, AgentMessageRow } from '../timeline/NoticeMessage'
import { plainResultText } from '../timeline/format'

/** Send now on the first message a compaction holds: it stops the compaction and sends with the full history. */
export function skipCompactionLabel(historyTokens?: number): string {
  const size = historyTokens ? ` ${historyTokens >= 1000 ? `${Math.round(historyTokens / 1000)}K` : historyTokens}` : ''
  return `Send now: skip compacting and keep the full${size} history`
}

/** A message a Stop held, on the last of them (the desktop's `HELD_AFTER_STOP_LABEL`). */
export const HELD_AFTER_STOP_LABEL = 'Not sent: the reply was stopped'

/** The second tap of a double tap on the pencil comes this soon after the editor opens, on the button now in its place. */
export const DOUBLE_TAP_MS = 400

/** Edit in place: a small editor where the bubble was. Save keeps the message's place in the queue. */
function QueuedEditor({ queue, item }: { queue: ThreadQueue; item: QueuedMessage }) {
  const edit = queue.editDraft!
  const ref = useRef<HTMLTextAreaElement>(null)
  // The draft is the words alone; the line naming the message's files goes back after them on save.
  const files = splitAppendedFiles(item.content).line
  // The message's text changed elsewhere after this edit started, and the draft has changes of its own.
  const changed = !edit.saving && item.content !== edit.base && edit.draft.trim() !== editableWords({ ...item, content: edit.base }).trim()
  const canSave = !edit.saving && !changed && edit.draft.trim().length > 0
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    element.style.height = 'auto'
    element.style.height = `${element.scrollHeight}px`
  }, [edit.draft])
  useEffect(() => {
    const element = ref.current
    if (!element) return
    element.focus({ preventScroll: true })
    element.setSelectionRange(element.value.length, element.value.length)
  }, [])
  const opened = useRef(Date.now())
  const doubleTap = () => Date.now() - opened.current < DOUBLE_TAP_MS
  const save = () => { if (canSave) queue.saveEdit(item, withAppendedFiles(edit.draft, files)) }
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Escape') { event.preventDefault(); queue.closeEdit() }
  }
  return (
    <>
      <div className="m-queued__editor">
        <textarea
          ref={ref}
          rows={1}
          value={edit.draft}
          aria-label="Edit queued message"
          disabled={edit.saving}
          onChange={(event) => { opened.current = 0; queue.updateEdit({ draft: event.target.value }) }}
          onKeyDown={onKeyDown}
        />
      </div>
      {changed && (
        <div className="m-queued__changed" role="alert">
          <span>Changed elsewhere</span>
          <button type="button" className="m-queued__text-btn" onClick={() => queue.updateEdit({ base: item.content, draft: editableWords(item) })}>Load new</button>
          <button type="button" className="m-queued__text-btn" onClick={() => queue.updateEdit({ base: item.content })}>Keep mine</button>
        </div>
      )}
      {/* Cancel is where the pencil was: the second tap of a double tap on it neither closes the editor again nor takes the
          focus from the text. */}
      <div
        className="m-queued__line"
        onMouseDown={(event) => { if (doubleTap()) event.preventDefault() }}
        onClickCapture={(event) => { if (doubleTap()) event.stopPropagation() }}
      >
        <button type="button" className="m-queued__btn" aria-label="Cancel" onClick={queue.closeEdit}>
          <X size={16} />
        </button>
        <button type="button" className="m-queued__btn m-queued__btn--accent" aria-label="Save" disabled={!canSave} onClick={save}>
          {edit.saving ? <Loader2 size={16} className="m-speech-spin" /> : <Check size={16} />}
        </button>
      </div>
    </>
  )
}

/**
 * What other agents sent and still waits, above your own messages and apart from them (the desktop's
 * QueuedAgentMessages): each the one line it will be in the chat, with Send now and Remove at its end, and several
 * behind one line that opens on them.
 */
function QueuedAgentMessages({ items, queue, sendLabel, state }: { items: QueuedMessage[]; queue: ThreadQueue; sendLabel(item: QueuedMessage): string; state?: ReactNode }) {
  if (!items.length) return null
  const rows = items.map((item) => {
    const images = item.images ?? []
    const { text: sent, files } = withoutAttachedFiles(item.agentWords ?? item.content)
    const text = wordsBesideImages(sent, images)
    const busy = queue.busyIds.has(item.id)
    const attached = files.length + images.length
    const fixed = (item.intent === 'steer' && !isUncertain(item)) || (queue.steersWaiting?.has(item.id) ?? false)
    return (
      <AgentMessageRow
        key={item.id}
        agent={item.agent!}
        preview={plainResultText(text) || `${attached} ${attached === 1 ? 'attachment' : 'attachments'}`}
        after={(
          <span className="m-queued__line">
            <button type="button" className="m-queued__btn m-queued__btn--accent" aria-label={sendLabel(item)} disabled={busy || fixed} onClick={() => queue.steer(item.id)}>
              <ArrowTurnForward size={16} />
            </button>
            <button type="button" className="m-queued__btn" aria-label="Remove queued message" disabled={busy} onClick={() => queue.remove(item.id)}>
              <Trash2 size={16} />
            </button>
          </span>
        )}
      >
        <SentAttachments messageId={item.id} queued images={images} files={[]} />
        {text && <div className="m-notice__words"><PersonMarkdown text={text} /></div>}
        {files.length > 0 && <p className="m-queued__note">{files.map((file) => file.name).join(', ')}</p>}
        {isUncertain(item) && <p className="m-queued__note">May have been delivered</p>}
      </AgentMessageRow>
    )
  })
  return (
    <div className="m-queued__agents">
      {rows.length === 1 ? rows : <AgentMessageGroup agents={items.map((item) => item.agent!)}>{rows}</AgentMessageGroup>}
      {items[0]!.heldAfterStop && state ? <p className="m-queued__note">{HELD_AFTER_STOP_LABEL}</p> : state}
    </div>
  )
}

/**
 * The thread's queued messages at the end of the conversation, as on the desktop: each one dimmed in the
 * place it will land, with its full text. The line under each bubble (always shown: a phone has no
 * hover) moves it up or down, sends it now, edits it in place or removes it; a long press opens the
 * same actions in a sheet. One quiet clock on the last line speaks for the group. What other agents sent waits above
 * them (`QueuedAgentMessages`). One whose files are still going up from this phone is a message on its way (`Outgoing`),
 * with its thumbnails and how far they are, until the computer lists it.
 */
export function QueuedMessages({ queue }: { queue: ThreadQueue }) {
  const { busyIds, hold, editDraft } = queue
  const items = queue.items.filter((item) => !item.agent)
  const fromAgents = queue.items.filter((item) => item.agent)
  const [menu, setMenu] = useState<QueuedMessage>()
  const press = useRef<ReturnType<typeof setTimeout>>()
  useEffect(() => () => clearTimeout(press.current), [])
  if (queue.items.length === 0) return null
  const movable = items.filter((item) => !isOptimisticQueueItem(item) && canReorderQueued(item))
  const firstHeld = queue.items.find((item) => !isOptimisticQueueItem(item) && item.state === 'pending')?.id
  const lastQueued = items.filter((item) => !item.tiles).at(-1)
  const menuIndex = menu ? movable.findIndex((item) => item.id === menu.id) : -1
  const openMenu = (item: QueuedMessage) => { if (!isOptimisticQueueItem(item) && editDraft?.itemId !== item.id) setMenu(item) }
  const sendLabelOf = (item: QueuedMessage) =>
    isUncertain(item) ? 'Send again' : item.intent === 'steer' ? 'Sent into the running reply' : hold !== null && item.id === firstHeld ? skipCompactionLabel(hold?.historyTokens) : 'Send now'
  // The state as one icon (rulebook §12): a clock, or a spinner while a compaction holds the queue.
  const state = (
    <span className="m-queued__state" data-held={hold ? '' : undefined} role="img" aria-label={hold ? 'Queued until compacting ends' : 'Queued'} title={hold ? 'Queued until compacting ends' : 'Queued'}>
      {hold ? <Loader2 size={14} className="m-speech-spin" aria-hidden="true" /> : <Clock size={14} aria-hidden="true" />}
    </span>
  )

  return (
    <section className="m-queued" aria-label="Queued messages">
      <QueuedAgentMessages items={fromAgents} queue={queue} sendLabel={sendLabelOf} state={items.length === 0 ? state : undefined} />
      {items.map((item) => {
        if (item.tiles)
          return <Outgoing key={item.clientRequestId ?? item.id} inLine message={{ id: item.clientRequestId ?? item.id, text: item.content, tiles: item.tiles, createdAt: item.enqueuedAt, state: 'sending' }} />
        const optimistic = isOptimisticQueueItem(item)
        const busy = optimistic || busyIds.has(item.id)
        const last = item === lastQueued
        const editing = editDraft?.itemId === item.id
        // A message sent with files names them in an `[Attached files: …]` line: shown as a count, not as text.
        const { text: sent, files } = withoutAttachedFiles(item.agentWords ?? item.content)
        const images = item.images ?? []
        const text = wordsBesideImages(sent, images)
        const at = movable.indexOf(item)
        const uncertain = isUncertain(item)
        // A pending steer item is the running reply's to take; it cannot be sent now.
        const fixed = item.intent === 'steer' && !uncertain
        // A steer that came before the reply's turn started: the phone moves it in once the reply runs.
        const readying = queue.steersWaiting?.has(item.id) ?? false
        const sendLabel = sendLabelOf(item)
        const label = last && !item.heldAfterStop && state
        return (
          // The same key as the phone's own copy had: the picture stays as the computer's takes its place.
          <div key={item.clientRequestId ?? item.id} className="m-queued__item" data-editing={editing || undefined} data-busy={busy || undefined}>
            {editing ? (
              <>
                <QueuedEditor queue={queue} item={item} />
                {label && <div className="m-queued__line m-queued__line--label">{label}</div>}
              </>
            ) : (
              <>
                <div
                  className={`m-tl-user__bubble m-queued__bubble${images.length > 0 ? ' m-tl-user__bubble--attached' : ''}`}
                  onContextMenu={(event) => { event.preventDefault(); openMenu(item) }}
                  onPointerDown={(event) => {
                    if (event.pointerType === 'mouse') return
                    clearTimeout(press.current)
                    press.current = setTimeout(() => openMenu(item), 500)
                  }}
                  onPointerUp={() => clearTimeout(press.current)}
                  onPointerCancel={() => clearTimeout(press.current)}
                  onPointerMove={() => clearTimeout(press.current)}
                >
                  {images.length > 0 && <SentAttachments messageId={item.id} queued images={images} files={[]} />}
                  {text && (images.length > 0 ? <div className="m-tl-user__text"><PersonMarkdown text={text} /></div> : <PersonMarkdown text={text} />)}
                  {files.length > 0 && (
                    <span className="m-queued__files" aria-label={`${files.length} ${files.length === 1 ? 'file' : 'files'}`}>
                      <Paperclip size={13} />{files.length}
                    </span>
                  )}
                </div>
                {uncertain && <p className="m-queued__note">May have been delivered</p>}
                {last && item.heldAfterStop && <p className="m-queued__note">{HELD_AFTER_STOP_LABEL}</p>}
                {readying && <p className="m-queued__note" role="status">Will steer when the thread starts</p>}
                <div className="m-queued__line">
                  {movable.length > 1 && at >= 0 && (
                    <>
                      <button type="button" className="m-queued__btn" aria-label="Move up" disabled={busy || at <= 0} onClick={() => queue.move(item.id, -1)}>
                        <ArrowUp size={16} />
                      </button>
                      <button type="button" className="m-queued__btn" aria-label="Move down" disabled={busy || at >= movable.length - 1} onClick={() => queue.move(item.id, 1)}>
                        <ArrowDown size={16} />
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    className={item.heldAfterStop ? 'm-queued__text-btn m-queued__text-btn--accent' : 'm-queued__btn m-queued__btn--accent'}
                    aria-label={sendLabel}
                    disabled={busy || fixed || readying}
                    onClick={() => queue.steer(item.id)}
                  >
                    {item.heldAfterStop ? 'Send now' : <ArrowTurnForward size={16} />}
                  </button>
                  {canEditQueued(item) && (
                    <button type="button" className="m-queued__btn" aria-label="Edit queued message" disabled={busy} onClick={() => queue.startEdit(item)}>
                      <Pencil size={16} />
                    </button>
                  )}
                  <button type="button" className="m-queued__btn" aria-label="Remove queued message" disabled={busy} onClick={() => queue.remove(item.id)}>
                    <Trash2 size={16} />
                  </button>
                  {label}
                </div>
              </>
            )}
          </div>
        )
      })}
      <QueueItemSheet
        item={menu}
        onClose={() => setMenu(undefined)}
        canSteer={!!menu && (menu.intent !== 'steer' || isUncertain(menu))}
        canEdit={!!menu && canEditQueued(menu)}
        isFirst={menuIndex <= 0}
        isLast={menuIndex < 0 || menuIndex === movable.length - 1}
        onSteer={(item) => queue.steer(item.id)}
        onEdit={(item) => queue.startEdit(item)}
        onMove={(item, delta) => queue.move(item.id, delta)}
        onRemove={(item) => queue.remove(item.id)}
      />
    </section>
  )
}
