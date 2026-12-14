// The card an agent's `secret_request` puts in the thread, after the desktop's (mousse
// `src/renderer/components/secrets/SecretRequestCard.tsx`): what is asked and why, a masked box, how long it is kept,
// and Save securely or Decline. The value lives only in this card's box until Save, which empties the box at once; it
// then lives only in the sender's try (`SecretAnswerSender`) and is never drawn, put in a status, toast or error. While
// the box is on screen the app is kept out of screenshots and the app switcher (`holdPrivateScreen`).
import { useEffect, useId, useRef, useState } from 'react'
import {
  DEFAULT_SECRET_KEEP,
  SECRET_KEEPS,
  secretKeepLabel,
  secretKeepLine,
  secretValueProblem,
  type SecretAnswerStatus,
  type SecretChoice,
  type SecretKeep,
  type SecretRequestView,
} from '../../connection/secretRequests'
import { ExternalLink, Eye, EyeOff, Lock } from '../components/icons'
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

export function SecretRequestCard({ request, status, useSaved, computerName, onAnswer, gone = false }: SecretRequestCardProps) {
  const [value, setValue] = useState('')
  const [shown, setShown] = useState(false)
  const [keep, setKeep] = useState<SecretKeep>(DEFAULT_SECRET_KEEP)
  const [problem, setProblem] = useState<string>()
  const ids = useId()
  const sending = !!status?.sending
  // Settled here, or gone from the computer's list since (answered on another device): the box and actions retire,
  // while a line this card already said stays readable.
  const done = settled(status) || (gone && !status?.sending)
  const said = secretStatusLine(request, status, computerName)
  const line = gone && !status?.sending && !settled(status) ? { text: 'No longer waiting.', tone: 'status' as const } : said
  const canReveal = revealAllowed()
  // Each clear (Save, Decline, leaving the app) starts a new paste generation: a clipboard read still running then is
  // dropped when it finishes, so it can't put the secret back.
  const pasteGeneration = useRef(0)
  const clear = (): void => {
    pasteGeneration.current += 1
    setValue('')
    setShown(false)
  }
  // The box retires (settled, or gone from the computer's list): what was typed goes with it, and a clipboard read
  // still on its way is dropped, so nothing of a secret stays behind a card that only shows its last line.
  useEffect(() => {
    if (!done) return
    pasteGeneration.current += 1
    setValue('')
    setShown(false)
  }, [done])

  const save = (): void => {
    const why = secretValueProblem(value)
    if (why) {
      setProblem(why)
      return
    }
    const given = value
    // The box empties and masks again before anything is sent.
    clear()
    setProblem(undefined)
    onAnswer({ kind: 'value', value: given, keep })
  }

  const paste = async (): Promise<void> => {
    const generation = pasteGeneration.current
    try {
      const text = await navigator.clipboard.readText()
      if (generation !== pasteGeneration.current) return
      // Kept exactly as copied, as a typed value is (the desktop's rule): the computer checks it.
      if (text) setValue(text)
      setProblem(undefined)
    } catch {
      if (generation !== pasteGeneration.current) return
      setProblem('Mousse can’t read the clipboard. Press and hold the box to paste.')
    }
  }

  return (
    <section className="m-tl-question m-secret-card" data-needs={request.requestId} aria-labelledby={`${ids}-title`} aria-describedby={`${ids}-reason`} data-testid="secret-request-card">
      <header className="m-tl-question__header">
        <Lock size={14} aria-hidden />
        <span className="m-tl-question__title" id={`${ids}-title`}>{request.detached ? `Waiting for your secret: ${request.label}` : request.label}</span>
      </header>
      <p className="m-secret-card__name">Kept as {request.name}</p>
      {request.reason && <p className="m-secret-card__reason" id={`${ids}-reason`}>{request.reason}</p>}
      {(request.format || request.link) && (
        <p className="m-secret-card__meta">
          {request.format && <span>Expected: {request.format}</span>}
          {request.link && (
            <a href={request.link} target="_blank" rel="noopener noreferrer">
              Create one <ExternalLink size={12} aria-hidden />
            </a>
          )}
        </p>
      )}
      {!done && (
        <>
          <SecretBox
            value={value}
            shown={shown && canReveal}
            label={request.label}
            disabled={sending}
            canReveal={canReveal}
            onChange={(next) => { setValue(next); setProblem(undefined) }}
            onToggle={() => setShown((current) => !current)}
            onPaste={() => void paste()}
            onSubmit={save}
            onLeave={clear}
          />
          <div className="m-secret-card__keep" role="radiogroup" aria-label="Keep it for">
            {SECRET_KEEPS.map((option) => (
              <button key={option} type="button" role="radio" aria-checked={keep === option} disabled={sending}
                className={`m-secret-card__keep-option${keep === option ? ' m-secret-card__keep-option--on' : ''}`}
                onClick={() => setKeep(option)}
              >
                {secretKeepLabel(option)}
              </button>
            ))}
          </div>
          <p className="m-secret-card__note">{secretKeepLine(keep, computerName)}</p>
          {problem && <p className="m-tl-question__notice m-tl-question__notice--alert" role="alert">{problem}</p>}
          {request.savedExists && useSaved && (
            <button type="button" className="m-tl-question__back m-secret-card__use-saved" disabled={sending} onClick={() => { clear(); onAnswer({ kind: 'use_saved' }) }}>
              Use saved {request.name}
            </button>
          )}
          <div className="m-tl-question__nav">
            <button type="button" className="m-tl-question__back" disabled={sending} onClick={() => { clear(); onAnswer({ kind: 'decline' }) }}>
              Decline
            </button>
            <button type="button" className="m-tl-question__submit" disabled={sending || value.length === 0} onClick={save}>
              Save securely
            </button>
          </div>
        </>
      )}
      {line && <p className={`m-tl-question__notice m-tl-question__notice--${line.tone}`} role={line.tone}>{line.text}</p>}
    </section>
  )
}

