import { useCallback } from 'react'
import type { ComputerView } from '../../connection/computerStore'
import type { ListThread } from '../../connection/types'
import { useConnectionContext } from '../hooks/connection'
import { copyReferences } from '../lib/threadReference'
import { splitKey } from './model'
import type { RowComputer } from './Sidebar'
import { ThreadOptionsSheet, type ThreadOptionsResult, type ThreadOptionsSheetProps } from './ThreadOptionsSheet'

/**
 * The options of a thread in the merged list (`threadKey` is its merged key): the sheet acts on the computer that
 * runs the thread. While that computer cannot be reached, pin, archive and rename wait on the phone (`threadChanges.ts`)
 * and the others are off, with the reason.
 */
export function ThreadOptionsHost({ threadKey, renaming, views, computerOf, showComputer, onResult, onClose, onSelect, onArchive }: {
  threadKey?: string
  /** Opens on the rename box alone. */
  renaming?: boolean
  views: ReadonlyMap<string, ComputerView>
  computerOf(key: string): RowComputer | undefined
  showComputer: boolean
  onResult(result: ThreadOptionsResult | { error: string }): void
  onClose(): void
  /** Starts selecting threads with this one picked (the row's options name it for screen readers). */
  onSelect?(thread: ListThread): void
  /** Archives or unarchives the thread (by its merged key), asking first where that would stop it. */
  onArchive(thread: ListThread): void
}) {
  const { computer } = useConnectionContext()
  const key = threadKey ? splitKey(threadKey) : undefined
  const view = key ? views.get(key.nodeId) : undefined
  const thread = key ? view?.lists?.threads.find((entry) => entry.id === key.id) : undefined
  const where = threadKey ? computerOf(threadKey) : undefined
  const name = where?.name ?? 'the computer'
  const session = view?.link === 'open' ? view.session : undefined
  const unavailable = where?.offline
    ? `${name} is offline. Pin, archive and rename go through when it is back.`
    : !session ? `Connecting to ${name}…` : undefined
  const nodeId = key?.nodeId
  const showLocally = useCallback(
    (threadId: string, patch: Partial<Omit<ListThread, 'id'>>) => (nodeId ? computer(nodeId).updateThread(threadId, patch) : () => undefined),
    [computer, nodeId],
  )
  const onChange = useCallback<ThreadOptionsSheetProps['onChange']>(
    (threadId, field, value) => (nodeId ? computer(nodeId).threadChanges.change(threadId, field, value) : Promise.resolve()),
    [computer, nodeId],
  )
  return (
    <ThreadOptionsSheet
      {...(thread ? { thread } : {})}
      {...(renaming ? { renaming } : {})}
      computerName={name}
      showComputer={showComputer}
      {...(session?.threadMenu ? { actions: session.threadMenu } : {})}
      {...(unavailable ? { unavailable } : {})}
      showLocally={showLocally}
      onChange={onChange}
      onResult={onResult}
      onClose={onClose}
      {...(onSelect && thread && threadKey ? { onSelect: () => onSelect({ ...thread, id: threadKey }) } : {})}
      onArchive={() => { if (thread && threadKey) onArchive({ ...thread, id: threadKey }) }}
      onCopyReference={() => { if (key) void copyReferences([{ nodeId: key.nodeId, threadId: key.id }]) }}
    />
  )
}
