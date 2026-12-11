import { useSyncExternalStore } from 'react'

/**
 * A thread's message with pictures, videos or files that this phone is sending: shown at the end of the thread at once,
 * with its real thumbnails in the tiles the sent message will have, until the thread shows the computer's copy. One
 * that was not sent stays, with Retry and Delete. Kept by thread (`<nodeId>.<threadId>`) in memory for this run of the
 * app, so leaving the thread and coming back still shows it.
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
  /** The person's messages the thread showed when it was sent: the first other one is its copy. */
  before: ReadonlySet<string>
  /** Sends it again, the same way. */
  retry?: () => void
}

/** How long a message the computer took waits for the thread to show it before it goes anyway. */
export const OUTGOING_SHOWN_WITHIN_MS = 30_000

const byScope = new Map<string, OutgoingMessage[]>()
const listeners = new Set<() => void>()
const NONE: OutgoingMessage[] = []
const timers = new Map<string, ReturnType<typeof setTimeout>>()

const changed = () => { for (const listener of [...listeners]) listener() }

function set(scope: string, next: OutgoingMessage[]): void {
  if (next.length) byScope.set(scope, next)
  else byScope.delete(scope)
  changed()
}

export function outgoingMessages(scope: string): readonly OutgoingMessage[] {
  return byScope.get(scope) ?? NONE
}

export function addOutgoing(scope: string, message: OutgoingMessage): void {
  set(scope, [...outgoingMessages(scope).filter((entry) => entry.id !== message.id), message])
}

export function updateOutgoing(scope: string, id: string, patch: Partial<Omit<OutgoingMessage, 'id'>>): void {
  const now = outgoingMessages(scope)
  const at = now.findIndex((entry) => entry.id === id)
  if (at < 0) return
  const entry = { ...now[at]!, ...patch }
  if (entry.state !== 'failed') delete entry.error
  set(scope, now.map((current, index) => (index === at ? entry : current)))
  clearTimeout(timers.get(id))
  timers.delete(id)
  // Taken by the computer: gone once the thread shows it, or after a while in any case.
  if (entry.state === 'sent') timers.set(id, setTimeout(() => removeOutgoing(scope, id), OUTGOING_SHOWN_WITHIN_MS))
}

export function removeOutgoing(scope: string, id: string): void {
  clearTimeout(timers.get(id))
  timers.delete(id)
  const now = outgoingMessages(scope)
  if (now.some((entry) => entry.id === id)) set(scope, now.filter((entry) => entry.id !== id))
}

/**
 * The messages the thread does not show yet: each one on its way or taken is matched with the first message of the
 * person's that was not there when it was sent, in order. A message not sent stays until Retry or Delete.
 */
export function unshownOutgoing(messages: readonly OutgoingMessage[], userIds: readonly string[]): readonly OutgoingMessage[] {
  if (!messages.length) return messages
  const claimed = new Set<string>()
  const shown = new Set<string>()
  for (const entry of messages) {
    if (entry.state === 'failed') continue
    const copy = userIds.find((id) => !entry.before.has(id) && !claimed.has(id))
    if (!copy) continue
    claimed.add(copy)
    shown.add(entry.id)
  }
  return shown.size ? messages.filter((entry) => !shown.has(entry.id)) : messages
}

/** Lets go of the messages the thread now shows (`unshownOutgoing`). */
export function settleOutgoing(scope: string, userIds: readonly string[]): void {
  const now = outgoingMessages(scope)
  const left = unshownOutgoing(now, userIds)
  if (left === now) return
  for (const entry of now) {
    if (left.includes(entry)) continue
    clearTimeout(timers.get(entry.id))
    timers.delete(entry.id)
  }
  set(scope, [...left])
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
  byScope.clear()
}
