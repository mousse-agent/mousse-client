// "Share to": what another app shared to Mousse (sharedItems.ts) goes to the thread or bot chat picked here, into its
// composer, ready for a note before it is sent. Shown when the app opens with a share, or a share reaches it.
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { Capacitor } from '@capacitor/core'
import { useComputers, useComputerViews, useConnection } from '../hooks/connection'
import { useRouter, type Route } from '../state/router'
import { threadComputers } from '../lib/newThread'
import { clearShare, handToComposer, onShareReceived, pendingShare, publishShareShortcuts, shareSubtitle, type PendingShare } from '../lib/sharedItems'
import { Sheet } from '../components/Sheet'
import { showToast } from '../toast/toastStore'
import { Button, SearchField } from '../components/primitives'
import { MessageSquare } from '../components/icons'
import { LazyBotFace } from '../bots/face/LazyBotFace'
import { shareTargets, type ShareSource, type ShareTargetRow } from './shareTargets'
import { pruneRecent, recentDestinations, resolveShortcut, saveRecentDestinations, shortcutPlan, ShortcutPublisher, subscribeRecentDestinations } from './shareShortcuts'
import { botShortcutIcon, threadShortcutIcon } from './shortcutIcons'
import './shareTarget.css'

/** Whether `route` already shows this chat with its composer uncovered. */
export function isShownRoute(route: Route, target: ShareTargetRow['route']): boolean {
  if (route.name !== target.name || route.nodeId !== target.nodeId || route.panel) return false
  return route.name === 'thread' ? target.name === 'thread' && route.threadId === target.threadId : target.name === 'bot' && route.botId === target.botId
}

export function ShareTarget({ initial }: { initial?: PendingShare }) {
  const [share, setShare] = useState<PendingShare | undefined>(initial)
  useEffect(() => {
    let live = true
    void pendingShare().then((found) => { if (live && found) setShare(found) })
    const stop = onShareReceived((found) => setShare(found))
    return () => { live = false; stop() }
  }, [])
  const done = useCallback((id: string) => {
    setShare((current) => (current?.id === id ? undefined : current))
    void clearShare(id)
  }, [])
  return share ? <SharePicker key={share.id} share={share} onDone={() => done(share.id)} /> : null
}

/**
 * The computers a share can go to, with their lists as far as known; undefined while the computers are loading.
 * `complete` is false when the computer list left some out (Mousse ID's list could not be read).
 */
function useShareSources(): { sources: ShareSource[]; complete: boolean } | undefined {
  const connection = useConnection()
  const computers = useComputers()
  const enrolled = useMemo(() => threadComputers(computers.data ?? []), [computers.data])
  // Only watch: the home screen connects the computers that are online. Saved lists show before the link is up.
  const entries = useMemo(() => enrolled.map((computer) => ({ nodeId: computer.nodeId, connect: false })), [enrolled])
  const views = useComputerViews(entries)
  const loaded = computers.data !== undefined
  // Read with each new computer list: the list and its completeness come from the same `listComputers`.
  const whole = useMemo(() => connection.computersComplete?.() ?? true, [connection, computers.data])
  return useMemo(() => (loaded ? {
    complete: whole,
    sources: enrolled.flatMap((computer): ShareSource[] => {
      const view = views.get(computer.nodeId)
      if (view?.link === 'removed') return []
      const complete = view?.listsState === 'live' ? { threads: true, bots: true } : view?.listsState === 'polling' ? { threads: true, bots: false } : undefined
      return [{ nodeId: computer.nodeId, name: computer.name, ...(view?.lists ? { lists: view.lists } : {}), ...(complete ? { complete } : {}) }]
    }),
  } : undefined), [loaded, whole, enrolled, views])
}

/** How long a share through a shortcut waits for its chat's lists before the picker shows. */
const SHORTCUT_WAIT_MS = 3_000