interface SecretBoxProps {
  value: string
  shown: boolean
  label: string
  disabled: boolean
  canReveal: boolean
  onChange(value: string): void
  onToggle(): void
  onPaste(): void
  onSubmit(): void
  onLeave(): void
}

/** The masked box. While it is on screen the window is secure; leaving the app empties it. */
function SecretBox({ value, shown, label, disabled, canReveal, onChange, onToggle, onPaste, onSubmit, onLeave }: SecretBoxProps) {
  const leave = useRef(onLeave)
  leave.current = onLeave
  useEffect(() => holdPrivateScreen(), [])
  useEffect(() => onAppHidden(() => leave.current()), [])
  return (
    <form className="m-secret-card__field" onSubmit={(event) => { event.preventDefault(); onSubmit() }}>
      <input
        className="m-tl-question__custom m-secret-card__input"
        type={shown ? 'text' : 'password'}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        aria-label={label}
        placeholder="Paste or type the secret"
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        data-private="true"
        disabled={disabled}
      />
      {canReveal && (
        <button type="button" className="m-secret-card__icon" onClick={onToggle} aria-label={shown ? 'Hide the secret' : 'Show the secret'} aria-pressed={shown}>
          {shown ? <EyeOff size={16} aria-hidden /> : <Eye size={16} aria-hidden />}
        </button>
      )}
      <button type="button" className="m-secret-card__paste" onClick={onPaste} disabled={disabled}>Paste</button>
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
  /** Answers a request, with the request's own thread. */
  onAnswer(request: SecretRequestView, choice: SecretChoice): void
}

/** The thread's secret cards: one per open request, kept after it settles so its last line stays readable. */
export function ThreadSecretRequests({ requests, status, support, elsewhere, computerName, scope, threadId, onAnswer }: ThreadSecretRequestsProps) {
  // The cards seen in this thread of this computer, kept after they settle: started over when the thread changes.
  const seen = useRef<{ scope: string; cards: Map<string, SecretRequestView> }>({ scope, cards: new Map() })
  if (seen.current.scope !== scope) seen.current = { scope, cards: new Map() }
  const own = requests.filter((request) => request.threadId === threadId)
  for (const request of own) seen.current.cards.set(request.requestId, request)
  if (support && !support.offered) {
    return (
      <>
        {elsewhere.map((call) => (
          <section key={call.id} className="m-tl-question m-secret-card" data-testid="secret-request-elsewhere">
            <header className="m-tl-question__header"><Lock size={14} aria-hidden /><span className="m-tl-question__title">Asked for {call.label}</span></header>
            <p className="m-tl-question__note">{answerSecretOn(computerName)}</p>
          </section>
        ))}
      </>
    )
  }
  const open = new Set(own.map((request) => request.requestId))
  const shown = [...seen.current.cards.values()].filter((request) => request.threadId === threadId).filter((request) => open.has(request.requestId) || status[request.requestId]?.outcome || status[request.requestId]?.sending)
  return (
    <>
      {shown.map((request) => (
        <SecretRequestCard key={request.requestId} request={request} status={status[request.requestId]} useSaved={support?.useSaved} computerName={computerName} gone={!open.has(request.requestId)}
          onAnswer={(choice) => onAnswer(request, choice)}
        />
      ))}
    </>
  )
}
