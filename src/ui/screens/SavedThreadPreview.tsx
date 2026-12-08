import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ChatItem, MousseConnection, ThreadDisplayState } from '../../connection/types'
import { markThreadOpen } from '../../perf/threadOpen'
import { Timeline } from '../timeline/Timeline'
import { Spinner } from '../components/primitives'

const NO_DISPLAY: ThreadDisplayState = { questions: [] }

/**
 * The saved copy of a thread, read from the phone: undefined while it is being read or when there is none. A copy
 * held in memory is there on the first render, so the thread draws on the first frame.
 */
export function useSavedThread(connection: MousseConnection, nodeId: string, threadId: string, wanted: boolean): ChatItem[] | undefined {
  const key = `${nodeId}\n${threadId}`
  const saved = useMemo(() => (wanted ? connection.savedThread?.(nodeId, threadId) : undefined), [connection, nodeId, threadId, wanted])
  const [read, setRead] = useState<{ key: string; items?: ChatItem[] }>({ key })
  useEffect(() => {
    if (!saved || Array.isArray(saved)) return undefined
    let live = true
    void saved.then((items) => { if (live) setRead({ key, ...(items ? { items } : {}) }) })
    return () => { live = false }
  }, [saved, key])
  if (Array.isArray(saved)) return saved
  return read.key === key ? read.items : undefined
}

/** A thread's saved copy, read-only, while its computer connects; the live thread replaces it in place. */
export function SavedThreadPreview({ threadId, items, computerName }: { threadId: string; items: ChatItem[]; computerName: string }) {
  const scroller = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    markThreadOpen(threadId, 'saved', 'saved')
    const element = scroller.current
    if (element) element.scrollTop = element.scrollHeight
    requestAnimationFrame(() => markThreadOpen(threadId, 'paint'))
  }, [threadId])
  return (
    <div className="m-thread m-thread--timeline" data-saved-copy="">
      <div ref={scroller} className="m-thread__scroll" data-overscroll="">
        <div className="m-transcript" role="log">
          <Timeline items={items} display={NO_DISPLAY} active={false} selectionKey={threadId} />
        </div>
      </div>
      <div className="m-thread__composer">
        <div className="m-loading" role="status"><Spinner label={`Connecting to ${computerName}`} /><span>Connecting to {computerName}…</span></div>
      </div>
    </div>
  )
}
