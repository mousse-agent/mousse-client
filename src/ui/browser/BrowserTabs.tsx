// The Browser screen's tabs: a tab count on the bar that opens a grid of the browser's tabs, where this phone picks the
// one it shows, opens a new one, or closes one. The computer keeps each view's own selection (`browser.tab`) and says
// which operations it takes for the browser (`tabOperations`) and whether this phone may use it (`canUse`): one that may
// only watch still picks the tab it looks at.
//
// - One operation at a time; it goes only on a live view, at once, never queued or replayed after a dropped link.
// - Its answer is the view after it: applied at once, so the picture of the tab before is neither shown as the new one
//   nor aimed at. Typing waits for the new tab's focus. A hold the answer gives (the person's new tab) is taken.
// - An answer that comes after the link dropped or the screen moved on changes nothing; a hold it gave is handed back.
import { useCallback, useEffect, useRef, useState } from 'react'
import { LinkDownError } from '../../connection/types'
import { NetError } from '../../net/errors'
import { offeredTabOps, type BrowserPicture, type BrowserSource, type BrowserState, type BrowserTabOp, type BrowserTabRequest, type LiveBrowser } from '../../connection/browserView'
import { Globe, Hand, Plus, X } from '../components/icons'
import { IconButton } from '../components/primitives'
import { Sheet } from '../components/Sheet'
import type { BrowserControlHandle } from './BrowserControlBar'

export interface TabOpsHandle {
  /** The operations this phone may ask for this browser now; empty: the tabs are only listed. */
  offered: ReadonlySet<BrowserTabOp>
  /** The operation on its way, and the tab it names. */
  pending?: { op: BrowserTabOp; tabId?: string }
  /** Why the last one failed, in one calm line. */
  error?: string
  /** Why the operations can't be asked now (the view is not live); undefined when they can. */
  blocked?: string
  run(request: BrowserTabRequest): void
}

export const TAB_VIEW_ONLY_TEXT = 'This computer lets this phone view the tabs only.'
export const TAB_NOT_LIVE_TEXT = 'Tabs can change once the page is back.'

/** Why a tab operation failed, plainly. */
export function tabOpError(error: unknown, op: BrowserTabOp): string {
  if (error instanceof LinkDownError) return error.message
  if (error instanceof NetError) {
    if (error.code === 'forbidden' || error.reason === 'work_off') return TAB_VIEW_ONLY_TEXT
    if (error.code === 'held_elsewhere') return 'Someone else is using the page.'
    if (error.code === 'deadline_exceeded' || error.code === 'peer_offline' || error.code === 'route_unreachable') return 'The computer didn’t answer. Try again.'
  }
  return op === 'close' ? 'Couldn’t close the tab. Try again.' : op === 'new' ? 'Couldn’t open a tab. Try again.' : 'Couldn’t show that tab. Try again.'
}

/**
 * The tab operations of one Browser screen. Each one belongs to the scope it was asked in: this source, browser, watch
 * (`viewId`) and connected stream. That scope ends when any of them changes, when the stream drops or the app goes to
 * the background, and when the screen closes; an answer that comes after changes nothing here, and a hold it gave is
 * handed back once, through the source it came from. Nothing is asked again by itself.
 */
