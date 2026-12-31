// What an agent's `secret_request` puts in the thread: a slim row ("Enter"), and a sheet with what is asked and why, one
// masked box whose placeholder is the expected format, and Decline or Save. Once answered (here or on any device) the
// row collapses to one quiet line. The value lives only in the sheet's box until Save, which empties the box at once; it
// then lives only in the sender's try (`SecretAnswerSender`) and is never drawn, put in a status, toast or error. While
// the box is on screen the app is kept out of screenshots and the app switcher (`holdPrivateScreen`). It is kept for
// 24 hours, the desktop's default.
import { useEffect, useRef, useState } from 'react'
import {
  DEFAULT_SECRET_KEEP,
  SECRET_DAY_MS,
  keepDurationText,
  secretValueProblem,
  type SecretAnswerStatus,
  type SecretChoice,
  type SecretRequestView,
} from '../../connection/secretRequests'
import { BOX_RANK, BoxRow, type BoxBarItem } from '../components/BoxBar'
import { Check, ExternalLink, Eye, EyeOff, Lock, X } from '../components/icons'
import { Button } from '../components/primitives'
import { Sheet } from '../components/Sheet'
import { holdPrivateScreen, onAppHidden, revealAllowed } from '../lib/privateScreen'

export const answerSecretOn = (computer?: string): string => `Answer it on ${computer?.trim() || 'the computer'}.`

export interface SecretRequestCardProps {
  request: SecretRequestView
  status?: SecretAnswerStatus
  /** The computer offers "Use saved". */
  useSaved?: boolean
  computerName?: string
  onAnswer(choice: SecretChoice): void
  /** A fresh read of the computer's list no longer has it (answered elsewhere, or ended): nothing more can be typed. */
  gone?: boolean
  /** A row of the bar above the message box (components/BoxBar.tsx), in place of a card of its own. */
  inBar?: boolean
}

function delayText(delay: NonNullable<SecretAnswerStatus['delay']>, computer: string): string {
  if (delay === 'busy') return `${computer} is busy`
  if (delay === 'offline') return `${computer} is offline`
  return `${computer} has not taken it yet`
}

/** What the card says of its answer, and how: calm (`status`) or a real refusal (`alert`). Never holds the value. */
export function secretStatusLine(request: SecretRequestView, status: SecretAnswerStatus | undefined, computerName?: string): { text: string; tone: 'status' | 'alert' } | undefined {
  const computer = computerName?.trim() || 'The computer'
  if (!status) return undefined
  if (status.sending) {
    return { text: status.delay ? `Not sent yet: ${delayText(status.delay, computer)}, Mousse keeps trying.` : 'Sending…', tone: 'status' }
  }
  const outcome = status.outcome
  if (!outcome) return undefined
  if (outcome.ok) {
    if (outcome.kind === 'decline') return { text: 'Declined. Nothing was stored.', tone: 'status' }
    if (outcome.kind === 'use_saved') return { text: `Saved. Using the saved ${outcome.name ?? request.name}.`, tone: 'status' }
    return { text: `Saved. Kept out of the chat as ${outcome.name ?? request.name}.`, tone: 'status' }
  }
  switch (outcome.reason) {
    case 'closed': return { text: 'No longer waiting.', tone: 'status' }
    case 'answer_on_computer': return { text: answerSecretOn(computerName), tone: 'status' }
    case 'not_sent': return { text: `Not sent: ${delayText(outcome.delay, computer)}. Try again.`, tone: 'status' }
    case 'uncertain': return { text: `Not sure it arrived: ${computer} did not confirm it. Try again; it is kept once.`, tone: 'status' }
    case 'refused': return { text: outcome.message, tone: 'alert' }
  }
}

/** Whether the request is settled for this card: nothing more to type. */
const settled = (status: SecretAnswerStatus | undefined): boolean =>
  !!status?.outcome && (status.outcome.ok || status.outcome.reason === 'closed' || status.outcome.reason === 'answer_on_computer')

