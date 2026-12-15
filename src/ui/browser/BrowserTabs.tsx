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
  /** This view may answer the page's leave question now (`closePrompt` with its id, a thread's browser, Close offered). */
  canAnswer?: boolean
  /** Answers the page's leave question: Stay or Leave. Checked again against the state now; never sent otherwise. */
  answerClose?(leave: boolean): void
}

/** Whether `state`'s leave question can be answered by this view through `panels`, with Close `offered`. */
export function answerableClose(panels: BrowserSource, state: BrowserState | undefined, offered: ReadonlySet<BrowserTabOp>): { tabId: string; promptId: string } | undefined {
  const prompt = state?.closePrompt
  if (!panels.answersClosePrompts || !offered.has('close') || prompt?.reason !== 'beforeunload' || !prompt.promptId) return undefined
  if (!state?.tabs.some((tab) => tab.id === prompt.tabId)) return undefined
  return { tabId: prompt.tabId, promptId: prompt.promptId }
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

export const TAB_CHECKING_TEXT = 'Checking what this phone may do…'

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
  row: boolean | undefined,
  control: BrowserControlHandle | undefined,
  adopt: (state: BrowserState, viewId: string, sentAt?: number) => void,
  /** This phone may use the page (the control rows): only an explicit yes lets an operation go. */
  usable: boolean | undefined,
  /** Marks where the watch's stream is as a call goes (`BrowserWatch.mark`), so its answer leaves newer page news be. */
  mark?: (viewId: string) => number | undefined,
): TabOpsHandle {
  const offered = offeredTabOps(live?.state, row)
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
  // The operation on its way lost its offer or this phone's access: it is over for good, even if both come back. Its
  // answer (or failure) changes nothing here, and input is no longer paused for it.
  const pendingOp = pending?.op
  const stillOffered = pendingOp === undefined || offered.has(pendingOp)
  const allowed = usable === true
  useEffect(() => {
    if (stillOffered && allowed) return
    const op = outstanding.current
    if (!op) return
    op.obsolete = true
    outstanding.current = undefined
    op.controller?.setSwitching(false)
    setPending(undefined)
  }, [stillOffered, allowed])
  const latest = useRef({ control, adopt, offered, usable, mark })
  latest.current = { control, adopt, offered, usable, mark }
  const blocked = usable === false ? TAB_VIEW_ONLY_TEXT : usable !== true ? TAB_CHECKING_TEXT : !connected || !viewId ? TAB_NOT_LIVE_TEXT : undefined
  const now = useRef({ panels, id, viewId, blocked, pending })
  now.current = { panels, id, viewId, blocked, pending }
  const run = useCallback((request: BrowserTabRequest) => {
    const { panels: source, id: target, viewId: view, blocked: refused, pending: busy } = now.current
    // Checked at the tap: the operation must be offered now (an answer to the page's question is a close).
    if (busy || refused || !view || !source.tabBrowser || !latest.current.offered.has(request.op)) return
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
    const sentAt = latest.current.mark?.(view)
    source.tabBrowser(target, view, request).then((answer) => {
      settle()
      if (scope.current !== asked || op.obsolete) {
        if (answer.hold) giveBack(answer.hold.id)
        return
      }
      setPending(undefined)
      latest.current.adopt(answer.state, view, sentAt)
      if (!answer.hold) return
      // Taken only while this phone may still use the page and the computer still offers the operation: a hold the
      // answer gave after either went is handed back, never turned into control.
      const handle = latest.current.control
      const still = latest.current.usable === true && latest.current.offered.has(request.op) && handle?.state.phase !== 'unsupported' && handle?.control
      if (still) still.adoptHold(answer.hold)
      else giveBack(answer.hold.id)
    }, (failure: unknown) => {
      settle()
      if (scope.current !== asked || op.obsolete) return
      setPending(undefined)
      setError(tabOpError(failure, request.op))
    })
  }, [])
  const answerable = answerableClose(panels, live?.state, offered)
  const latestAnswer = useRef(answerable)
  latestAnswer.current = answerable
  const answerClose = useCallback((leave: boolean) => {
    // Read at the moment of the tap: a prompt gone, replaced, or no longer this view's sends nothing.
    const target = latestAnswer.current
    if (!target) return
    run({ op: 'close', tabId: target.tabId, answer: { promptId: target.promptId, leave } })
  }, [run])
  return { offered, ...(pending ? { pending } : {}), ...(error ? { error } : {}), ...(blocked ? { blocked } : {}), run, canAnswer: Boolean(answerable) && !blocked && !pending, answerClose }
}

