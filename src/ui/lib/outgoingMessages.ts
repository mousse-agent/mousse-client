import type { ChatItem, ComputerSession, SendOptions } from '../../connection/types'
import { useSyncExternalStore } from 'react'
import { handoverOf, returnToComposer } from './composerPrefs'

/**
 * A thread's message with pictures, videos or files that this phone is sending, or a new thread's first message: shown
 * at the end of the thread at once, with its real thumbnails in the tiles the sent message will have, until the thread
 * shows the computer's copy. One that was not sent stays, with Retry and Delete. Kept by thread (`<nodeId>.<threadId>`)
 * in memory for this run of the app, so leaving the thread and coming back still shows it.
 */
export interface OutgoingTile {
  kind: 'picture' | 'video' | 'file'
  name: string
  /** A picture's thumbnail or a video's poster frame. */
  src?: string
  durationMs?: number
  size?: number
}

export interface OutgoingMessage {
  id: string
  text: string
  tiles: OutgoingTile[]
  createdAt: number
  /** Going up now (`percent` once known), handed over and waiting for the thread to show it, or not sent (`error`). */
  state: 'sending' | 'sent' | 'failed'
  percent?: number
  error?: string
  /**
   * The thread's last row when it was sent: its copy is a message of the person's after it. Older history loaded
   * meanwhile goes before it, so it is never taken for the copy.
   */
  after?: string
  /** The run the computer started for it, once it says: the person's message of that run is its copy. */
  runId?: string
  /**
   * The first message of a thread this phone just made (New thread): the thread had no rows, so the person's first
   * message in it is its copy, whatever run the computer gives it.
   */
  first?: boolean
  /** It failed once, so no message box holds its words any more. */
  failed?: boolean
  /** Sends it again, the same way. */
  retry?: () => void
  /** Takes it back while it waits for the link: it is not sent any more. */
  takeBack?: () => void
}

/** Sends a thread's message: the thread's own send of the screen open now. */
export type ThreadSend = (text: string, options: SendOptions, handled: (cause: unknown) => boolean) => Promise<boolean>
const senders = new Map<string, { session: ComputerSession; send: ThreadSend }>()

/**
 * The thread's send as it is now, by thread: Retry reads it when pressed, so a message goes through the link open
 * then, not the one it was first sent on (the connection may have opened a new one, or the thread's screen opened again).
 */
export function setThreadSender(scope: string, session: ComputerSession, send: ThreadSend): () => void {
  const entry = { session, send }
  senders.set(scope, entry)
  return () => { if (senders.get(scope) === entry) senders.delete(scope) }
}

export function threadSender(scope: string, session: ComputerSession): ThreadSend | undefined {
  const entry = senders.get(scope)
  return entry?.session === session ? entry.send : undefined
}

const rowReaders = new Map<string, () => readonly ChatItem[]>()

/** The rows the thread's open screen shows now, by thread: what a Retry's answer is matched against. */
export function setThreadRows(scope: string, read: (() => readonly ChatItem[]) | undefined): void {
  if (read) rowReaders.set(scope, read)
  else rowReaders.delete(scope)
}

export function threadRows(scope: string): (() => readonly ChatItem[]) | undefined {
  return rowReaders.get(scope)
}

/** How long a message the computer took waits for the thread to show it before it goes anyway. */
export const OUTGOING_SHOWN_WITHIN_MS = 30_000
/**
 * The same for a new thread's first message: the computer shows it only once the thread is set up (its worktree made,
 * which can take a while on a large project), and until then it is all the thread has.
 */
export const FIRST_SHOWN_WITHIN_MS = 10 * 60_000

const byScope = new Map<string, OutgoingMessage[]>()
const listeners = new Set<() => void>()
const NONE: OutgoingMessage[] = []
const timers = new Map<string, ReturnType<typeof setTimeout>>()
const removeGrantListeners = new Map<string, () => void>()

const changed = () => { for (const listener of [...listeners]) listener() }

function set(scope: string, next: OutgoingMessage[]): void {
  if (next.length) byScope.set(scope, next)
  else byScope.delete(scope)
  changed()
}

export function outgoingMessages(scope: string): readonly OutgoingMessage[] {
  return byScope.get(scope) ?? NONE
}

export function addOutgoing(scope: string, message: OutgoingMessage, signal?: AbortSignal): void {
  if (signal?.aborted) return
  if (signal) {
    // One no message box holds goes back to the thread's draft, which waits until this phone may write there again,
    // unless the phone changed hands meanwhile: then the words were the last person's.
    const handover = handoverOf(scope)
    const discard = () => {
      const now = outgoingMessages(scope).find((entry) => entry.id === message.id)
      removeOutgoing(scope, message.id)
      if (now && now.state !== 'sent' && (now.first || now.failed) && handoverOf(scope) === handover) returnToComposer(scope, now.text, now.state === 'sending')
    }
    signal.addEventListener('abort', discard, { once: true })
    removeGrantListeners.set(message.id, () => signal.removeEventListener('abort', discard))
  }
  set(scope, [...outgoingMessages(scope).filter((entry) => entry.id !== message.id), message])
}