export function useTabOps(
  panels: BrowserSource,
  id: string,
  viewId: string | undefined,
  live: LiveBrowser | undefined,
  control: BrowserControlHandle | undefined,
  adopt: (state: BrowserState, viewId: string) => void,
): TabOpsHandle {
  const offered = offeredTabOps(live?.state)
  const [pending, setPending] = useState<TabOpsHandle['pending']>()
  const [error, setError] = useState<string>()
  const connected = live?.connected === true && Boolean(live.state)
  const lost = live?.lost ?? 0
  // The scope's token: a new object whenever the scope ends, so an answer compares by identity, never by ids alone.
  const scope = useRef<object>({})
  // The operation on its way and the control it paused: only it may let input go again, once.
  const outstanding = useRef<{ kind: BrowserTabOp; obsolete: boolean; controller?: { setSwitching(switching: boolean): void } } | undefined>(undefined)
  useEffect(() => {
    const mine = {}
    scope.current = mine
    setPending(undefined)
    return () => {
      // Ended (a dependency changed, or the screen closed): whatever is on its way is of an old scope. Its pause of
      // input ends now, not at an answer that may never come.
      if (scope.current === mine) scope.current = {}
      const op = outstanding.current
      outstanding.current = undefined
      op?.controller?.setSwitching(false)
    }
  }, [panels, id, viewId, lost, connected])
  // The operation on its way is not offered any more (this phone's access changed): it is over for good, even if both come back. Its
  // answer (or failure) changes nothing here, and input is no longer paused for it.
  const pendingOp = pending?.op
  const stillOffered = pendingOp === undefined || offered.has(pendingOp)
  useEffect(() => {
    if (stillOffered) return
    const op = outstanding.current
    if (!op) return
    op.obsolete = true
    outstanding.current = undefined
    op.controller?.setSwitching(false)
    setPending(undefined)
  }, [stillOffered])
  const latest = useRef({ control, adopt, offered })
  latest.current = { control, adopt, offered }
  const blocked = !connected || !viewId ? TAB_NOT_LIVE_TEXT : undefined
  const now = useRef({ panels, id, viewId, blocked, pending })
  now.current = { panels, id, viewId, blocked, pending }
  const run = useCallback((request: BrowserTabRequest) => {
    const { panels: source, id: target, viewId: view, blocked: refused, pending: busy } = now.current
    // Checked at the tap: the operation must be offered now.
    if (busy || refused || !view || !latest.current.offered.has(request.op)) return
    const asked = scope.current
    const controller = latest.current.control?.control
    // Marked at once, before React renders: a second tap in the same frame is refused too.
    now.current = { ...now.current, pending: { op: request.op } }
    setError(undefined)
    setPending({ op: request.op, ...(request.op !== 'new' ? { tabId: request.tabId } : {}) })
    const op = { kind: request.op, obsolete: false, ...(controller ? { controller } : {}) }
    outstanding.current = op
    controller?.setSwitching(true)
    // Lets input go only while this is still the operation on its way: a late answer never ends a later one's pause.
    const settle = () => {
      if (outstanding.current !== op) return
      outstanding.current = undefined
      controller?.setSwitching(false)
    }
    // A hold an answer gave that this view will not use goes back once, unless it is the hold this view has now.
    const giveBack = (holdId: string) => {
      if (latest.current.control?.control?.holdId === holdId) return
      void source.holdBrowser(target, view, { op: 'release', holdId }).catch(() => undefined)
    }
    source.tabBrowser(target, view, request).then((answer) => {
      settle()
      if (scope.current !== asked || op.obsolete) {
        if (answer.hold) giveBack(answer.hold.id)
        return
      }
      setPending(undefined)
      latest.current.adopt(answer.state, view)
      if (!answer.hold) return
      // Taken only while this phone may still use the page: else it is handed back, never turned into control.
      const mine = latest.current.offered.has(request.op) && latest.current.control?.control
      if (mine) mine.adoptHold(answer.hold)
      else giveBack(answer.hold.id)
    }, (failure: unknown) => {
      settle()
      if (scope.current !== asked || op.obsolete) return
      setPending(undefined)
      setError(tabOpError(failure, request.op))
    })
  }, [])
  return { offered, ...(pending ? { pending } : {}), ...(error ? { error } : {}), ...(blocked ? { blocked } : {}), run }
}

/** The pages an agent asks for a person on. */
export const waitingOn = (state: BrowserState): ReadonlySet<string> => new Set(state.hostAsks.map((ask) => ask.tabId))

/** The agent needs a person on a tab this view doesn't show: the tab count wears a badge. */
export function asksElsewhere(state: BrowserState): boolean {
  return [...waitingOn(state)].some((tabId) => tabId !== state.tabId)
}

const tabName = (tab: { title: string; url: string }): string => tab.title || tab.url || 'New tab'

/** The first letter of a tab's site (or title), for its card while there is no icon. */
function initialOf(tab: { title: string; url: string }): string {
  let host = ''
  try { host = new URL(tab.url).hostname.replace(/^www\./i, '') } catch { /* not an address */ }
  const letter = (host || tab.title || '?').trim().charAt(0)
  return letter ? letter.toUpperCase() : '?'
}

/** The tab count on the bar, as a browser shows it: the number in a rounded square, and an amber badge when needed. */
export function TabCountButton({ state, onOpen }: { state: BrowserState; onOpen(): void }) {
  const count = Math.max(state.tabs.length, state.tab ? 1 : 0)
  const badge = asksElsewhere(state)
  const label = `${count} ${count === 1 ? 'tab' : 'tabs'}${badge ? ', the agent needs you on another tab' : ''}`
  return (
    <button type="button" className="m-browser__tabs-button" aria-label={label} title={label} aria-haspopup="dialog" onClick={onOpen}>
      <span className="m-browser__tabs-count" aria-hidden="true">{count > 99 ? '99+' : count}</span>
      {badge && <span className="m-browser__tabs-badge" aria-hidden="true" />}
    </button>
  )
}

/**
 * Object addresses for the last picture this view had of each tab, made while the grid shows and given up when it
 * closes. Read once as it opens: the page's own pictures keep coming meanwhile, and the grid needs only a still.
 */
function usePreviewUrls(open: boolean, previews: ReadonlyMap<string, BrowserPicture> | undefined): ReadonlyMap<string, string> {
  const [urls, setUrls] = useState<ReadonlyMap<string, string>>(new Map())
  const latest = useRef(previews)
  latest.current = previews
  useEffect(() => {
    if (!open || typeof URL.createObjectURL !== 'function') return undefined
    const made = new Map<string, string>()
    for (const [tabId, picture] of latest.current ?? []) made.set(tabId, URL.createObjectURL(new Blob([picture.bytes as BlobPart], { type: picture.type })))
    setUrls(made)
    return () => {
      setUrls(new Map())
      for (const url of made.values()) URL.revokeObjectURL(url)
    }
  }, [open])
  return urls
}

