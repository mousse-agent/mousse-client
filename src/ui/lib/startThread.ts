// A new thread's first message, once the computer has made the thread (NewThreadScreen). The thread opens at once with
// the message at its end and "Starting…" under it (`outgoingMessages.ts`, StartingLine.tsx) while the model and access
// picked for it are set and the message goes, so nothing waits on the New thread screen for the computer. The message
// keeps one key on every attempt and is tried again quietly while the link drops (`sendQuietly`, docs/connection.md).
// Not sent, it stays in the thread with why, Retry and Delete.
import type { ComputerSession, ModelChoice, PermissionMode, SendOptions } from '../../connection/types'
import { markNewThreadTrace, type NewThreadTrace } from '../../perf/newThread'
import { addOutgoing, removeOutgoing, settleOutgoing, threadRows, updateOutgoing, type OutgoingTile } from './outgoingMessages'
import { plainErrorMessage } from './plainError'
import { sendQuietly } from './sendQuietly'

/** The computer's link as a message tried again needs it: the session open now, and a hold that keeps it reconnecting. */
export interface StartLink {
  open(): Promise<ComputerSession>
  keep(): () => void
}

export interface FirstMessage {
  session: ComputerSession
  link: StartLink
  threadId: string
  text: string
  options: Pick<SendOptions, 'mode' | 'images'>
  /** The model and access picked on the screen, set on the thread before its first message goes. */
  model?: ModelChoice
  access?: PermissionMode
  trace?: NewThreadTrace
}

/** The tiles of a first message's pictures, as the sent message will show them. */
export function pictureTiles(images: SendOptions['images']): OutgoingTile[] {
  return (images ?? []).map((image) => ({ kind: 'picture', name: image.name, src: `data:${image.mimeType};base64,${image.data}` }))
}

/**
 * Shows the first message in the new thread (`scope` `<nodeId>.<threadId>`) and sends it, after the model and access
 * picked for the thread. Returns at once: the thread's screen shows how it goes.
 */
export function startFirstMessage(first: FirstMessage): void {
  const { session, link, threadId, text, options, model, access, trace } = first
  const scope = `${session.nodeId}.${threadId}`
  // The message's key on every attempt, and its id in the thread until the computer's copy takes its place.
  const id = crypto.randomUUID()
  // The person took it back while it waited for the link.
  const stop = new AbortController()
  const takeBack = () => {
    stop.abort()
    removeOutgoing(scope, id)
  }
  addOutgoing(scope, { id, text, tiles: pictureTiles(options.images), createdAt: Date.now(), state: 'sending', first: true, takeBack })
  let settingsDone = !model && !access
  const go = async (): Promise<void> => {
    updateOutgoing(scope, id, { state: 'sending' })
    let failure: unknown
    const release = link.keep()
    let sent = false
    try {
      sent = await sendQuietly<ComputerSession>(async (_first, current) => {
        // A try after a drop goes through the session open now: the one the screen started with may have closed.
        const target = current ?? session
        failure = undefined
        try {
          if (!settingsDone) {
            // The thread's model and access are set together, before its first turn starts.
            await Promise.all([
              model ? target.setThreadModel(threadId, model) : undefined,
              access ? target.setThreadPermissionMode(threadId, access) : undefined,
            ])
            settingsDone = true
            if (trace) markNewThreadTrace(trace, 'settings')
          }
          await target.send(threadId, text, {
            ...options,
            clientRequestId: id,
            signal: stop.signal,
            accepted: (receipt) => {
              if (trace) markNewThreadTrace(trace, 'sent')
              if (receipt.runId) updateOutgoing(scope, id, { runId: receipt.runId })
            },
          })
          return true
        } catch (cause) {
          failure = cause
          return { failure: cause }
        }
      }, {
        signal: stop.signal,
        gate: () => link.open().catch((cause: unknown) => {
          failure = cause
          throw cause
        }),
      })
    } finally {
      release()
    }
    if (stop.signal.aborted) return
    if (sent) {
      updateOutgoing(scope, id, { state: 'sent' })
      settleOutgoing(scope, threadRows(scope)?.() ?? [])
      return
    }
    updateOutgoing(scope, id, { state: 'failed', error: plainErrorMessage(failure), retry: () => void go() })
  }
  void go()
}