function SharePicker({ share, onDone }: { share: PendingShare; onDone(): void }) {
  const router = useRouter()
  const known = useShareSources()
  const sources = useMemo(() => known?.sources ?? [], [known])
  const [query, setQuery] = useState('')
  // A share through a direct-share shortcut goes to its chat's composer; the person sends it from there.
  const recent = useSyncExternalStore(subscribeRecentDestinations, recentDestinations, recentDestinations)
  const resolved = useMemo(() => (share.shortcutId ? (known ? resolveShortcut(share.shortcutId, recent, known.sources, known.complete) : { state: 'waiting' as const }) : undefined), [share.shortcutId, recent, known])
  const [waited, setWaited] = useState(false)
  useEffect(() => {
    if (resolved?.state !== 'waiting') return
    const timer = setTimeout(() => setWaited(true), SHORTCUT_WAIT_MS)
    return () => clearTimeout(timer)
  }, [resolved?.state])
  const picked = useRef(false)
  const rows = useMemo(() => shareTargets(sources, query), [sources, query])
  const loading = !rows.length && !query && (known === undefined || sources.some((source) => !source.lists))

  const pick = (row: ShareTargetRow) => {
    if (picked.current) return
    picked.current = true
    handToComposer(row.draftKey, share.items, () => showToast({ key: 'share-missed', message: 'Couldn’t open that chat. Share it again.' }))
    // The chat already on screen (no panel over its composer) takes the items at once; going there again would stack it.
    if (!isShownRoute(router.route, row.route)) router.push(row.route)
    onDone()
  }
  const shortcutRow = resolved?.state === 'found' && !waited ? resolved.row : undefined
  useEffect(() => {
    if (shortcutRow) pick(shortcutRow)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shortcutRow])
  // Its chat is found or still loading: nothing shows over the chat it opens. Unknown or gone: the picker.
  if (shortcutRow || (resolved?.state === 'waiting' && !waited)) return null

  return (
    <Sheet open title="Share to" onClose={onDone} footer={<Button onClick={onDone}>Cancel</Button>}>
      <div className="m-share">
        <p className="m-share__subtitle">{shareSubtitle(share)}</p>
        <SearchField value={query} onChange={setQuery} placeholder="Search threads and bots" />
        <div className="m-share__list" role="list" aria-label="Threads and bot chats">
          {rows.map((row) => (
            <div role="listitem" key={row.key}>
              <button type="button" className="m-chat-row m-share__row" onClick={() => pick(row)}>
                <span className="m-share__icon" aria-hidden="true">
                  {row.kind === 'bot' ? <LazyBotFace look={row.bot.look} state="idle" size={36} view="head" still /> : <MessageSquare size={18} />}
                </span>
                <span className="m-chat-row__text">
                  <span className="m-chat-row__name">{row.title}</span>
                  <span className="m-chat-row__preview">{row.kind === 'bot' ? `Bot · ${row.computer}` : row.computer}</span>
                </span>
              </button>
            </div>
          ))}
          {!rows.length && <p className="m-share__empty">{loading ? 'Reading your threads…' : query ? 'Nothing matches.' : 'No threads or bot chats yet.'}</p>}
        </div>
      </div>
    </Sheet>
  )
}

/**
 * Keeps the direct-share shortcuts in step: drops chats that are removed or archived and computers that are
 * forgotten, keeps names current, and on Android publishes the newest few with their icons whenever that set changes.
 */
export function ShareShortcuts() {
  const known = useShareSources()
  const recent = useSyncExternalStore(subscribeRecentDestinations, recentDestinations, recentDestinations)
  const publisher = useMemo(() => new ShortcutPublisher(publishShareShortcuts, (entry) => (entry.kind === 'bot' ? botShortcutIcon(entry.look) : Promise.resolve(threadShortcutIcon()))), [])
  useEffect(() => () => publisher.stop(), [publisher])
  useEffect(() => {
    if (!known) return
    const kept = pruneRecent(recent, known.sources, known.complete)
    if (kept !== recent) {
      saveRecentDestinations(kept)
      return
    }
    if (Capacitor.getPlatform() !== 'android') return
    void publisher.update(shortcutPlan(kept, known.sources, known.complete))
  }, [known, recent, publisher])
  return null
}
