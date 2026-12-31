// The bar in the message box's place while a message is held (MessageDock.tsx), over a plain message box in a thread's
// composer area, for the layout test in tests/ui/messageDockLayout.test.ts. `?count=3` selects three, `?reacts` gives
// the message a reaction to pick, and `?idle` starts with none held.
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import '../../../src/ui/theme/tokens.css'
import '../../../src/ui/theme/app.css'
import '../../../src/ui/theme/timeline.css'
import { MessageDock } from '../../../src/ui/components/MessageDock'
import type { MessageSelection } from '../../../src/ui/components/MessageSelection'

const query = new URLSearchParams(location.search)
const count = Number(query.get('count') ?? '1')
const all = new Set(Array.from({ length: count }, (_, i) => `m${i}`))
const none: ReadonlySet<string> = new Set()

function Page() {
  const [ids, setIds] = useState<ReadonlySet<string>>(all)
  const [text, setText] = useState('')
  const [clear] = useState(() => () => setIds(none))
  const [endText] = useState(() => () => {})
  const selection: MessageSelection = { ids, selecting: ids.size > 0, toggle: () => {}, only: () => {}, clear, pickText: () => {}, endText }
  const picked = [...ids].map((id) => ({ id, text: 'Ship it' }))
  return (
    <div className="m-thread" style={{ height: '100dvh', display: 'flex', flexDirection: 'column' }}>
      <div className="m-thread__scroll" style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
        <button type="button" onClick={() => setIds(all)}>Hold</button>
        <div style={{ height: 900 }} />
        <p id="held" className={`m-msg-selectable${ids.size ? ' is-selected' : ''}`} style={{ margin: 0, height: 40 }}>Ship it</p>
        <div style={{ height: 900 }} />
      </div>
      <div className="m-thread__composer">
        <div className="m-composer-wrap">
          <div className="m-composer m-composer--inline"><div className="m-composer__field"><div className="m-composer__row">
            <textarea className="m-composer__input" rows={1} aria-label="Message" value={text} onChange={(event) => setText(event.target.value)} />
          </div></div></div>
        </div>
        <MessageDock selection={selection} picked={picked} onReply={() => {}} readAloud={() => ({ speechKey: 'k', text: 'Ship it' })}
          {...(query.has('reacts') ? { reactionOn: () => ({ mine: '🔥', react: () => {} }) } : {})} />
      </div>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<Page />)
