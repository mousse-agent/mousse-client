// The Actions panel of a thread's page (ThreadPanels.tsx): the quick actions of the thread's project, as the desktop's
// thread side card lists them (ActionsSection.tsx), each run with one tap and run as the desktop runs it
// (executeQuickAction.ts). "Send here" sends its message to this thread, or queues it while a turn runs; "New thread +
// send" starts a thread in the project named after the action, sends the message there and opens it; "Run command"
// opens a new terminal of the thread, types the command and shows that terminal. One action runs at a time on a
// computer, with a spinner while it runs and a check or the error after (quickActionRuns.ts). Actions are added and
// edited in Mousse on the computer.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { quickActionKindLabel, type QuickAction, type QuickActionKind } from '../../connection/quickActions'
import { terminalMessage } from '../../connection/terminals'
import { panelMessage } from '../../connection/threadPanels'
import { NetError } from '../../net/errors'
import { useComputer } from '../hooks/connection'
import { errorMessage } from '../hooks/useAsync'
import { Check, MessageSquare, MessageSquarePlus, RefreshCw, Terminal, Zap } from '../components/icons'
import { Button, IconButton, Spinner, TopBar } from '../components/primitives'
import { runQuickAction, useRunFeedback } from '../lib/quickActionRuns'
import { showTerminalNext } from './TerminalPanel'
import type { PanelBar } from './ThreadPanelViews'

function KindIcon({ kind }: { kind: QuickActionKind }) {
  if (kind === 'bash') return <Terminal size={22} />
  if (kind === 'send-new-chat') return <MessageSquarePlus size={22} />
  return <MessageSquare size={22} />
}

/** Names an action among all of a computer's: its project, then its id. */
const runKey = (projectId: string, actionId: string) => JSON.stringify([projectId, actionId])
const firstLine = (text: string) => text.trim().split('\n')[0]!.trim()
/** What to say when a run failed: the computer's reason where it gave one. */
const failure = (error: unknown, fallback: string) => (error instanceof NetError ? panelMessage(error, fallback) : errorMessage(error))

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
  /** Whether this phone may use the thread's terminals, which "Run command" needs. */
  terminals: boolean
  /** Shows the Terminal panel (a command just typed into a new terminal). */
  onOpenTerminal(): void
  /** Opens another thread (one an action just started). */
  onOpenThread(threadId: string): void
}

export function ActionsPanel({ nodeId, threadId, threadTitle, bar, terminals: canType, onOpenTerminal, onOpenThread }: ActionsPanelProps) {
  const { session, lists } = useComputer(nodeId)
  const api = session?.quickActions
  const thread = lists?.threads.find((entry) => entry.id === threadId)
  const projectId = thread?.projectId
  const projectName = projectId ? lists?.projects.find((entry) => entry.id === projectId)?.name : undefined
  const [actions, setActions] = useState<QuickAction[]>()
  const [error, setError] = useState<string>()
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    setActions(undefined)
    setError(undefined)
    if (!api || !projectId) return undefined
    let live = true
    api.list(projectId).then(
      (listed) => { if (live) setActions(listed) },
      (failed: unknown) => { if (live) setError(panelMessage(failed, 'Couldn’t read this project’s actions.')) },
    )
    return () => { live = false }
  }, [api, projectId, attempt])
  const reload = useCallback(() => setAttempt((count) => count + 1), [])

  const feedback = useRunFeedback(nodeId)
  const running = feedback?.phase === 'running'
  // An action that opens a thread or a terminal does so only while this panel is still shown.
  const shown = useRef(true)
  useEffect(() => {
    shown.current = true
    return () => { shown.current = false }
  }, [])

  const run = (action: QuickAction) => {
    if (running || !session || !projectId || (action.kind === 'bash' && !canType)) return
    const payload = action.payload.trim()
    void runQuickAction(nodeId, runKey(projectId, action.id), async () => {
      if (action.kind === 'bash') {
        const terminals = session.terminals
        if (!terminals) throw new Error(NO_TERMINALS)
        try {
          const ptyId = await terminals.create(threadId)
          await terminals.type(threadId, ptyId, `${payload}\r`)
          if (!shown.current) return
          showTerminalNext(nodeId, threadId, ptyId)
          onOpenTerminal()
        } catch (failed) {
          throw new Error(terminalMessage(failed))
        }
        return
      }
      if (action.kind === 'send-new-chat') {
        let created
        try {
          created = await session.createThread({ projectId, title: action.label.slice(0, 60) })
          await session.send(created.id, payload)
        } catch (failed) {
          throw new Error(failure(failed, 'Couldn’t start the thread.'))
        }
        if (shown.current) onOpenThread(created.id)
        return
      }
      // As the composer does: while a turn runs, the message waits in the thread's queue.
      try {
        if (await session.isTurnActive(threadId).catch(() => false)) await session.enqueue(threadId, payload)
        else await session.send(threadId, payload)
      } catch (failed) {
        throw new Error(failure(failed, 'Couldn’t send the message.'))
      }
    })
  }

  let body: ReactNode
  if (!lists) body = <div className="m-loading m-loading--late"><Spinner label="Loading actions" /></div>
  else if (!api) body = <Empty>This computer does not offer actions to phones.</Empty>
  else if (!projectId) body = <Empty>This thread isn’t in a project, so it has no actions.</Empty>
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
    body = <Empty>{`No actions for ${projectName ?? 'this project'} yet. Add them in Mousse on the computer, in Settings → Projects → Quick actions.`}</Empty>
  } else {
    body = (
      <>
        <ul className="m-files__list m-actions__list" aria-label="Actions">
          {actions.map((action) => {
            const own = feedback?.key === runKey(projectId, action.id) ? feedback : null
            const noTerminal = action.kind === 'bash' && !canType
            // A row blocked by another run stays focusable: aria-disabled, with taps ignored.
            const blocked = noTerminal || (running && own?.phase !== 'running')
            const detail = noTerminal ? NO_TERMINALS : `${quickActionKindLabel(action.kind)} · ${firstLine(action.payload)}`
            return (
              <li key={action.id}>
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
                {own?.phase === 'error' && <p className="m-actions__error" role="alert">{own.message}</p>}
              </li>
            )
          })}
        </ul>
        <p className="m-actions__hint">Add or change actions in Mousse on the computer, in Settings → Projects → Quick actions.</p>
      </>
    )
  }
  const refresh = api && projectId ? <IconButton label="Refresh actions" onClick={reload}><RefreshCw size={20} /></IconButton> : null
  return (
    <div className="m-screen m-panel">
      <TopBar leading={bar.leading} title="Actions" subtitle={threadTitle} trailing={<>{refresh}{bar.trailing}</>} />
      <div className="m-files__body" data-overscroll="">{body}</div>
    </div>
  )
}
