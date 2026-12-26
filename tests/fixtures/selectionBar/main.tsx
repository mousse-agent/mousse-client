// The bar over the top while messages are selected, alone, with all six of its actions (a Group's or a bot chat's), for
// the layout test in tests/ui/selectionBarLayout.test.ts. `?count=12` selects twelve.
import { createRoot } from 'react-dom/client'
import '../../../src/ui/theme/tokens.css'
import '../../../src/ui/theme/app.css'
import { MessageSelectionBar, type MessageSelection } from '../../../src/ui/components/MessageSelection'

const count = Number(new URLSearchParams(location.search).get('count') ?? '1')
const ids = new Set(Array.from({ length: count }, (_, i) => `m${i}`))
const selection: MessageSelection = { ids, selecting: true, toggle: () => {}, clear: () => {}, pickText: () => {}, endText: () => {} }
const picked = count === 1 ? [{ id: 'm0', text: 'Ship it' }] : [...ids].map((id) => ({ id, text: id }))

createRoot(document.getElementById('root')!).render(
  <MessageSelectionBar selection={selection} picked={picked} onReply={() => {}} readAloud={() => ({ speechKey: 'k', text: 'Ship it' })} />,
)
