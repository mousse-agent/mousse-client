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
 * The control of the browser this Browser screen watches as `viewId`, while it is shown and the computer offers it. The
 * app going to the background (`shown` false) gives it back; so does the screen closing.
 */
export function useBrowserControl(panels: BrowserSource, threadId: string, viewId: string | undefined, live: LiveBrowser | undefined, shown: boolean): BrowserControlHandle {
  const [offered, setOffered] = useState(false)
  const [focusChecks, setFocusChecks] = useState<boolean>()
  const [state, setState] = useState<ControlState>(VIEW)
  const [control, setControl] = useState<BrowserControl>()
  const [owner, setOwner] = useState<string>()
  const wanted = useRef(false)

  useEffect(() => {
    let current = true
    // Offered only where the rows are there and this phone is not confirmed view only; access unknown lets it try.
    void Promise.all([panels.browserControl().catch(() => false), panels.browserAccess ? panels.browserAccess().catch(() => 'unknown' as const) : Promise.resolve('unknown' as const)])
      .then(([rows, access]) => { if (current) setOffered(rows && access !== 'view') })
    panels.browserFocusChecks().then((yes) => current && setFocusChecks(yes), () => current && setFocusChecks(false))
    return () => {
      current = false
    }
  }, [panels])

  useEffect(() => {
    if (!offered || !viewId) return undefined
    const made = new BrowserControl({
      transport: {
        hold: (request) => panels.holdBrowser(threadId, viewId, request),
        send: (holdId, inputs) => panels.sendBrowser(threadId, viewId, holdId, inputs),
      },
      listener: (next) => {
        wanted.current = next.phase === 'held' || next.phase === 'taking'
        setState(next)
      },
    })
    setControl(made)
    setOwner(viewId)
    setState(made.current)
    // A new watch of the same screen (Refresh, Wider page) has a new view: control held on the old one is taken anew.
    if (wanted.current) void made.take()
    return () => {
      const keep = made.current.phase === 'held' || made.current.phase === 'taking'
      made.dispose()
      wanted.current = keep
    }
  }, [offered, panels, threadId, viewId])

  useEffect(() => {
    if (!shown) control?.background()
  }, [control, shown])

  const asks = Boolean(live?.state?.asks)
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

  return { state: offered ? state : { ...VIEW, phase: 'unsupported' }, ...(control ? { control } : {}), ...(focusChecks !== undefined ? { focusChecks } : {}), ...(owner ? { viewId: owner } : {}) }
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
  if (state.phase === 'held') line = state.health === 'unreachable' ? 'Can’t reach the page' : 'You have control'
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
