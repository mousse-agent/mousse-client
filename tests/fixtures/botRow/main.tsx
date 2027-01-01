// Bot rows with their computers (Sidebar.tsx `BotRow`), for the layout test in tests/ui/botRowLayout.test.ts: long
// names, an unread count, a computer that can't be reached, and an open row. `?light` draws the light theme, `?faces`
// the rows' round faces alone: each character in each state, bare and in the widest accessories. `?header` draws the same
// bots at the top of their chats (BotHeader.tsx), `?page` at the top of their own pages (BotPage.tsx),
// `?thread` over a thread they started (BotThreadHeader.tsx).
import { createRoot } from 'react-dom/client'
import '../../../src/ui/theme/tokens.css'
import '../../../src/ui/theme/app.css'
import '../../../src/ui/theme/timeline.css'
import type { ComputerBots, ListBot } from '../../../src/connection/bots'
import { BotHeader } from '../../../src/ui/bots/BotHeader'
import { BotPage } from '../../../src/ui/bots/BotPage'
import { BotThreadHeader } from '../../../src/ui/bots/BotThreadHeader'
import { BOT_FACE_STATES } from '../../../src/ui/bots/face/BotFace'
import { LazyBotFace } from '../../../src/ui/bots/face/LazyBotFace'
import { Sidebar, type RowComputer } from '../../../src/ui/sidebar/Sidebar'

const params = new URLSearchParams(location.search)
document.documentElement.dataset.theme = params.has('light') ? 'light' : 'dark'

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

const looks = (['mouse', 'mousse'] as const).flatMap((kind) => BOT_FACE_STATES.flatMap((state) => (['none', 'hood', 'headphones', 'chef_hat'] as const).map((accessory) => (
  { key: `${kind} ${state} ${accessory}`, state, look: { kind, colour: 'teal', accessory } as const }
))))
const faces = () => looks.map(({ key, state, look }) => <LazyBotFace key={key} look={look} state={state} size={48} view="head" round still />)
// A bot is never `happy` itself: the header and the page show that for a moment after a good run.
const posed = looks.filter(({ state }) => state !== 'happy').map(({ key, state, look }) => bot(key, { look, state: state as ListBot['state'] }))
const headers = () => posed.map((one) => <div key={one.id} style={{ position: 'relative', width: 200, height: 108 }}><BotHeader name="Pip" bot={one} /></div>)
const nothing = () => {}
const calls = (summary: ListBot) => ({ get: async () => ({ summary, permissions: [], runs: [], reminders: [] }), memory: async () => [] }) as unknown as ComputerBots
const pages = () => posed.map((one) => (
  <div key={one.id} style={{ display: 'flex', width: 320, height: 108, overflow: 'hidden' }}>
    <BotPage bot={one} bots={calls(one)} tab="now" live onTab={nothing} onClose={nothing} onError={nothing} onStopWork={nothing} onOpenMemory={nothing} />
  </div>
))
const strips = () => posed.map((one) => <div key={one.id} style={{ width: 190 }}><BotThreadHeader bot={{ ...one, name: 'Pip' }} onBackToBot={nothing} /></div>)

const alone = params.has('faces') ? faces() : params.has('header') ? headers() : params.has('page') ? pages() : params.has('thread') ? strips() : undefined

createRoot(document.getElementById('root')!).render(
  alone ? <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, padding: 16 }}>{alone}</div> : <div style={{ padding: '0 16px', background: 'var(--app-window-bg)' }}>
    <Sidebar lists={{ projects: [], threads: [], chats: [], bots, status: {}, receivedAt: 0 }} tab="chats" order="recent" selectedBotId="open" computerOf={(id) => computers[id]} onOpenThread={() => {}} onOpenChat={() => {}} onOpenBot={() => {}} />
  </div>,
)
