// A request to allow something, in the message box's place at the bottom of the thread (ThreadComposer.tsx): what it
// would run, and the choices under the thumb wherever the conversation is scrolled. The message box waits behind it.
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { BOX_RANK, BoxRow, type BoxBarItem } from '../components/BoxBar'
import { MessageSquare, Shield } from '../components/icons'
import { ApprovalBody } from './ApprovalDetail'
import { approvalHeading, approvalNotes, optionRefuses, readApprovalPrompt } from './approvalPrompt'
import { Spinner } from './ToolCards'
import { AnswerNotice, useAnswer, type RequestProps } from './useAnswer'

/** The panel comes up where the person may be about to tap: a tap this soon after was not meant for it. */
export const APPROVAL_SETTLE_MS = 450

export interface ApprovalDockProps extends RequestProps {
  /** How many approvals wait, this one included. */
  count: number
  /** Back to the message box, keeping the request in a bar above it. Undefined when there is none to go back to. */
  onWrite?: () => void
  /** The message box holds unsent words. */
  draft?: boolean
}

/** Draw it with the request's id as its key: the next request starts folded, and ignores the last one's second tap. */
export function ApprovalDock({ count, onWrite, draft = false, ...request }: ApprovalDockProps) {
  const { pending, onAnswer, onDismiss, status, computerName } = request
  const question = pending.questions[0]!
  const prompt = useMemo(() => readApprovalPrompt(question.prompt), [question.prompt])
  const { busy, submit } = useAnswer(request)
  const [chosen, setChosen] = useState<string>()
  const [open, setOpen] = useState(false)
  const [cut, setCut] = useState(false)
  const body = useRef<HTMLDivElement>(null)
  const shownAt = useRef(performance.now())
  // Show all is there only when the folded box hides something.
  useLayoutEffect(() => {
    const element = body.current
    if (!element || open) return undefined
    const measure = () => setCut(element.scrollHeight > element.clientHeight + 1)
    measure()
    if (typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [open])

  // What the agent says the call is for.
  const purpose = prompt.argument ? prompt.fields.find((field) => field.name === 'description' && field.value)?.value : undefined
  const refusals = question.options.filter(optionRefuses)
  const allows = question.options.filter((option) => !optionRefuses(option))
  // The computer puts the one that allows this time only first.
  const once = allows[0]
  const canAnswer = !!onAnswer
  const choose = (id: string) => {
    if (performance.now() - shownAt.current < APPROVAL_SETTLE_MS) return
    setChosen(id)
    void submit({ [question.id]: id })
  }
  const choice = (option: (typeof question.options)[number], className = '') => (
    <button key={option.id} type="button" className={`m-approval__choice${className}`} disabled={!canAnswer || busy} onClick={() => choose(option.id)}>
      {busy && chosen === option.id && <Spinner />}
      {option.label}
    </button>
  )
  return (
    <section className="m-approval" data-testid="approval-dock" aria-label="Approval needed">
      <header className="m-approval__header">
        <div className="m-approval__heading">
          <h2 className="m-approval__title">{approvalHeading(prompt.title)}</h2>
          {purpose && <p className="m-approval__purpose">{purpose}</p>}
        </div>
        {count > 1 && <span className="m-approval__count">1 of {count}</span>}
        {(cut || open) && <button type="button" className="m-approval__more" aria-expanded={open} onClick={() => setOpen((value) => !value)}>{open ? 'Show less' : 'Show all'}</button>}
      </header>
      {(prompt.main || prompt.fields.length > (purpose ? 1 : 0)) && (
        <div ref={body} className="m-approval__body" data-open={open || undefined} data-cut={(cut && !open) || undefined} role="group" aria-label="Details" {...(open ? { tabIndex: 0 } : {})}>
          <ApprovalBody prompt={prompt} {...(purpose ? { without: 'description' } : {})} />
        </div>
      )}
      {approvalNotes(pending, prompt).map((note) => <p key={note} className="m-approval__note">{note}</p>)}
      {busy && <p className="m-sr-only" role="status">Sending…</p>}
      <AnswerNotice busy={busy} status={status} computerName={computerName} canAnswer={canAnswer} />
      {allows.filter((option) => option !== once).map((option) => choice(option))}
      <div className="m-approval__choices">
        {onWrite && (
          <button type="button" className="m-approval__write" aria-label={draft ? 'Back to your message' : 'Write a message instead'} data-draft={draft || undefined} onClick={onWrite}>
            <MessageSquare size={20} />
          </button>
        )}
        {refusals.map((option) => choice(option))}
        {!refusals.length && onDismiss && <button type="button" className="m-approval__choice" onClick={() => void onDismiss(pending.requestId)}>Dismiss</button>}
        {once && choice(once, ' m-approval__choice--allow')}
      </div>
    </section>
  )
}

/** The request while the person writes, in the bar above the message box (components/BoxBar.tsx): a tap brings it back. */
export function approvalItem({ pending, count, onOpen }: { pending: RequestProps['pending']; count: number; onOpen(): void }): BoxBarItem {
  const title = approvalHeading(readApprovalPrompt(pending.questions[0]!.prompt).title)
  return {
    key: 'approval', rank: BOX_RANK.approval,
    row: <BoxRow testId="approval-bar" label="Approval" tone="warning" icon={<Shield size={16} />} title={count > 1 ? `${count} approvals needed` : title} go="Review" onOpen={onOpen} />,
  }
}
