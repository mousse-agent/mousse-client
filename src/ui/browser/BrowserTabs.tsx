// The Browser screen's tabs: which of the browser's tabs this phone shows, a new one, and Close. A computer that runs
// shared pages keeps each view's own selection (`browser.view.tab`, `bots.browser.tab`) and says which operations it
// takes for the browser (`tabOperations`); only those show here. An older computer's tabs are listed, never switched.
//
// - One operation at a time; it goes only on a live view, at once, never queued or replayed after a dropped link.
// - Its answer is the view after it: applied at once, so the picture of the tab before is neither shown as the new one
//   nor aimed at. Typing waits for the new tab's focus. A hold the answer gives (the person's new tab) is taken.
// - An answer that comes after the link dropped or the screen moved on changes nothing; a hold it gave is handed back.
import { useCallback, useEffect, useRef, useState } from 'react'
import { LinkDownError } from '../../connection/types'
import { NetError } from '../../net/errors'
import { offeredTabOps, type BrowserSource, type BrowserState, type BrowserTabOp, type BrowserTabRequest, type LiveBrowser } from '../../connection/threadPanels'
import { Plus, X } from '../components/icons'
import type { BrowserControlHandle } from './BrowserControlBar'

export interface TabOpsHandle {
  /** The operations this computer takes for this browser now; empty: the tabs are only listed. */
  offered: ReadonlySet<BrowserTabOp>
  /** The operation on its way, and the tab it names. */
  pending?: { op: BrowserTabOp; tabId?: string }
  /** Why the last one failed, in one calm line. */
  error?: string
  /** Why the operations can't be asked now (the view is not live, this phone may only view); undefined when they can. */
  blocked?: string
  run(request: BrowserTabRequest): void
}

export const TAB_VIEW_ONLY_TEXT = 'This computer lets this phone view the tabs only.'
export const TAB_UPDATE_TEXT = 'Update Mousse on this computer to change tabs from the phone.'
export const TAB_NOT_LIVE_TEXT = 'Tabs can change once the page is back.'

/** Why a tab operation failed, plainly. */
export function tabOpError(error: unknown, op: BrowserTabOp): string {
  if (error instanceof LinkDownError) return error.message
  if (error instanceof NetError) {
    if (error.code === 'forbidden' || error.reason === 'work_off') return TAB_VIEW_ONLY_TEXT
    if (['not_supported', 'unknown_method', 'upgrade_required', 'unsupported_version', 'incompatible_peer', 'unsupported'].includes(error.code)) return TAB_UPDATE_TEXT
    if (error.code === 'held_elsewhere' || error.reason === 'held_elsewhere') return 'Someone else is using the page.'
    if (error.code === 'deadline_exceeded' || error.code === 'peer_offline' || error.code === 'route_unreachable') return 'The computer didn’t answer. Try again.'
  }
  return op === 'close' ? 'Couldn’t close the tab. Try again.' : op === 'new' ? 'Couldn’t open a tab. Try again.' : 'Couldn’t show that tab. Try again.'
}

/** Whether the source takes tab operations at all (its row); false at once for a source without them. */
export function useTabRow(panels: BrowserSource): boolean | undefined {
  const [known, setKnown] = useState<{ panels: BrowserSource; yes: boolean }>()
  useEffect(() => {
    let current = true
    if (!panels.browserTabs || !panels.tabBrowser) {
      setKnown({ panels, yes: false })
      return undefined
    }
    panels.browserTabs().then((yes) => { if (current) setKnown({ panels, yes }) }, () => { if (current) setKnown({ panels, yes: false }) })
    return () => { current = false }
  }, [panels])
  if (!panels.browserTabs || !panels.tabBrowser) return false
  return known?.panels === panels ? known.yes : undefined
}

