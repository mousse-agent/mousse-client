// "Share to": what another app shared to Mousse (sharedItems.ts) goes to the thread or bot chat picked here, into its
// composer, ready for a note before it is sent. Shown when the app opens with a share, or a share reaches it.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useComputers, useComputerViews } from '../hooks/connection'
import { useRouter, type Route } from '../state/router'
import { threadComputers } from '../lib/newThread'
import { clearShare, handToComposer, onShareReceived, pendingShare, shareSubtitle, type PendingShare } from '../lib/sharedItems'
import { Sheet } from '../components/Sheet'
import { showToast } from '../toast/toastStore'
import { Button, SearchField } from '../components/primitives'
import { MessageSquare } from '../components/icons'
import { LazyBotFace } from '../bots/face/LazyBotFace'
import { shareTargets, type ShareSource, type ShareTargetRow } from './shareTargets'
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

function SharePicker({ share, onDone }: { share: PendingShare; onDone(): void }) {
  const router = useRouter()
  const computers = useComputers()
  const enrolled = useMemo(() => threadComputers(computers.data ?? []), [computers.data])
  // Only watch: the home screen connects the computers that are online. Saved lists show before the link is up.
  const entries = useMemo(() => enrolled.map((computer) => ({ nodeId: computer.nodeId, connect: false })), [enrolled])
  const views = useComputerViews(entries)
  const sources = useMemo<ShareSource[]>(() => enrolled.flatMap((computer) => {
    const view = views.get(computer.nodeId)
    if (view?.link === 'removed') return []
    return [{ nodeId: computer.nodeId, name: computer.name, ...(view?.lists ? { lists: view.lists } : {}) }]
  }), [enrolled, views])
  const [query, setQuery] = useState('')
  const rows = useMemo(() => shareTargets(sources, query), [sources, query])
  const loading = !rows.length && !query && (computers.data === undefined || sources.some((source) => !source.lists))

  const pick = (row: ShareTargetRow) => {
    handToComposer(row.draftKey, share.items, () => showToast({ key: 'share-missed', message: 'Couldn’t open that chat. Share it again.' }))
    // The chat already on screen (no panel over its composer) takes the items at once; going there again would stack it.
    if (!isShownRoute(router.route, row.route)) router.push(row.route)
    onDone()
  }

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
