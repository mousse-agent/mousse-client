// A new thread's first message, once the computer has made the thread (NewThreadScreen). The thread opens at once with
// the message at its end and "Starting…" under it (`outgoingMessages.ts`, StartingLine.tsx) while the message goes, so
// nothing waits on the New thread screen for the computer. The message is the first in the thread's line, so what is
// written after it goes after it. Not sent, it stays in the thread with why, Retry and Delete.
import type { ComputerStore } from '../../connection/computerStore'
import type { SendOptions, SentTile } from '../../connection/types'
import { markNewThreadTrace, type NewThreadTrace } from '../../perf/newThread'
import { handoverOf, returnToComposer } from './composerPrefs'
import { sendOutgoing } from './outgoingMessages'

export interface FirstMessage {
  store: ComputerStore
  threadId: string
  text: string
  options: Pick<SendOptions, 'mode' | 'images'>
  trace?: NewThreadTrace
  /** Ends with what the computer lets this phone do as the thread was asked for. */
  signal?: AbortSignal
  /** `handoverOf` the computer's message boxes as the words were taken: the phone changed hands since if it moved. */
  handover?: number
}

/** The tiles of a message's pictures, as the sent message will show them. */
export function pictureTiles(images: SendOptions['images']): SentTile[] {
  return (images ?? []).map((image) => ({ kind: 'picture', name: image.name, src: `data:${image.mimeType};base64,${image.data}` }))
}

/**
 * Shows the first message in the new thread and sends it. Returns at once: the thread's screen shows how it goes. Once
 * `signal` ends it is not sent any more, and its words are the thread's draft.
 */
export function startFirstMessage({ store, threadId, text, options, trace, signal, handover }: FirstMessage): void {
  const scope = `${store.view().nodeId}.${threadId}`
  // The words go back to the thread's draft, unless the phone changed hands meanwhile: they were the last person's.
  if (signal?.aborted) return handover === undefined || handoverOf(scope) === handover ? returnToComposer(scope, text) : undefined
  void sendOutgoing({
    scope,
    store,
    signal,
    message: { id: crypto.randomUUID(), text, tiles: pictureTiles(options.images), first: true },
    send: (own) => store.sendToThread(threadId, text, {
      ...options,
      ...own,
      accepted: (receipt) => {
        if (trace) markNewThreadTrace(trace, 'sent')
        own.accepted?.(receipt)
      },
    }, 'send'),
  })
}
