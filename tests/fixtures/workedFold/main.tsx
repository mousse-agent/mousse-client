// A thread whose finished turns fold their work away, for workedFoldLayout.test.ts. `?tall`: work taller than the view.
import { useRef } from 'react'
import { createRoot } from 'react-dom/client'
import type { ChatItem } from '../../../src/connection/types'
import { useFollowEnd } from '../../../src/ui/hooks/useFollowEnd'
import { Timeline } from '../../../src/ui/timeline/Timeline'
import '../../../src/ui/theme/tokens.css'
import '../../../src/ui/theme/app.css'
import '../../../src/ui/theme/timeline.css'

const SAID = new URLSearchParams(location.search).has('tall') ? 30 : 2
const at = Date.parse('2027-01-01T10:00:00Z')

const items = Array.from({ length: 5 }, (_, turn): ChatItem[] => {
  const turnId = `run-${turn}`
  const from = at + turn * 600_000
  return [
    { id: `q${turn}`, role: 'user', kind: 'message', text: `Question ${turn}`, createdAt: from, status: 'done', turnId },
    ...Array.from({ length: SAID }, (_, index): ChatItem[] => [
      { id: `s${turn}-${index}`, role: 'assistant', kind: 'message', text: `Step ${index} of the work.`, createdAt: from + 1000 + index * 2000, status: 'done', turnId },
      { id: `c${turn}-${index}`, role: 'tool', kind: 'tool', text: '', createdAt: from + 2000 + index * 2000, status: 'done', turnId, tool: { name: 'Bash', title: '', summary: '', details: [], input: { command: `npm run step-${index}` }, output: 'ok' } },
    ]).flat(),
    { id: `a${turn}`, role: 'assistant', kind: 'message', text: `Answer ${turn}.`, createdAt: from + 300_000, status: 'done', turnId },
  ]
}).flat()

function Page() {
  const scroller = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  useFollowEnd(scroller, content)
  return (
    <div ref={scroller} className="m-thread__scroll" style={{ height: 700, overflowY: 'auto', overflowAnchor: 'none', scrollPaddingTop: 80 }}>
      <div ref={content}><Timeline items={items} display={{ questions: [], phase: 'idle' }} active={false} /></div>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<Page />)