export function updateOutgoing(scope: string, id: string, patch: Partial<Omit<OutgoingMessage, 'id'>>): void {
  const now = outgoingMessages(scope)
  const at = now.findIndex((entry) => entry.id === id)
  if (at < 0) return
  const entry = { ...now[at]!, ...patch, ...(patch.state === 'failed' ? { failed: true } : {}) }
  if (entry.state !== 'failed') delete entry.error
  set(scope, now.map((current, index) => (index === at ? entry : current)))
  clearTimeout(timers.get(id))
  timers.delete(id)
  // Taken by the computer: gone once the thread shows it, or after a while in any case.
  if (entry.state === 'sent') timers.set(id, setTimeout(() => removeOutgoing(scope, id), entry.first ? FIRST_SHOWN_WITHIN_MS : OUTGOING_SHOWN_WITHIN_MS))
}

export function removeOutgoing(scope: string, id: string): void {
  releaseOutgoing(id)
  const now = outgoingMessages(scope)
  if (now.some((entry) => entry.id === id)) set(scope, now.filter((entry) => entry.id !== id))
}

function releaseOutgoing(id: string): void {
  clearTimeout(timers.get(id))
  timers.delete(id)
  removeGrantListeners.get(id)?.()
  removeGrantListeners.delete(id)
}

/** A row of the thread, as far as finding a message's copy goes. */
export interface ThreadRow {
  id: string
  role: string
  turnId?: string
  /** Another thread's agent wrote it, not the person. */
  agent?: unknown
  /** What it carries: only a message with pictures or files can be a copy of one sent with them. */
  images?: readonly unknown[]
  files?: readonly unknown[]
}

const carries = (row: ThreadRow) => !!(row.images?.length || row.files?.length)

/**
 * The messages the thread does not show yet. A message is shown once the thread has its copy: the person's message of
 * the run the computer started for it, or, before the computer says which, the first message of the person's after the
 * row that was last when it was sent. Each copy is taken once, in order. A message not sent stays until Retry or Delete.
 */
export function unshownOutgoing(messages: readonly OutgoingMessage[], rows: readonly ThreadRow[]): readonly OutgoingMessage[] {
  if (!messages.length) return messages
  const claimed = new Set<string>()
  const shown = new Set<string>()
  for (const entry of messages) {
    if (entry.state === 'failed') continue
    const start = entry.after === undefined ? 0 : rows.findIndex((row) => row.id === entry.after) + 1
    const copy = entry.first
      ? rows.find((row) => row.role === 'user' && !row.agent && !claimed.has(row.id))
      : entry.runId
      ? rows.find((row) => row.role === 'user' && !row.agent && row.turnId === entry.runId && !claimed.has(row.id))
      // Sent before the thread showed any row (it was still loading), or its last row is gone from the window: history
      // arriving now could be taken for it, so only the run can tell its copy. Taken without one, it goes in a while.
      // Still going up, only its own run tells its copy, never another message that arrived meanwhile. Once its files
      // are all on the computer (or it took it), its copy may show before the answer: it is found by its place then, and
      // only hidden until the answer (`settleOutgoing`), so a refusal still shows it again with why.
      : (entry.state !== 'sent' && entry.percent !== 100) || entry.after === undefined || start === 0
        ? undefined
        : rows.slice(start).find((row) => row.role === 'user' && !row.agent && carries(row) && !claimed.has(row.id))
    if (!copy) continue
    claimed.add(copy.id)
    shown.add(entry.id)
  }
  return shown.size ? messages.filter((entry) => !shown.has(entry.id)) : messages
}

/**
 * Lets go of the messages the thread now shows. One still going up goes only when its own run's copy shows; one found
 * by its place alone is only hidden (`unshownOutgoing`) until the computer has taken it, so a failure after that still
 * shows it again with why and Retry.
 */
export function settleOutgoing(scope: string, rows: readonly ThreadRow[]): void {
  const now = outgoingMessages(scope)
  const left = unshownOutgoing(now, rows)
  if (left === now) return
  const gone = now.filter((entry) => !left.includes(entry) && (entry.state === 'sent' || entry.runId !== undefined))
  if (!gone.length) return
  for (const entry of gone) releaseOutgoing(entry.id)
  set(scope, now.filter((entry) => !gone.includes(entry)))
}

export function useOutgoingMessages(scope: string): readonly OutgoingMessage[] {
  return useSyncExternalStore(
    (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    () => outgoingMessages(scope),
  )
}

/** Forgets everything; tests start clean. */
export function resetOutgoing(): void {
  for (const timer of timers.values()) clearTimeout(timer)
  timers.clear()
  for (const remove of removeGrantListeners.values()) remove()
  removeGrantListeners.clear()
  byScope.clear()
}