export interface TabGridProps {
  open: boolean
  onClose(): void
  state: BrowserState
  /** The tab operations this phone may ask; without them the tabs are only listed. */
  ops?: TabOpsHandle
  /** The last picture this view had of each tab, by its id. */
  previews?: ReadonlyMap<string, BrowserPicture>
}

/**
 * The tabs as a grid of cards in a bottom sheet, as a phone's browser shows them: each with its site's letter, title
 * and the last picture this view had of it, ✕ to close it everywhere, + for a new one, an accent outline on the tab
 * shown and an amber hand on a tab the agent needs you on. A tap shows the tab here, where the computer takes it.
 */
export function TabGridSheet({ open, onClose, state, ops, previews }: TabGridProps) {
  const offered = ops?.offered ?? new Set<BrowserTabOp>()
  const pending = ops?.pending
  const disabled = Boolean(pending || ops?.blocked)
  const waiting = waitingOn(state)
  const urls = usePreviewUrls(open, previews)
  const count = state.tabs.length
  const canShow = offered.has('show')
  const canClose = offered.has('close')
  const canOpen = offered.has('new')
  const newTab = canOpen
    ? (
      <IconButton label="Open a new tab" className="m-browser__grid-new" disabled={disabled} onClick={() => { ops?.run({ op: 'new' }); onClose() }}>
        <Plus size={20} />
      </IconButton>
    )
    : null
  return (
    <Sheet open={open} title={`${count} ${count === 1 ? 'tab' : 'tabs'}`} onClose={onClose} swipeToClose actions={newTab}>
      {(ops?.error || pending) && (
        <p className="m-pr__meta m-browser__note" role="status">{pending ? (pending.op === 'close' ? 'Closing the tab…' : pending.op === 'new' ? 'Opening a tab…' : 'Showing the tab…') : ops?.error}</p>
      )}
      <ul className="m-browser__grid" aria-label="Tabs" aria-busy={pending ? true : undefined}>
        {state.tabs.map((tab) => {
          const name = tabName(tab)
          const current = tab.id === state.tabId
          const needs = waiting.has(tab.id)
          const preview = urls.get(tab.id)
          const opening = pending?.op === 'show' && pending.tabId === tab.id
          const face = (
            <>
              <span className="m-browser__card-head">
                <span className="m-browser__card-icon" aria-hidden="true">{initialOf(tab)}</span>
                <span className="m-browser__card-title">{opening ? 'Opening…' : name}</span>
              </span>
              <span className="m-browser__card-preview" aria-hidden="true">
                {preview ? <img src={preview} alt="" draggable={false} /> : <Globe size={28} />}
              </span>
              {needs && <span className="m-browser__card-badge" aria-hidden="true"><Hand size={14} /></span>}
            </>
          )
          return (
            <li key={tab.id} className="m-browser__card" data-tab-id={tab.id} aria-current={current || undefined} data-waiting={needs || undefined}>
              {canShow
                ? (
                  <button type="button" className="m-browser__card-show" title={tab.url} aria-pressed={current} disabled={!current && disabled}
                    aria-label={`${current ? `${name}, shown` : `Show ${name}`}${needs ? ', the agent needs you' : ''}`}
                    onClick={() => {
                      if (!current) ops?.run({ op: 'show', tabId: tab.id })
                      onClose()
                    }}>
                    {face}
                  </button>
                )
                : <div className="m-browser__card-show" title={tab.url} aria-label={`${name}${current ? ', shown' : ''}${needs ? ', the agent needs you' : ''}`} role="group">{face}</div>}
              {canClose && (
                <button type="button" className="m-browser__card-close" disabled={disabled} aria-label={`Close ${name}`} onClick={() => ops?.run({ op: 'close', tabId: tab.id })}>
                  <X size={14} aria-hidden="true" />
                </button>
              )}
            </li>
          )
        })}
      </ul>
    </Sheet>
  )
}

/**
 * The tabs when the browser has none open: a computer that takes New offers to open one; nothing opens by itself.
 */
export function OpenTabButton({ ops }: { ops?: TabOpsHandle }) {
  if (!ops?.offered.has('new')) return null
  return (
    <>
      <button type="button" className="m-browser__control m-browser__control--ask m-browser__open-tab" disabled={Boolean(ops.pending || ops.blocked)} onClick={() => ops.run({ op: 'new' })}>
        {ops.pending ? 'Opening…' : 'Open tab'}
      </button>
      {ops.error && <p className="m-pr__meta" role="status">{ops.error}</p>}
    </>
  )
}
