// The Actions panel of a thread's page (ThreadPanels.tsx): the quick actions the desktop's thread side card shows
// (ActionsSection.tsx), the window's own for every project and the project's, each run with one tap and run as the
// desktop runs it (executeQuickAction.ts). "Send here" sends its message to this thread, or queues it while a turn
// runs; "New thread + send" starts a thread named after the action (in the project, for a project's action), sends the
// message there and opens it; "Run command" opens a new terminal of the thread, types the command and shows that
// terminal. One action runs at a time on a computer, with a spinner while it runs and a check or the error after
// (quickActionRuns.ts). Actions are added and edited in Mousse on the computer.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { quickActionKindLabel, type QuickAction, type QuickActionKind, type ThreadQuickActions } from '../../connection/quickActions'
import { terminalMessage } from '../../connection/terminals'
import { panelMessage } from '../../connection/threadPanels'
import { NetError } from '../../net/errors'
import type { ComputerSession } from '../../connection/types'
import { composerSend } from '../lib/composerSend'
import { useComputer } from '../hooks/connection'
import { errorMessage } from '../hooks/useAsync'
import { Check, ChevronDown, ChevronUp, MessageSquare, MessageSquarePlus, RefreshCw, Terminal, Zap } from '../components/icons'
import { Button, IconButton, Notice, Spinner, TopBar } from '../components/primitives'
import { QuickActionError, runQuickAction, useRunFeedback, type RunLeftOpen } from '../lib/quickActionRuns'
import { showTerminalNext } from './TerminalPanel'
import type { PanelBar } from './ThreadPanelViews'

function KindIcon({ kind }: { kind: QuickActionKind }) {
  if (kind === 'bash') return <Terminal size={22} />
  if (kind === 'send-new-chat') return <MessageSquarePlus size={22} />
  return <MessageSquare size={22} />
}

/** Names an action among all of a computer's: its project (none for one for every project), then its id. */
const runKey = (action: QuickAction) => JSON.stringify([action.projectId ?? null, action.id])
const linesOf = (text: string) => text.trim().split('\n')
/** The first line of a message or command, and how many more it has. */
const summary = (text: string) => {
  const lines = linesOf(text)
  return lines.length > 1 ? `${lines[0]!.trim()} (+${lines.length - 1} more ${lines.length === 2 ? 'line' : 'lines'})` : lines[0]!.trim()
}
/** What to say when a run failed: the computer's reason where it gave one. */
const failure = (error: unknown, fallback: string) => (error instanceof NetError ? panelMessage(error, fallback) : errorMessage(error))

/** How long a "New thread + send" waits for the computer to start the new thread with its message. */
export const NEW_THREAD_SEND_WAIT_MS = 90_000

/**
 * Whether the computer took a new thread's first message within `ms`: the thread holds a message from the person, or the
 * computer's lists show a turn of it. (A thread with its own title counts as started in the lists from the moment it is
 * made, so that is no sign.)
 */
function firstMessageTaken(session: ComputerSession, threadId: string, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false
    const stops: Array<() => void> = []
    const finish = (taken: boolean) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      for (const stop of stops) stop()
      resolve(taken)
    }
    const timer = setTimeout(() => finish(false), ms)
    const stopLists = session.watchLists({ lists: (lists) => { if (lists.status[threadId]) finish(true) } })
    if (settled) stopLists()
    else stops.push(stopLists)
    const opening = session.openThread(threadId, (items) => { if (items.some((item) => item.role === 'user')) finish(true) })
    opening.catch(() => undefined)
    if (settled) opening.release()
    else stops.push(opening.release)
  })
}

/** Why the computer's actions for every project are not in the list: its Mousse predates the read that brings them. */
const OUTDATED = 'Update Mousse on the computer to see its actions for every project here too, such as Commit and push.'

/** Why a command cannot run from this phone: it opens a terminal, and terminals are not open to it. */
export const NO_TERMINALS = 'Terminals aren’t open to this phone'

function Empty({ children }: { children: ReactNode }) {
  return <div className="m-files__state"><Zap size={28} aria-hidden="true" /><p>{children}</p></div>
}

export interface ActionsPanelProps {
  nodeId: string
  threadId: string
  threadTitle: string
  bar: PanelBar
  /** The page is on its way out (Back was pressed): an action that ends now opens nothing. */
  closing?: boolean
  /** Whether this phone may use the thread's terminals, which "Run command" needs. */
  terminals: boolean
  /** Shows the Terminal panel (a command just typed into a new terminal). */
  onOpenTerminal(): void
  /** Opens another thread (one an action just started). */
  onOpenThread(threadId: string): void
}

