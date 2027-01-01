// A conversation that follows its end, with a fold in each message, for glideFoldLayout.test.ts. `?tall`: folds taller than the view.
// `?short`: few messages, which fill the view only with a fold open.
// Each fold ends with one of its own.
import { useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { GlideFold } from '../../../src/ui/components/GlideFold'
import { useFollowEnd } from '../../../src/ui/hooks/useFollowEnd'
import '../../../src/ui/theme/tokens.css'
import '../../../src/ui/theme/app.css'

const MESSAGES = new URLSearchParams(location.search).has('short') ? 8 : 12
const ROWS = new URLSearchParams(location.search).has('tall') ? 40 : 4

function Inner() {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" className="inner" aria-expanded={open} onClick={() => setOpen(!open)}>Steps</button>
      <GlideFold open={open}><div className="step" style={{ height: 120 }}>Step</div></GlideFold>
      <div className="last" style={{ height: 30 }}>Last</div>
    </>
  )
}

function Message({ index }: { index: number }) {
  const [open, setOpen] = useState(false)
  return (
    <article>
      <p>Message {index}</p>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>Reminders</button>
      <GlideFold open={open}>
        {Array.from({ length: ROWS }, (_, row) => <div key={row} className="row" style={{ height: 48 }}>Row {row}</div>)}
        <Inner />
      </GlideFold>
      <time style={{ display: 'block' }}>9:0{index % 10}</time>
    </article>
  )
}

function Page() {
  const scroller = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  useFollowEnd(scroller, content)
  return (
    <div ref={scroller} className="m-thread__scroll" style={{ height: 700, overflowY: 'auto', overflowAnchor: 'none', scrollPaddingTop: 80 }}>
      <div ref={content}>{Array.from({ length: MESSAGES }, (_, index) => <Message key={index} index={index} />)}</div>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<Page />)
