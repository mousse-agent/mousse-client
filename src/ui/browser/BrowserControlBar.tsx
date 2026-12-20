// Take control of a thread agent's browser from the Browser screen, and hand it back (`BrowserControl`): one bot | person
// switch in a small dock over the foot of the page (`ControlSwitch`), as the desktop's one take-over toggle. A hold
// taken with it is kept until the person presses again (no idle give-back). What happened to control is said in a short
// toast (`controlLine`).
import { useEffect, useRef, useState } from 'react'
import { BrowserControl, CONTROL_END_TEXT, type ControlState } from '../../connection/browserControl'
import type { BrowserSource, LiveBrowser } from '../../connection/threadPanels'
import { Bot, Monitor, User } from '../components/icons'
import { Spinner } from '../components/primitives'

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
  // Whether the person wants control, for this session only: a new watch of the same session (Restart view, Desktop
  // site) takes it anew, kept as it was (taken with the switch); another session never does.
  const wanted = useRef<{ panels: BrowserSource; value: boolean; kept?: boolean }>({ panels, value: false })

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
        wanted.current = { panels, value: next.phase === 'held' || next.phase === 'taking', kept: next.kept === true }
        setState(next)
      },
    })
    setMade({ panels, viewId, control })
    setState(control.current)
    if (wanted.current.panels === panels && wanted.current.value) void control.take({ keep: wanted.current.kept === true })
    return () => {
      const keep = control.current.phase === 'held' || control.current.phase === 'taking'
      const kept = control.current.kept === true
      control.dispose()
      wanted.current = { panels, value: keep, kept }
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

/**
 * What to say of control in a short toast, if anything: why it went back, that someone else has it, that the page can't
 * be reached, or why a take or Resume didn't go. The switch shows who has the page, so a hand back the person made
 * needs no words. A computer that never lets this phone use the page shows an eye in the address instead.
 */
export function controlLine(state: ControlState): string | undefined {
  if (state.phase === 'unsupported') return undefined
  // While held, a Resume that did not go says why (the person still has control).
  if (state.phase === 'held') return state.health === 'unreachable' ? 'Can’t reach the page' : state.note
  if (state.phase === 'elsewhere') return IN_USE_ELSEWHERE_TEXT
  if (state.note) return state.note
  if (state.ended && state.ended !== 'released') return CONTROL_END_TEXT[state.ended]
  return undefined
}

export const IN_USE_ELSEWHERE_TEXT = 'In use on another device'

/** Who has the page, as the switch shows it: the agent, this phone, or the person on another device or window. */
export type SwitchSide = 'agent' | 'you' | 'elsewhere'

export interface ControlSwitchProps {
  handle: BrowserControlHandle
  /** The agent asked for a person on the page shown: handing back answers it (Resume). */
  asks?: boolean
  /** Handing back answers the agent's ask (the computer takes a deliberate Resume); undefined gives the hold back. */
  resume?: { busy: boolean; run(): void }
  /** Ring the person side: the agent needs you, or a tap on the page that isn't yours yet. */
  ring?: boolean
}

/** Who has the page, as the switch shows it. */
export function switchSide(state: ControlState): SwitchSide {
  if (state.phase === 'held') return 'you'
  if (state.phase === 'elsewhere') return 'elsewhere'
  return 'agent'
}

/**
 * The bot | person switch: icons only, the active side filled. Person takes control (Take over while someone else has
 * the page), kept until the person presses the bot side, which hands it back, or answers the agent's ask (Resume) when
 * it asked. Nothing shows where this phone can only watch the page.
 */
export function ControlSwitch({ handle, asks = false, resume, ring = false }: ControlSwitchProps) {
  const { state, control } = handle
  if (!control || state.phase === 'unsupported') return null
  const side = switchSide(state)
  const taking = state.phase === 'taking'
  const resuming = resume?.busy === true
  const answers = side === 'you' && (asks || Boolean(resume))
  const botLabel = side === 'you' ? (answers ? 'Resume agent' : 'Hand back to the agent') : side === 'elsewhere' ? 'In use on another device' : 'The agent has control'
  const personLabel = side === 'you' ? 'You have control' : taking ? 'Taking control…' : side === 'elsewhere' ? 'Take over' : 'Take control'
  const handBack = () => {
    if (side !== 'you' || resuming) return
    if (resume) resume.run()
    else control.release()
  }
  const take = () => {
    if (side === 'you' || taking) return
    void (side === 'elsewhere' ? control.takeOver({ keep: true }) : control.take({ keep: true }))
  }
  return (
    <div className="m-browser__switch" role="group" aria-label="Who uses the page" data-side={side}>
      <button type="button" className="m-browser__side" data-side="bot" aria-pressed={side !== 'you'} aria-label={botLabel} title={botLabel}
        disabled={taking || resuming} data-answers={answers || undefined} onClick={handBack}>
        {resuming ? <Spinner size={18} /> : side === 'elsewhere' ? <Monitor size={20} /> : <Bot size={20} />}
        {answers && !resuming && <span className="m-browser__side-dot" aria-hidden="true" />}
      </button>
      <button type="button" className="m-browser__side" data-side="person" aria-pressed={side === 'you'} aria-label={personLabel} title={personLabel}
        disabled={taking || resuming} aria-busy={taking || undefined} data-ring={(ring && side !== 'you') || undefined} onClick={take}>
        {taking ? <Spinner size={18} /> : <User size={20} />}
      </button>
    </div>
  )
}