export function useTabOps(
  panels: BrowserSource,
  id: string,
  viewId: string | undefined,
  live: LiveBrowser | undefined,
  row: boolean | undefined,
  control: BrowserControlHandle | undefined,
  adopt: (state: BrowserState) => void,
  /** This phone may use the page at all (the control rows); false: view only. */
  usable: boolean | undefined,
): TabOpsHandle {
  const offered = offeredTabOps(live?.state, row)
  const [pending, setPending] = useState<TabOpsHandle['pending']>()
  const [error, setError] = useState<string>()
  // What a late answer is checked against: the screen's watch and its link, as they were when it was asked.
  const lost = live?.lost ?? 0
  const scope = `${id}\u0000${viewId ?? ''}\u0000${lost}`
  const now = useRef(scope)
  now.current = scope
  const busy = useRef(false)
  // A dropped link or another watch: nothing on its way counts any more, and nothing is asked again.
  useEffect(() => {
    busy.current = false
    setPending(undefined)
  }, [scope])
  const latest = useRef({ panels, id, viewId, control, adopt })
  latest.current = { panels, id, viewId, control, adopt }
  const connected = live?.connected === true && Boolean(live.state)
  const blocked = usable === false ? TAB_VIEW_ONLY_TEXT : !connected || !viewId ? TAB_NOT_LIVE_TEXT : undefined
  const blockedRef = useRef(blocked)
  blockedRef.current = blocked
  const run = useCallback((request: BrowserTabRequest) => {
    const { panels: source, id: target, viewId: view } = latest.current
    if (busy.current || blockedRef.current || !view || !source.tabBrowser) return
    const asked = now.current
    busy.current = true
    setError(undefined)
    setPending({ op: request.op, ...(request.op !== 'new' ? { tabId: request.tabId } : {}) })
    source.tabBrowser(target, view, request).then((answer) => {
      if (now.current !== asked) {
        // Answered after the link dropped or the screen moved on: a hold it gave is handed back, nothing else changes.
        if (answer.hold) void source.holdBrowser(target, view, { op: 'release', holdId: answer.hold.id }).catch(() => undefined)
        return
      }
      busy.current = false
      setPending(undefined)
      latest.current.adopt(answer.state)
      if (answer.hold) latest.current.control?.control?.adoptHold(answer.hold)
    }, (failure: unknown) => {
      if (now.current !== asked) return
      busy.current = false
      setPending(undefined)
      setError(tabOpError(failure, request.op))
    })
  }, [])
  return { offered, ...(pending ? { pending } : {}), ...(error ? { error } : {}), ...(blocked ? { blocked } : {}), run }
}

const tabName = (tab: { title: string; url: string }): string => tab.title || tab.url || 'New tab'

/**
 * The tabs, as buttons this phone can use where the computer takes them: tap one to show it here, its X to close it
 * everywhere, + for a new one. With no operation offered, the same list reads only.
 */
export function BrowserTabs({ state, ops }: { state: BrowserState; ops?: TabOpsHandle }) {
  const offered = ops?.offered ?? new Set<BrowserTabOp>()
  if (!offered.size) {
    if (state.tabs.length < 2) return null
    return (
      <section className="m-browser__tabs" aria-label="Tabs">
        <ul>
          {state.tabs.map((tab) => (
            <li key={tab.id} aria-current={tab.id === state.tabId || undefined} title={tab.url}>{tab.title || tab.url}</li>
          ))}
        </ul>
      </section>
    )
  }
  const pending = ops?.pending
  const disabled = Boolean(pending || ops?.blocked)
  // An answer to the page's dialog comes first: the page takes nothing else meanwhile.
  const dialog = Boolean(state.dialog)
  return (
    <section className="m-browser__tabs" data-picker="" aria-label="Tabs" aria-busy={pending ? true : undefined}>
      <ul>
        {state.tabs.map((tab) => {
          const name = tabName(tab)
          const current = tab.id === state.tabId
          return (
            <li key={tab.id} className="m-browser__tab" aria-current={current || undefined}>
              {offered.has('show')
                ? (
                  <button type="button" className="m-browser__tab-show" title={tab.url} aria-pressed={current} disabled={disabled || dialog}
                    aria-label={current ? `${name}, shown` : `Show ${name}`} onClick={() => { if (!current) ops?.run({ op: 'show', tabId: tab.id }) }}>
                    {pending?.op === 'show' && pending.tabId === tab.id ? 'Opening…' : name}
                  </button>
                )
                : <span className="m-browser__tab-show" title={tab.url}>{name}</span>}
              {offered.has('close') && (
                <button type="button" className="m-browser__tab-close" disabled={disabled} aria-label={`Close ${name}`} onClick={() => ops?.run({ op: 'close', tabId: tab.id })}>
                  <X size={14} aria-hidden="true" />
                </button>
              )}
            </li>
          )
        })}
        {offered.has('new') && (
          <li className="m-browser__tab m-browser__tab--new">
            <button type="button" className="m-browser__tab-close" disabled={disabled || dialog} aria-label="Open a new tab" onClick={() => ops?.run({ op: 'new', platform: 'other' })}>
              <Plus size={16} aria-hidden="true" />
            </button>
          </li>
        )}
      </ul>
      {(ops?.error || pending) && (
        <p className="m-pr__meta m-browser__note" role="status">{pending ? (pending.op === 'close' ? 'Closing the tab…' : pending.op === 'new' ? 'Opening a tab…' : 'Showing the tab…') : ops?.error}</p>
      )}
    </section>
  )
}

/**
 * The tabs when the browser has none open: a computer that takes New offers to open one; nothing opens by itself.
 */
export function OpenTabButton({ ops }: { ops?: TabOpsHandle }) {
  if (!ops?.offered.has('new')) return null
  return (
    <>
      <button type="button" className="m-browser__control m-browser__control--ask" disabled={Boolean(ops.pending || ops.blocked)} onClick={() => ops.run({ op: 'new', platform: 'other' })}>
        {ops.pending ? 'Opening…' : 'Open tab'}
      </button>
      {ops.error && <p className="m-pr__meta" role="status">{ops.error}</p>}
    </>
  )
}