/** The one quiet line a settled request leaves in the chat. */
function collapsedLine(request: SecretRequestView, status: SecretAnswerStatus | undefined, gone: boolean, computerName?: string): { text: string; mark: 'check' | 'x' | 'none' } | undefined {
  const outcome = status?.outcome
  if (outcome?.ok) {
    if (outcome.kind === 'decline') return { text: `${request.label} · declined`, mark: 'x' }
    return { text: `${request.label} saved`, mark: 'check' }
  }
  if (outcome && !outcome.ok && outcome.reason === 'answer_on_computer') return { text: `${request.label} · ${answerSecretOn(computerName)}`, mark: 'none' }
  if ((outcome && !outcome.ok && outcome.reason === 'closed') || (gone && !status?.sending)) return { text: `${request.label} · no longer waiting`, mark: 'none' }
  return undefined
}

export function SecretRequestCard({ request, status, useSaved, computerName, onAnswer, gone = false, inBar = false }: SecretRequestCardProps) {
  const [open, setOpen] = useState(false)
  const [value, setValue] = useState('')
  const [shown, setShown] = useState(false)
  const [problem, setProblem] = useState<string>()
  const sending = !!status?.sending
  const collapsed = collapsedLine(request, status, gone, computerName)
  const canReveal = revealAllowed()
  const computer = computerName?.trim() || 'the computer'
  const clear = (): void => {
    setValue('')
    setShown(false)
  }
  // Settled, or gone from the computer's list: the sheet closes and what was typed goes with it.
  const done = settled(status) || (gone && !sending)
  useEffect(() => {
    if (!done) return
    setOpen(false)
    clear()
  }, [done])

  const close = (): void => {
    setOpen(false)
    clear()
    setProblem(undefined)
  }

  const save = (): void => {
    const why = secretValueProblem(value)
    if (why) {
      setProblem(why)
      return
    }
    const given = value
    // The box empties and masks again before anything is sent.
    close()
    onAnswer({ kind: 'value', value: given, keep: DEFAULT_SECRET_KEEP })
  }

  const decline = (): void => {
    close()
    onAnswer({ kind: 'decline' })
  }

  const said = secretStatusLine(request, status, computerName)
  // Only lines about an answer on its way or one that did not get through; settled ones collapse instead.
  const note = !collapsed && said ? said : undefined

  if (collapsed) {
    if (inBar) {
      const Mark = collapsed.mark === 'check' ? Check : collapsed.mark === 'x' ? X : Lock
      return <BoxRow testId="secret-request-done" label="Secret" tone={collapsed.mark === 'check' ? 'success' : 'quiet'} icon={<Mark size={16} />} title={collapsed.text} news="status" />
    }
    return (
      <p className="m-secret-row m-secret-row--done" data-testid="secret-request-done" role="status">
        {collapsed.mark === 'check' && <Check size={13} className="m-secret-row__check" aria-hidden />}
        {collapsed.mark === 'x' && <X size={13} aria-hidden />}
        <span className="m-secret-row__done-text">{collapsed.text}</span>
      </p>
    )
  }

  const sub = note ? note.text : request.detached ? 'You can still enter it' : inBar ? 'Waiting for you to enter it' : 'The agent is waiting for it'
  return (
    <>
      {inBar ? <BoxRow testId="secret-request-card" label="Secret" tone={note?.tone === 'alert' ? 'danger' : 'warning'} icon={<Lock size={16} />} title={request.label} detail={sub} go="Enter" onOpen={() => setOpen(true)} />
        : <button type="button" className="m-secret-row" data-testid="secret-request-card" onClick={() => setOpen(true)} aria-haspopup="dialog">
        <Lock size={16} className="m-secret-row__lock" aria-hidden />
        <span className="m-secret-row__text">
          <span className="m-secret-row__label">{request.label}</span>
          <span className={`m-secret-row__sub${note?.tone === 'alert' ? ' m-secret-row__sub--alert' : ''}`}>{sub}</span>
        </span>
        <span className="m-secret-row__enter">Enter</span>
      </button>}
      <Sheet
        open={open}
        onClose={close}
        swipeToClose
        title={<span className="m-secret-sheet__title"><Lock size={16} className="m-secret-row__lock" aria-hidden />{request.label}</span>}
        footer={
          <div className="m-secret-sheet__actions">
            <Button variant="ghost" block onClick={decline} disabled={sending}>Decline</Button>
            <Button variant="primary" block onClick={save} disabled={sending || value.length === 0}>Save</Button>
          </div>
        }
      >
        <div className="m-secret-sheet" data-testid="secret-request-sheet">
          {request.reason && <p className="m-secret-sheet__reason">{request.reason}</p>}
          {request.link && (
            <a className="m-secret-sheet__link" href={request.link} target="_blank" rel="noopener noreferrer">
              Create one <ExternalLink size={12} aria-hidden />
            </a>
          )}
          {/* Stays, emptied and masked, while the sheet slides away: the app is private until it is gone. */}
          <SecretBox
            value={value}
            shown={shown && canReveal}
            label={request.label}
            placeholder={request.format || 'Paste or type the secret'}
            disabled={sending}
            canReveal={canReveal}
            onChange={(next) => { setValue(next); setProblem(undefined) }}
            onToggle={() => setShown((current) => !current)}
            onSubmit={save}
            onLeave={clear}
          />
          <p className="m-secret-sheet__note">Kept on {computer} for {keepDurationText(SECRET_DAY_MS)} as <code>{request.name}</code>. The agent never sees it.</p>
          {problem && <p className="m-tl-question__notice m-tl-question__notice--alert" role="alert">{problem}</p>}
          {request.savedExists && useSaved && (
            <button type="button" className="m-secret-sheet__saved" disabled={sending} onClick={() => { close(); onAnswer({ kind: 'use_saved' }) }}>
              Use saved {request.name}
            </button>
          )}
        </div>
      </Sheet>
    </>
  )
}

