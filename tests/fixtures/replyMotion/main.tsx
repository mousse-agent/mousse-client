// A thread the test sends to and writes the reply of (`window.thread`), for replyMotionLayout.test.ts.
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { ChatItem } from '../../../src/connection/types'
import { useFollowEnd } from '../../../src/ui/hooks/useFollowEnd'
import { THREAD_BUBBLES, useSentPop } from '../../../src/ui/hooks/useSentPop'
import { risingWay } from '../../../src/ui/lib/endGlide'
import { RiseContext } from '../../../src/ui/timeline/ReplyText'
import { Timeline } from '../../../src/ui/timeline/Timeline'
import '../../../src/ui/theme/tokens.css'
import '../../../src/ui/theme/app.css'
import '../../../src/ui/theme/timeline.css'

const at = Date.parse('2027-01-01T10:00:00Z')
const turn = (n: number): ChatItem[] => [
  { id: `q${n}`, role: 'user', kind: 'message', text: `Question ${n}`, createdAt: at + n * 60_000, status: 'done', turnId: `run-${n}` },
  { id: `a${n}`, role: 'assistant', kind: 'message', text: `Answer ${n}. `.repeat(20), createdAt: at + n * 60_000 + 1000, status: 'done', turnId: `run-${n}` },
]
const before = Array.from({ length: 6 }, (_, n) => turn(n)).flat()

declare global {
  interface Window { thread: { show(added: ChatItem[], running: boolean): void } }
}

function Page() {
  // `?sending`: it opens with a message that is on its way.
  const [{ added, running }, set] = useState<{ added: ChatItem[]; running: boolean }>({ added: new URLSearchParams(location.search).has('sending') ? [{ id: 'pending:send:old', role: 'user', kind: 'message', text: 'On its way', createdAt: Date.now(), status: 'done' }] : [], running: false })
  window.thread = { show: (items, runs) => set({ added: items, running: runs }) }
  const scroller = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const { land, glide } = useFollowEnd(scroller, content)
  const rise = useCallback((speed: number) => glide(risingWay(speed)), [glide])
  const items = useMemo(() => [...before, ...added], [added])
  useSentPop(content, useMemo(() => added.filter(({ id }) => id.startsWith('pending:')).map(({ id, createdAt }) => ({ id, at: createdAt })), [added]), THREAD_BUBBLES, glide)
  useLayoutEffect(land, [items, land])
  return (
    <div ref={scroller} className="m-thread__scroll" style={{ height: 700, overflowY: 'auto', overflowAnchor: 'none', scrollPaddingTop: 80 }}>
      <div ref={content} className="m-transcript">
        <RiseContext.Provider value={rise}>
          <Timeline items={items} display={{ questions: [], phase: running ? 'streaming' : 'idle' }} active={running} selectionKey="t1" />
        </RiseContext.Provider>
      </div>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<Page />)