/** The pages an agent asks for a person on (`hostAsks`). */
const waitingOn = (state: BrowserState): ReadonlySet<string> => new Set((state.hostAsks ?? []).map((ask) => ask.tabId))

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
            <li key={tab.id} aria-current={tab.id === state.tabId || undefined} title={tab.url} data-waiting={waitingOn(state).has(tab.id) || undefined}>
              {tab.title || tab.url}
              {waitingOn(state).has(tab.id) && <span className="m-browser__tab-waiting"><span className="m-sr-only">, the agent needs you</span></span>}
            </li>
          ))}
        </ul>
      </section>
    )
  }
  return <TabPicker state={state} ops={ops!} offered={offered} />
}

/**
 * The picker: the tabs scroll sideways in their strip; New sits outside it. When the shown tab changes (Show, New,
 * Close, or the computer's word), that tab and its Close are scrolled fully into the strip's view: only the strip
 * moves, never the page, and nothing moves while the person browses the strip with the same tab shown.
 */
function TabPicker({ state, ops, offered }: { state: BrowserState; ops: TabOpsHandle; offered: ReadonlySet<BrowserTabOp> }) {
  const strip = useRef<HTMLUListElement>(null)
  const shown = state.tabId
  const count = state.tabs.length
  const seen = useRef<{ shown?: string; count: number } | undefined>(undefined)
  useEffect(() => {
    const before = seen.current
    seen.current = { ...(shown !== undefined ? { shown } : {}), count }
    if (before && before.shown === shown && before.count === count) return
    const list = strip.current
    if (!list || shown === undefined) return
    const item = [...list.querySelectorAll<HTMLElement>('li[data-tab-id]')].find((li) => li.dataset.tabId === shown)
    if (!item) return
    // In the strip's own scrolled coordinates.
    const left = item.getBoundingClientRect().left - list.getBoundingClientRect().left + list.scrollLeft
    const right = left + item.getBoundingClientRect().width
    let next = list.scrollLeft
    if (left < next) next = left
    else if (right > next + list.clientWidth) next = right - list.clientWidth
    if (next !== list.scrollLeft) list.scrollLeft = next
  }, [shown, count])
  const pending = ops?.pending
  const disabled = Boolean(pending || ops?.blocked)
  // An answer to the page's dialog comes first: the page takes nothing else meanwhile.
  const dialog = Boolean(state.dialog)
  return (
    <section className="m-browser__tabs" data-picker="" aria-label="Tabs" aria-busy={pending ? true : undefined}>
      <div className="m-browser__tab-row">
      <ul ref={strip}>
        {state.tabs.map((tab) => {
          const name = tabName(tab)
          const current = tab.id === state.tabId
          // The agent asks for a person on this page (any page, shown or not): the strip says so.
          const waiting = waitingOn(state).has(tab.id)
          return (
            <li key={tab.id} className="m-browser__tab" data-tab-id={tab.id} aria-current={current || undefined} data-waiting={waiting || undefined}>
              {offered.has('show')
                ? (
                  <button type="button" className="m-browser__tab-show" title={tab.url} aria-pressed={current} disabled={disabled || dialog}
                    aria-label={`${current ? `${name}, shown` : `Show ${name}`}${waiting ? ', the agent needs you' : ''}`} onClick={() => { if (!current) ops?.run({ op: 'show', tabId: tab.id }) }}>
                    {waiting && <span className="m-browser__tab-waiting" aria-hidden="true" />}
                    <span className="m-browser__tab-name">{pending?.op === 'show' && pending.tabId === tab.id ? 'Opening…' : name}</span>
                  </button>
                )
                : <span className="m-browser__tab-show" title={tab.url}><span className="m-browser__tab-name">{name}</span></span>}
              {offered.has('close') && (
                <button type="button" className="m-browser__tab-close" disabled={disabled} aria-label={`Close ${name}`} onClick={() => ops?.run({ op: 'close', tabId: tab.id })}>
                  <X size={14} aria-hidden="true" />
                </button>
              )}
            </li>
          )
        })}
      </ul>
      {/* Outside the scrolling strip: New stays at its edge, always in view. */}
      {offered.has('new') && (
        <button type="button" className="m-browser__tab-new" disabled={disabled || dialog} aria-label="Open a new tab" onClick={() => ops?.run({ op: 'new', platform: 'other' })}>
          <Plus size={16} aria-hidden="true" />
        </button>
      )}
      </div>
      <ClosePromptNote state={state} ops={ops} />
      {(ops?.error || pending) && (
        <p className="m-pr__meta m-browser__note" role="status">{pending ? (pending.op === 'close' ? 'Closing the tab…' : pending.op === 'new' ? 'Opening a tab…' : 'Showing the tab…') : ops?.error}</p>
      )}
    </section>
  )
}