interface SecretBoxProps {
  value: string
  shown: boolean
  label: string
  placeholder: string
  disabled: boolean
  canReveal: boolean
  onChange(value: string): void
  onToggle(): void
  onSubmit(): void
  onLeave(): void
}

/** The masked box. While it is on screen, a sheet sliding away included, the window is secure; leaving the app empties it. */
function SecretBox({ value, shown, label, placeholder, disabled, canReveal, onChange, onToggle, onSubmit, onLeave }: SecretBoxProps) {
  const leave = useRef(onLeave)
  leave.current = onLeave
  useEffect(() => holdPrivateScreen(), [])
  useEffect(() => onAppHidden(() => leave.current()), [])
  return (
    <form className="m-secret-sheet__field" onSubmit={(event) => { event.preventDefault(); onSubmit() }}>
      <input
        className="m-secret-sheet__input"
        type={shown ? 'text' : 'password'}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        aria-label={label}
        placeholder={placeholder}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        data-private="true"
        disabled={disabled}
      />
      {canReveal && (
        <button type="button" className="m-secret-sheet__eye" onClick={onToggle} aria-label={shown ? 'Hide the secret' : 'Show the secret'} aria-pressed={shown}>
          {shown ? <EyeOff size={16} aria-hidden /> : <Eye size={16} aria-hidden />}
        </button>
      )}
    </form>
  )
}

