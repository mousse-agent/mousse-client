// Home's Threads and Bots lists under each other (Sidebar.tsx), each row with a partner in the other list, for
// tests/ui/homeRowsLayout.test.ts: on a computer, on one that can't be reached, and with no computer named (`?alone`).
// The threads carry every mark a row can have. `?light` draws the light theme, and `?hidden` the same threads hidden,
// which their rows say too, in the open Hidden section.
import { createRoot } from 'react-dom/client'
import '../../../src/ui/theme/tokens.css'
import '../../../src/ui/theme/app.css'
import '../../../src/ui/theme/timeline.css'
import type { ListBot } from '../../../src/connection/bots'
import type { ListThread, ThreadStatus } from '../../../src/connection/types'
import { Sidebar, type RowComputer } from '../../../src/ui/sidebar/Sidebar'
import { saveGroupByStatus } from '../../../src/ui/sidebar/model'
import { applyAppearance, DEFAULT_APPEARANCE } from '../../../src/ui/theme/appearance'

const params = new URLSearchParams(location.search)
applyAppearance({ ...DEFAULT_APPEARANCE, theme: params.has('light') ? 'light' : 'mousse-dark' })

const at = new Date().setHours(0, 5, 0, 0)
const long = 'Studio Mac mini on the shelf by the upstairs window, between the printer and the old record player'
const title = 'Sort the photos of the last ten summers by place and by the people in them'
// Both lists put the newest on top, and the pinned threads before the others.
const ids = ['needs', 'working', 'plain', 'offline']
const when = (id: string) => at - ids.indexOf(id) * 60_000
const thread = (id: string, extra: Partial<ListThread> = {}): ListThread => ({ id, title: 'Sort the photos', projectId: 'p', createdAt: at, updatedAt: when(id), order: 0, pinned: false, settled: false, started: true, ...extra })
const marks: Partial<ListThread> = { title, pinned: true, muted: true, worktree: true, provider: 'claude', pullRequests: [{ number: 1, url: 'https://github.com/acme/photos/pull/1', nameWithOwner: 'acme/photos', state: 'open', checkCounts: { passed: 1, failed: 1, pending: 0, waiting: 0, total: 2 } }] }
const threads = [thread('plain'), thread('offline', { title }), thread('needs', marks), thread('working', marks)]
const status: Record<string, ThreadStatus> = { working: { state: 'processing', since: Date.now() - 125 * 60_000 }, needs: { state: 'awaiting_input', secret: true } }
const reply = 'The photos are sorted, and the twelve without a date are in a folder of their own.'
const bots = ids.map((id): ListBot => ({ id, name: id === 'plain' ? 'Fern' : title, description: '', look: { colour: 'teal', accessory: 'none' }, state: 'idle', stateText: '', unread: 0, createdAt: new Date(at).toISOString(), last: { text: reply, at: new Date(when(id)).toISOString(), author: 'bot' }, lastReply: reply }))
const computers: Record<string, RowComputer> = { plain: { name: 'Office PC', system: 'windows' }, offline: { name: long, system: 'mac', offline: true }, needs: { name: long }, working: { name: 'Attic', system: 'linux' } }
const lists = { projects: [{ id: 'p', name: 'Photo archive of the whole family', order: 0, pinned: false }], threads: params.has('hidden') ? threads.map((one) => ({ ...one, hide: { mode: 'until_reply' as const } })) : threads, chats: [], bots, status, receivedAt: 0 }
const nothing = () => {}
const list = (tab: 'threads' | 'chats') => (
  <Sidebar lists={lists} tab={tab} order="recent" {...(params.has('alone') ? {} : { computerOf: (id: string) => computers[id] })} onOpenThread={nothing} onOpenChat={nothing} onOpenBot={nothing} onThreadOptions={nothing} />
)

// The working thread stays in the list, at its bot's place.
saveGroupByStatus(false)
createRoot(document.getElementById('root')!).render(<div style={{ padding: '0 16px', background: 'var(--app-window-bg)' }}>{list('threads')}{list('chats')}</div>)
