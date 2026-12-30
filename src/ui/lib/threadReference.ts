// Copy reference: a thread's link on the clipboard, from wherever the phone shows the thread. Pasted into a chat it
// points the agent at that thread (the desktop's Copy reference).
import { appComputerPins } from '../../connection/computerProofPort'
import { copyText } from '../timeline/actions'
import { showToast } from '../toast/toastStore'
import { threadLink } from './mousseLinks'

/** A thread by its computer, as this phone pairs with it, and its id there. */
export interface ThreadPlace {
  nodeId: string
  threadId: string
}

/**
 * The threads' references, one link per line, as the desktop's Copy reference writes them:
 * `mousse://thread/cmp_<computer>:<id>`, which means the same thread on every device. The id this phone pairs with a
 * computer by means nothing elsewhere, so a thread whose computer has not proved its computer id is named by its own
 * id alone, which opens in the chats of the computer that runs it.
 */
export function referenceText(threads: readonly ThreadPlace[], computerId: (nodeId: string) => string | undefined): string {
  return threads.flatMap(({ nodeId, threadId }) => {
    const computer = computerId(nodeId)
    return threadLink(computer ? `${computer}:${threadId}` : threadId)?.href ?? []
  }).join('\n')
}

/** Copies the threads' references and says so. */
export async function copyReferences(threads: readonly ThreadPlace[]): Promise<void> {
  const pins = appComputerPins()
  showToast(await copyText(referenceText(threads, (nodeId) => pins.computerOf(nodeId)))
    ? { key: 'copy', message: threads.length > 1 ? 'References copied' : 'Reference copied' }
    : { key: 'copy', tone: 'error', message: 'Could not copy' })
}
