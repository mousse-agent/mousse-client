// What pressing Send in a thread's composer does with some words, for the thread's quick actions (ActionsPanel.tsx): a
// "Send here" action's message goes exactly as if it were typed there and sent. It is sent, queued behind a running
// reply or waiting messages, or steered into the reply, as the composer's send mode says, and waits for an approval the
// same way. The thread's composer offers it while it is on screen (ThreadComposer.tsx), under the thread's panels too.

/** Sends `text` as the composer would; false when it did not go (the thread shows why). */
export type ComposerSend = (text: string) => Promise<boolean>

const senders = new Map<string, ComposerSend>()
const keyOf = (nodeId: string, threadId: string) => `${nodeId}\u0000${threadId}`

/** Offers the thread's composer send while the composer is on screen; returns how to take it back. */
export function offerComposerSend(nodeId: string, threadId: string, send: ComposerSend): () => void {
  const key = keyOf(nodeId, threadId)
  senders.set(key, send)
  return () => {
    if (senders.get(key) === send) senders.delete(key)
  }
}

/** The thread's composer send, while its composer is on screen. */
export function composerSend(nodeId: string, threadId: string): ComposerSend | undefined {
  return senders.get(keyOf(nodeId, threadId))
}