export interface ThreadSecretRequestsProps {
  requests: readonly SecretRequestView[]
  status: Readonly<Record<string, SecretAnswerStatus>>
  /** Undefined while unknown; `offered: false` for a computer that takes no answer from a phone. */
  support?: { offered: boolean; useSaved: boolean }
  /** Waiting `secret_request` calls of the newest turn, shown as "Answer it on …" where the computer can't take one. */
  elsewhere: readonly { id: string; label: string }[]
  computerName?: string
  /** The computer and thread shown (`nodeId:threadId`): cards from another one are never kept or shown. */
  scope: string
  threadId: string
  /** Nobody works here now: only open cards stay, and one whose answer came too late, so that is not missed. */
  idle?: boolean
  /** Answers a request, with the request's own thread. */
  onAnswer(request: SecretRequestView, choice: SecretChoice): void
}

/** Every request seen in this thread: open ones, and ended ones (here, on another device, or expired). */
function useSeenRequests({ requests, status, support, scope, threadId, idle }: Pick<ThreadSecretRequestsProps, 'requests' | 'status' | 'support' | 'scope' | 'threadId' | 'idle'>): { request: SecretRequestView; gone: boolean }[] {
  // The cards seen in this thread of this computer, kept after they settle: started over when the thread changes.
  const seen = useRef<{ scope: string; cards: Map<string, SecretRequestView> }>({ scope, cards: new Map() })
  if (seen.current.scope !== scope) seen.current = { scope, cards: new Map() }
  const own = requests.filter((request) => request.threadId === threadId)
  for (const request of own) seen.current.cards.set(request.requestId, request)
  if (support && !support.offered) return []
  const open = new Set(own.map((request) => request.requestId))
  if (idle) {
    for (const id of [...seen.current.cards.keys()]) {
      if (!open.has(id) && !status[id]?.sending && status[id]?.outcome?.ok !== false) seen.current.cards.delete(id)
    }
  }
  return [...seen.current.cards.values()].filter((request) => request.threadId === threadId).map((request) => ({ request, gone: !open.has(request.requestId) }))
}

/** The thread's secret cards: one per open request, kept after it settles so its last line stays readable. */
export function ThreadSecretRequests(props: ThreadSecretRequestsProps) {
  const { status, support, elsewhere, computerName, onAnswer } = props
  const seen = useSeenRequests(props)
  if (support && !support.offered) {
    return (
      <>
        {elsewhere.map((call) => (
          <p key={call.id} className="m-secret-row m-secret-row--done" data-testid="secret-request-elsewhere">
            <Lock size={13} className="m-secret-row__lock" aria-hidden />
            <span className="m-secret-row__done-text">{call.label} · {answerSecretOn(computerName)}</span>
          </p>
        ))}
      </>
    )
  }
  return (
    <>
      {seen.map(({ request, gone }) => (
        <SecretRequestCard key={request.requestId} request={request} status={status[request.requestId]} useSaved={support?.useSaved} computerName={computerName} gone={gone}
          onAnswer={(choice) => onAnswer(request, choice)}
        />
      ))}
    </>
  )
}

/** The same requests as rows of the bar above a bot's message box. One that is settled goes last: it waits on nobody. */
export function useSecretRows(props: ThreadSecretRequestsProps): BoxBarItem[] {
  const { status, support, elsewhere, computerName, onAnswer } = props
  const seen = useSeenRequests(props)
  if (support && !support.offered) {
    return elsewhere.map((call) => ({
      key: `secret:${call.id}`, rank: BOX_RANK.asks,
      row: <BoxRow testId="secret-request-elsewhere" label="Secret" tone="warning" icon={<Lock size={16} />} title={call.label} detail={answerSecretOn(computerName)} news="status" />,
    }))
  }
  return seen.map(({ request, gone }) => ({
    key: `secret:${request.requestId}`,
    rank: collapsedLine(request, status[request.requestId], gone) ? BOX_RANK.done : BOX_RANK.asks,
    row: <SecretRequestCard inBar request={request} status={status[request.requestId]} useSaved={support?.useSaved} computerName={computerName} gone={gone} onAnswer={(choice) => onAnswer(request, choice)} />,
  }))
}
