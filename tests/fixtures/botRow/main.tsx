// Bot rows with their computers (Sidebar.tsx `BotRow`), for the layout test in tests/ui/botRowLayout.test.ts: long
// names, an unread count, a computer that can't be reached, and an open row. `?light` draws the light theme, `?faces`
// the rows' round faces alone: each character in each state, bare and in the widest accessories.
import { createRoot } from 'react-dom/client'
import '../../../src/ui/theme/tokens.css'
import '../../../src/ui/theme/app.css'
import type { ListBot } from '../../../src/connection/bots'
import { BOT_FACE_STATES } from '../../../src/ui/bots/face/BotFace'
import { LazyBotFace } from '../../../src/ui/bots/face/LazyBotFace'
import { Sidebar, type RowComputer } from '../../../src/ui/sidebar/Sidebar'

document.documentElement.dataset.theme = new URLSearchParams(location.search).has('light') ? 'light' : 'dark'

const reply = 'The backup finished without a problem, and the old copies are gone from the shelf.'
const bot = (id: string, extra: Partial<ListBot> = {}): ListBot => ({ id, name: id, description: '', look: { colour: 'teal', accessory: 'none' }, state: 'idle', stateText: '', unread: 0, createdAt: '2026-01-02T08:00:00Z', last: { text: reply, at: '2026-01-02T08:00:00Z', author: 'bot' }, lastReply: reply, ...extra })
const long = 'Studio Mac mini on the shelf by the upstairs window, between the printer and the old record player'
const computers: Record<string, RowComputer> = {
  short: { name: 'Office PC', system: 'windows' },
  long: { name: long, system: 'mac' },
  offline: { name: long, system: 'mac', offline: true },
  open: { name: 'Attic', offline: true },
}
const bots = [bot('short'), bot('long', { name: 'The keeper of the old photo archive', unread: 12 }), bot('offline'), bot('open')]

const faces = (['mouse', 'mousse'] as const).flatMap((kind) => BOT_FACE_STATES.flatMap((state) => (['none', 'hood', 'headphones', 'chef_hat'] as const).map((accessory) => (
  <LazyBotFace key={`${kind} ${state} ${accessory}`} look={{ kind, colour: 'teal', accessory }} state={state} size={48} view="head" round still />
))))

createRoot(document.getElementById('root')!).render(
  new URLSearchParams(location.search).has('faces') ? <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, padding: 16 }}>{faces}</div> : <div style={{ padding: '0 16px', background: 'var(--app-window-bg)' }}>
    <Sidebar lists={{ projects: [], threads: [], chats: [], bots, status: {}, receivedAt: 0 }} tab="chats" order="recent" selectedBotId="open" computerOf={(id) => computers[id]} onOpenThread={() => {}} onOpenChat={() => {}} onOpenBot={() => {}} />
  </div>,
)