/**
 * A close this view asked for that has not finished. The page's leave question (`beforeunload`) is answered here, named
 * for its tab, without showing that tab; a close the page did not answer in time, or that was given up, did not close
 * the tab, and only the person's own Try again asks again.
 */
function ClosePromptNote({ state, ops }: { state: BrowserState; ops: TabOpsHandle }) {
  const prompt = state.closePrompt
  if (!prompt) return null
  const tab = state.tabs.find((entry) => entry.id === prompt.tabId)
  const name = tab ? tabName(tab) : 'The tab'
  const quoted = tab ? `“${name}”` : name
  if (prompt.reason === 'beforeunload') {
    // Only the view that asked is given the question's id; another view only sees that the page asks.
    if (!prompt.promptId) return <p className="m-pr__meta m-browser__note" role="status">{`${quoted} asks before it closes.`}</p>
    const can = ops.canAnswer === true
    return (
      <div className="m-browser__close-prompt" role="group" aria-label={`${name} asks to leave`}>
        <p className="m-browser__note" role="status">{`${quoted} has changes that may not be saved. Leave it?`}</p>
        <div className="m-browser__close-actions">
          <button type="button" className="m-browser__control" disabled={!can} aria-label={`Stay on ${name}`} onClick={() => ops.answerClose?.(false)}>Stay</button>
          <button type="button" className="m-browser__control m-browser__control--ask" disabled={!can} aria-label={`Leave ${name}`} onClick={() => ops.answerClose?.(true)}>Leave</button>
        </div>
      </div>
    )
  }
  const why = prompt.reason === 'stalled' ? `${quoted} didn’t close: the page didn’t answer.` : `${quoted} didn’t close.`
  const retry = tab && ops.offered.has('close')
  return (
    <div className="m-browser__close-prompt" role="group" aria-label={`${name} did not close`}>
      <p className="m-browser__note" role="status">{why}</p>
      {retry && (
        <div className="m-browser__close-actions">
          <button type="button" className="m-browser__control" disabled={Boolean(ops.pending || ops.blocked)} aria-label={`Try closing ${name} again`} onClick={() => ops.run({ op: 'close', tabId: prompt.tabId })}>Try again</button>
        </div>
      )}
    </div>
  )
}

/**
 * The tabs when the browser has none open: a computer that takes New offers to open one; nothing opens by itself.
 */
export function OpenTabButton({ ops }: { ops?: TabOpsHandle }) {
  if (!ops?.offered.has('new')) return null
  return (
    <>
      <button type="button" className="m-browser__control m-browser__control--ask m-browser__open-tab" disabled={Boolean(ops.pending || ops.blocked)} onClick={() => ops.run({ op: 'new', platform: 'other' })}>
        {ops.pending ? 'Opening…' : 'Open tab'}
      </button>
      {ops.error && <p className="m-pr__meta" role="status">{ops.error}</p>}
    </>
  )
}
