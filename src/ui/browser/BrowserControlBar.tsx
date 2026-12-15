// Take control of a thread agent's browser from the Browser screen, and hand it back (`BrowserControl`): a button for
// the top bar, a calm chip under it, and a Take control button inside the agent's "needs a person" note.
import { useEffect, useRef, useState } from 'react'
import { BrowserControl, CONTROL_END_TEXT, type ControlState } from '../../connection/browserControl'
import type { BrowserSource, LiveBrowser } from '../../connection/threadPanels'

export interface BrowserControlHandle {
  state: ControlState
  control?: BrowserControl
  /** The computer checks the focus typed text was made for (`browser.view.send` version 2 or higher). */
  focusChecks?: boolean
  /** The watch (`viewId`) this control is of: a state shown before the next watch's control is made is of the last. */
  viewId?: string
}

const VIEW: ControlState = { phase: 'view', health: 'ok', usable: false, typable: false }

/**
 * What this phone may do with the page through `panels` (one session): `true` (use it), `'update'` (the computer's
 * Mousse has no control rows), `'view'` (the computer says view only), or undefined until both answers came for this
 * session. The one access decision of the Browser screen.
 */
export type BrowserUse = true | 'update' | 'view'
export function useBrowserAccess(panels: BrowserSource): BrowserUse | undefined {
  const [known, setKnown] = useState<{ panels: BrowserSource; use: BrowserUse }>()
  useEffect(() => {
    let current = true
    void Promise.all([
      panels.browserControl().catch(() => undefined),
      // Access unknown (an older computer, no answer) lets the rows decide; a refusal then says why.
      panels.browserAccess ? panels.browserAccess().catch(() => 'unknown' as const) : Promise.resolve('unknown' as const),
    ]).then(([rows, access]) => {
      if (!current || rows === undefined) return
      setKnown({ panels, use: !rows ? 'update' : access === 'view' ? 'view' : true })
    })
    return () => { current = false }
  }, [panels])
  return known?.panels === panels ? known.use : undefined
}

/**
 * The control of the browser this Browser screen watches as `viewId` through `panels`, while it is shown and `allowed`
 * (`useBrowserAccess` said `true` for this session). The app going to the background (`shown` false) gives it back; so
 * does the screen closing. Everything here belongs to one session and view: a new session (another `panels`) starts
 * passive, with nothing wanted, held or sent from the one before.
 */
