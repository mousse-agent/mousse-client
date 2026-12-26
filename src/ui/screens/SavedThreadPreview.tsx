import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from 'react'
import type { ChatItem, MousseConnection, ThreadDisplayState } from '../../connection/types'
import { markThreadOpen } from '../../perf/threadOpen'
import { useFollowEnd } from '../hooks/useFollowEnd'
import { useKeptPlace, type ReadingPlace } from '../lib/readingPlace'
import { Timeline } from '../timeline/Timeline'
import { Spinner } from '../components/primitives'

const NO_DISPLAY: ThreadDisplayState = { questions: [] }

/**
 * The saved copy of a thread, read from the phone: undefined while it is being read or when there is none. A copy
 * held in memory is there on the first render, so the thread draws on the first frame.
 */
export function useSavedThread(connection: MousseConnection, nodeId: string, threadId: string, wanted: boolean): ChatItem[] | undefined {
  const saved = useMemo(() => (wanted ? connection.savedThread?.(nodeId, threadId) : undefined), [connection, nodeId, threadId, wanted])
  const [read, setRead] = useState<{ source: Promise<ChatItem[] | undefined>; items?: ChatItem[] }>()
  useEffect(() => {
    if (!saved || Array.isArray(saved)) return undefined
    let live = true
    void saved.then((items) => { if (live) setRead({ source: saved, items }) })
    return () => { live = false }
  }, [saved])
  if (Array.isArray(saved)) return saved
  return saved && read?.source === saved ? read.items : undefined
}

/**
 * A thread's saved copy, read-only, while its computer connects; the live thread replaces it in place. It opens on the
 * end and stays there while the turns near it are drawn at their real heights, until the reader moves. The live thread
 * then goes on where they are (`place`). `below`: what the person sent that still waits on this phone.
 */
export function SavedThreadPreview({ threadId, items, computerName, connecting = true, place, below }: { threadId: string; items: ChatItem[]; computerName: string; connecting?: boolean; place?: MutableRefObject<ReadingPlace | undefined>; below?: ReactNode }) {
  const scroller = useRef<HTMLDivElement>(null)
  const transcript = useRef<HTMLDivElement>(null)
  const { following, land, toEnd } = useFollowEnd(scroller, transcript)
  useKeptPlace(place, scroller, threadId, following)
  // Another thread's copy (a wide screen keeps this view) opens on its end too, wherever the last one was read.
  useLayoutEffect(() => {
    markThreadOpen(threadId, 'saved', 'saved')
    toEnd()
    requestAnimationFrame(() => markThreadOpen(threadId, 'paint'))
  }, [threadId, toEnd])
  useLayoutEffect(() => { land() }, [items, land])
  return (
    <div className="m-thread m-thread--timeline" data-saved-copy="">
      <div ref={scroller} className="m-thread__scroll" data-overscroll="">
        <div ref={transcript} className="m-transcript" role="log">
          <Timeline items={items} display={NO_DISPLAY} active={false} selectionKey={threadId} />
          {below}
        </div>
      </div>
      {connecting && <div className="m-thread__composer">
        <div className="m-loading" role="status"><Spinner label={`Connecting to ${computerName}`} /><span>Connecting to {computerName}…</span></div>
      </div>}
    </div>
  )
}