export function ActionsPanel({ nodeId, threadId, threadTitle, bar, closing = false, terminals: canType, onOpenTerminal, onOpenThread }: ActionsPanelProps) {
  const { session, lists } = useComputer(nodeId)
  const api = session?.quickActions
  const thread = lists?.threads.find((entry) => entry.id === threadId)
  const projectId = thread?.projectId
  const known = Boolean(lists)
  const [listed, setListed] = useState<ThreadQuickActions>()
  const [error, setError] = useState<string>()
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    setListed(undefined)
    setError(undefined)
    if (!api || !known) return undefined
    let live = true
    api.list({ threadId, ...(projectId ? { projectId } : {}) }).then(
      (answer) => { if (live) setListed(answer) },
      (failed: unknown) => { if (live) setError(panelMessage(failed, 'Couldn’t read this thread’s actions.')) },
    )
    return () => { live = false }
  }, [api, known, threadId, projectId, attempt])
  const reload = useCallback(() => setAttempt((count) => count + 1), [])

  const feedback = useRunFeedback(nodeId)
  // One action runs at a time on a computer; its spinner, check and errors show in the thread it was run in only.
  const running = feedback.run?.phase === 'running'
  const progress = feedback.run?.threadId === threadId ? feedback.run : null
  const errorsHere = feedback.errors.filter((entry) => entry.threadId === threadId)
  // An action that opens a thread or a terminal does so only while this panel is still shown: not once it is gone, nor
  // while it slides out after Back.
  const shown = useRef(!closing)
  useLayoutEffect(() => {
    shown.current = !closing
    return () => { shown.current = false }
  }, [closing])

  // Actions whose whole message or command is shown, by `runKey`: one of several lines shows its first until opened.
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
  const toggle = (key: string) => setExpanded((current) => {
    const next = new Set(current)
    if (!next.delete(key)) next.add(key)
    return next
  })

  /**
   * The button that opens what a run that failed partway left open: the thread it started, from any thread; the terminal
   * it opened, only in the thread it ran in, whose terminals it is among.
   */
  const reopen = (left: RunLeftOpen | undefined): ReactNode => {
    if (!left) return null
    if ('thread' in left) return <button type="button" className="m-actions__open" onClick={() => onOpenThread(left.thread)}>Open the thread</button>
    if (left.threadId !== threadId) return null
    const open = () => {
      showTerminalNext(nodeId, threadId, left.terminal)
      onOpenTerminal()
    }
    return <button type="button" className="m-actions__open" onClick={open}>Open the terminal</button>
  }

  const run = (tapped: QuickAction) => {
    if (running || closing || !session || !api || (tapped.kind === 'bash' && !canType)) return
    const key = runKey(tapped)
    void runQuickAction(nodeId, threadId, key, async () => {
      // The list may be older than the computer's: the action is read again there, and one removed or changed since is
      // not run. The list then shows the computer's actions as they are now.
      let fresh: ThreadQuickActions
      try {
        fresh = await api.list({ threadId, ...(projectId ? { projectId } : {}) })
      } catch (failed) {
        throw new Error(failure(failed, 'Couldn’t check this action on the computer.'))
      }
      const action = fresh.actions.find((entry) => runKey(entry) === runKey(tapped))
      if (!action || action.kind !== tapped.kind || action.payload !== tapped.payload) {
        if (shown.current) setListed(fresh)
        throw new Error(action ? 'This action changed on the computer. Check it, then tap it again.' : 'This action was removed on the computer.')
      }
      const payload = action.payload.trim()
      if (action.kind === 'bash') {
        const terminals = session.terminals
        if (!terminals) throw new Error(NO_TERMINALS)
        let ptyId: string
        try {
          ptyId = await terminals.create(threadId)
        } catch (failed) {
          throw new Error(terminalMessage(failed))
        }
        try {
          await terminals.type(threadId, ptyId, `${payload}\r`)
        } catch (failed) {
          // The terminal is open, and the command may have reached it: it is offered, not opened again by a retry.
          throw new QuickActionError(`${terminalMessage(failed)} Check the new terminal before running this again.`, { terminal: ptyId, threadId })
        }
        if (!shown.current) return
        showTerminalNext(nodeId, threadId, ptyId)
        onOpenTerminal()
        return
      }
      if (action.kind === 'send-new-chat') {
        let created
        try {
          // As the desktop: a project's action starts the thread in the thread's project; one for every project starts
          // it in none.
          created = await session.createThread({ projectId: action.projectId && projectId ? projectId : '', title: action.label.slice(0, 60) })
        } catch (failed) {
          // A computer that made the thread but could not take its first message says so in its own words.
          throw new Error(failed instanceof NetError && failed.code === 'upgrade_required' ? failed.message : failure(failed, 'Couldn’t start the thread.'))
        }
        // The thread is there: a refusal of its message offers it, to send from, rather than a retry starting another.
        try {
          await session.send(created.id, payload)
        } catch (failed) {
          throw new QuickActionError(`Started “${created.title}”, but its message wasn’t sent. ${failure(failed, 'Send it from the thread.')}`, { thread: created.id })
        }
        // Until the computer has the message the run goes on, so a second tap cannot start a second thread; one it does
        // not have after a long while is offered to check, never taken for sent.
        if (!(await firstMessageTaken(session, created.id, NEW_THREAD_SEND_WAIT_MS)))
          throw new QuickActionError(`“${created.title}” is still sending its message. Check the thread.`, { thread: created.id })
        if (shown.current) onOpenThread(created.id)
        return
      }
      // As pressing Send with these words typed in this thread's composer: sent, queued behind a running reply or
      // waiting messages, or steered into the reply, as the send setting in Settings says (composerSend.ts).
      const sendHere = composerSend(nodeId, threadId)
      if (!sendHere) throw new Error('Open the thread to send this message.')
      if (!(await sendHere(payload))) throw new Error('Couldn’t send the message. The thread says why.')
    })
  }

  const actions = listed?.actions
  // An older computer answers its projects' actions only.
  const outdated = listed?.missing === 'outdated'
  // A run's error shows under its row, each failed run's apart; one whose action is no longer listed (removed on the
  // computer) shows above, with what the run left open still offered.
  const listedKeys = actions ? new Set(actions.map(runKey)) : undefined
  const orphans = listedKeys ? errorsHere.filter((entry) => !listedKeys.has(entry.key)) : []
  let body: ReactNode
  if (!lists) body = <div className="m-loading m-loading--late"><Spinner label="Loading actions" /></div>
  else if (!api) body = <Empty>This computer does not offer actions to phones.</Empty>
  else if (error) {
    body = (
      <div className="m-files__state" role="alert">
        <Zap size={28} aria-hidden="true" />
        <p>{error}</p>
        <Button variant="ghost" onClick={reload}>Try again</Button>
      </div>
    )
  } else if (!actions) body = <div className="m-loading m-loading--late"><Spinner label="Loading actions" /></div>
  else if (!actions.length) {
    body = (
      <>
        <Empty>{outdated && !projectId ? 'This thread isn’t in a project, so it has no project actions.' : 'No actions for this thread yet. Add them in Mousse on the computer.'}</Empty>
        {outdated && <p className="m-actions__hint">{OUTDATED}</p>}
      </>
    )
  } else {
    body = (
      <>
        <ul className="m-files__list m-actions__list" aria-label="Actions">
          {actions.map((action) => {
            const own = progress?.key === runKey(action) ? progress : null
            const errors = errorsHere.filter((entry) => entry.key === runKey(action))
            const noTerminal = action.kind === 'bash' && !canType
            // A row blocked by another run stays focusable: aria-disabled, with taps ignored.
            const blocked = noTerminal || (running && own?.phase !== 'running')
            const key = runKey(action)
            const detail = noTerminal ? NO_TERMINALS : `${quickActionKindLabel(action.kind)} · ${summary(action.payload)}`
            // A message or command of several lines can be read whole before it runs.
            const long = linesOf(action.payload).length > 1
            const open = expanded.has(key)
            const what = action.kind === 'bash' ? 'command' : 'message'
            return (
              <li key={key}>
                <div className="m-actions__item">
                  <button
                    type="button"
                    className="m-files__row m-actions__row"
                    aria-disabled={blocked || running || undefined}
                    data-blocked={blocked || undefined}
                    {...(running && !own ? { 'aria-description': 'An action is running' } : {})}
                    onClick={() => run(action)}
                  >
                    <span className="m-files__icon" aria-hidden="true"><KindIcon kind={action.kind} /></span>
                    <span className="m-files__name">
                      {action.label}
                      <small className="m-diff__folder">{detail}</small>
                    </span>
                    {own?.phase === 'running' && <Spinner size={18} label="Running" />}
                    {own?.phase === 'done' && <Check size={18} className="m-actions__done" role="img" aria-label="Done" />}
                  </button>
                  {long && (
                    <IconButton label={`${open ? 'Hide' : 'Show'} the whole ${what} of ${action.label}`} aria-expanded={open} onClick={() => toggle(key)}>
                      {open ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
                    </IconButton>
                  )}
                </div>
                {long && open && <pre className="m-actions__payload" aria-label={`The whole ${what} of ${action.label}`}>{action.payload.trim()}</pre>}
                {errors.map((entry) => (
                  <div key={entry.id} className="m-actions__error" role="alert">
                    <p>{entry.message}</p>
                    {reopen(entry.open)}
                  </div>
                ))}
              </li>
            )
          })}
        </ul>
        <p className="m-actions__hint">{outdated ? OUTDATED : 'Add or change actions in Mousse on the computer.'}</p>
      </>
    )
  }
  const refresh = api && known ? <IconButton label="Refresh actions" onClick={reload}><RefreshCw size={20} /></IconButton> : null
  return (
    <div className="m-screen m-panel">
      <TopBar leading={bar.leading} title="Actions" subtitle={threadTitle} trailing={<>{refresh}{bar.trailing}</>} />
      <div className="m-files__body" data-overscroll="">
        {orphans.length > 0 && (
          <div className="m-actions__orphan">
            {orphans.map((entry) => <Notice key={entry.id}>{entry.message}{reopen(entry.open)}</Notice>)}
          </div>
        )}
        {body}
      </div>
    </div>
  )
}