export function useBrowserControl(panels: BrowserSource, threadId: string, viewId: string | undefined, live: LiveBrowser | undefined, shown: boolean, allowed = false): BrowserControlHandle {
  const [focusChecks, setFocusChecks] = useState<{ panels: BrowserSource; yes: boolean }>()
  const [state, setState] = useState<ControlState>(VIEW)
  const [made, setMade] = useState<{ panels: BrowserSource; viewId: string; control: BrowserControl }>()
  // Whether the person wants control, for this session only: a new watch of the same session (Refresh, Wider page)
  // takes it anew; another session never does.
  const wanted = useRef<{ panels: BrowserSource; value: boolean }>({ panels, value: false })

  useEffect(() => {
    let current = true
    panels.browserFocusChecks().then((yes) => current && setFocusChecks({ panels, yes }), () => current && setFocusChecks({ panels, yes: false }))
    return () => { current = false }
  }, [panels])

  useEffect(() => {
    if (wanted.current.panels !== panels) wanted.current = { panels, value: false }
    if (!allowed || !viewId) return undefined
    const control = new BrowserControl({
      transport: {
        hold: (request) => panels.holdBrowser(threadId, viewId, request),
        send: (holdId, inputs) => panels.sendBrowser(threadId, viewId, holdId, inputs),
      },
      listener: (next) => {
        wanted.current = { panels, value: next.phase === 'held' || next.phase === 'taking' }
        setState(next)
      },
    })
    setMade({ panels, viewId, control })
    setState(control.current)
    if (wanted.current.panels === panels && wanted.current.value) void control.take()
    return () => {
      const keep = control.current.phase === 'held' || control.current.phase === 'taking'
      control.dispose()
      wanted.current = { panels, value: keep }
    }
  }, [allowed, panels, threadId, viewId])

  // Only this session's and this view's control counts; until it is made, the page is watched only.
  const control = made && made.panels === panels && made.viewId === viewId && allowed ? made.control : undefined
  const checks = focusChecks?.panels === panels ? focusChecks.yes : undefined

  // The browser closed (the last tab): control and input end with it.
  const closed = live?.state?.open === false
  useEffect(() => { if (closed) control?.closed() }, [control, closed])

  useEffect(() => {
    if (!shown) control?.background()
  }, [control, shown])

  // The idle give-back waits only for an ask on the page shown (one that names another page is said on its tab).
  const asked = live?.state
  const asks = Boolean(asked?.asks) && (!asked?.ask || asked.ask.tabId === asked.tabId)
  useEffect(() => control?.setAsks(asks), [control, asks])


  // The view stream's focus reports go to the control, which keeps only those heard during the current hold.
  const focus = live?.state?.focus
  // Another tab followed: focus there is unknown until its own report (told before that report is heard).
  const tabId = live?.state?.tabId
  const lastTab = useRef(tabId)
  useEffect(() => {
    if (lastTab.current !== undefined && tabId !== undefined && tabId !== lastTab.current) control?.focusInvalidated()
    lastTab.current = tabId
  }, [control, tabId])
  useEffect(() => control?.heardFocus(focus), [control, focus])

  const holder = live?.state?.holder
  useEffect(() => {
    if (holder) control?.heard({ holder })
  }, [control, holder])

  const ended = live?.holdEnded
  useEffect(() => {
    if (ended) control?.heard({ holdEnded: ended.reason })
  }, [control, ended])

  // The view stream dropped: control goes on a new generation at once, and is taken anew once the view is back.
  const lost = live?.lost ?? 0
  const seenLost = useRef(lost)
  const back = Boolean(live?.live && live.state)
  useEffect(() => {
    if (lost === seenLost.current) return
    seenLost.current = lost
    control?.disconnected()
  }, [control, lost])
  // Shared pages (the computer names tab operations): a reconnect watches only; an older computer's is taken again.
  const shared = live?.state?.tabOperations !== undefined
  useEffect(() => control?.setPassiveReconnect(shared), [control, shared])
  useEffect(() => {
    if (back) control?.reconnected(holder)
  }, [control, back, holder])

  return { state: control ? state : { ...VIEW, phase: 'unsupported' }, ...(control ? { control } : {}), ...(checks !== undefined ? { focusChecks: checks } : {}), ...(control && made ? { viewId: made.viewId } : {}) }
}

/** The top bar's Take control / Hand back / Take over. */
export function BrowserControlButton({ handle, asks = false }: { handle: BrowserControlHandle; asks?: boolean }) {
  const { state, control } = handle
  if (!control || state.phase === 'unsupported') return null
  // The agent asked for a person: it waits for this explicit Resume, never for idle time or a dropped link.
  if (state.phase === 'held' && asks) return <button type="button" className="m-browser__control" aria-label="Resume agent: hand the page back" onClick={() => control.release()}>Resume agent</button>
  if (state.phase === 'held') return <button type="button" className="m-browser__control" onClick={() => control.release()}>Hand back</button>
  if (state.phase === 'elsewhere') return <button type="button" className="m-browser__control" onClick={() => void control.takeOver()}>Take over</button>
  return (
    <button type="button" className="m-browser__control" disabled={state.phase === 'taking'} onClick={() => void control.take()}>
      {state.phase === 'taking' ? 'Taking…' : 'Take control'}
    </button>
  )
}

/** A calm line of who has the page: "You have control", why it went back, or that someone else has it. */
export function BrowserControlChip({ handle }: { handle: BrowserControlHandle }) {
  const { state } = handle
  let line: string | undefined
  // While held, a Resume that did not go says why (the person still has control).
  if (state.phase === 'held') line = state.health === 'unreachable' ? 'Can’t reach the page' : state.note ?? 'You have control'
  else if (state.phase === 'elsewhere') line = 'Someone else is using the page. Take over to use it here.'
  else if (state.note) line = state.note
  else if (state.ended) line = CONTROL_END_TEXT[state.ended]
  if (!line) return null
  return <p className="m-browser__chip" role="status" data-held={state.phase === 'held' || undefined}>{line}</p>
}

/** Take control inside the agent's "needs a person" note. */
export function AskTakeControl({ handle }: { handle: BrowserControlHandle }) {
  const { state, control } = handle
  if (!control || state.phase === 'held' || state.phase === 'unsupported') return null
  const takeOver = state.phase === 'elsewhere'
  return (
    <button type="button" className="m-browser__control m-browser__control--ask" disabled={state.phase === 'taking'} onClick={() => void (takeOver ? control.takeOver() : control.take())}>
      {takeOver ? 'Take over' : 'Take control'}
    </button>
  )
}
