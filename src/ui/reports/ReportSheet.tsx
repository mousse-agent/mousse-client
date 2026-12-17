// The problem report, over every screen (one at a time): the draft exactly as it will go out, already cleaned of the
// person's names, addresses, paths and keys, editable, with diagnostics only when turned on. Nothing is sent until
// they press File on GitHub. It goes anonymously through Mousse (Plus files it as its bot); when Mousse can't take it
// the sheet offers GitHub's prefilled page with the same draft instead. As the desktop's BugReportDialog.tsx.
import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import { Capacitor } from '@capacitor/core'
import { buildReportDraft, cleanReportText, diagnosticsPreview, finalDraft, withoutSignature, type ReportDraft } from '../../reports/draft'
import type { FileOutcome } from '../../reports/filedReports'
import { useConnectionContext } from '../hooks/connection'
import { Sheet } from '../components/Sheet'
import { Button, Notice, Spinner } from '../components/primitives'
import { ExternalLink } from '../components/icons'
import { openLink } from '../timeline/actions'
import { closeReport, markReported, useOpenReport, type OpenReport } from './reportStore'
import { useReports } from './reportsContext'
import { readReportContext, REPORT_TIMING, within, type ReportContext } from './reportContext'
import './reports.css'

/** The line under every draft: how it goes and that nothing goes before the person has seen it. */
export const ANONYMOUS_LINE = 'Sent anonymously through Mousse. You see it first.'

/** File pressed while the computers' addresses are still being read: nothing goes until they can be taken out. */
export const STILL_READING_TEXT = 'Still reading how this phone reaches your computers, so their addresses can be taken out. Try again in a moment.'

/** A report that went but couldn't be added to Your reports on this phone. */
const UNLISTED_TEXT = 'It couldn’t be added to Your reports on this phone, so it can’t be revoked from here.'

type Phase =
  | { at: 'loading' }
  | { at: 'editing' | 'sending'; draft: ReportDraft; context: ReportContext }
  | { at: 'done'; outcome: FileOutcome; draft: ReportDraft; context: ReportContext }

/** The platform sent with a report, as people say it. */
function platformName(): string {
  const platform = Capacitor.getPlatform()
  return platform === 'android' ? 'Android' : platform === 'ios' ? 'iOS' : 'web'
}

/** When a limited report may go again, in a few words. */
export function retryText(retryAt: number | undefined, now = Date.now()): string {
  if (retryAt === undefined) return 'Try again later.'
  const minutes = Math.ceil((retryAt - now) / 60_000)
  if (minutes <= 1) return 'You can try again in a minute.'
  if (minutes < 60) return `You can try again in ${minutes} minutes.`
  const at = new Date(retryAt)
  const sameDay = at.toDateString() === new Date(now).toDateString()
  const time = at.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  return sameDay ? `You can try again after ${time}.` : `You can try again on ${at.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} after ${time}.`
}

/** The report sheet, when one is open. Lives beside the toasts, so a screen that failed can still be reported. */
export function ReportHost() {
  const open = useOpenReport()
  if (!open) return null
  return <ReportSheet key={open.id} open={open} />
}

function ReportSheet({ open }: { open: OpenReport }) {
  const reports = useReports()
  const { connection, computers, computer } = useConnectionContext()
  // The computer list as it loads: the names to take out are read again when it changes.
  const computerList = useSyncExternalStore(computers.subscribe, computers.get).data
  const [phase, setPhase] = useState<Phase>({ at: 'loading' })
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [include, setInclude] = useState(false)
  const [cleaned, setCleaned] = useState(false)
  const [failure, setFailure] = useState<string>()
  const [held, setHeld] = useState(false)
  const [shown, setShown] = useState(true)
  const titleId = useId()
  const bodyId = useId()
  const person = open.source.kind === 'person'

  // The draft's text as built, to tell whether the person has changed it yet.
  const built = useRef<{ title: string; body: string }>()
  const latest = useRef({ phase, title, body })
  latest.current = { phase, title, body }

  useEffect(() => {
    let live = true
    // A context read now, or the whole one landing later with the computers' addresses. A draft the person hasn't
    // touched is built again with it; one they changed keeps their words, and File on GitHub cleans them with it before
    // anything goes.
    const take = (context: ReportContext) => {
      if (!live) return
      const { phase: current, title: typedTitle, body: typedBody } = latest.current
      if (current.at === 'sending' || current.at === 'done') return
      const untouched = !built.current || (typedTitle === built.current.title && typedBody === built.current.body)
      if (current.at === 'editing' && !untouched) {
        setPhase((now) => (now.at === 'editing' ? { ...now, context } : now))
        return
      }
      const draft = buildReportDraft(open.source, context.clean)
      built.current = { title: draft.title, body: withoutSignature(draft) }
      setTitle(built.current.title)
      setBody(built.current.body)
      setPhase((now) => (now.at === 'sending' || now.at === 'done' ? now : { at: 'editing', draft, context }))
    }
    void readReportContext({ connection, computers: computerList ?? [], store: computer }).then((context) => {
      take(context)
      void context.later?.then(take)
    })
    return () => { live = false }
  }, [open, connection, computerList, computer])

  // The sheet slides away before the store lets it go.
  const close = () => { if (phase.at !== 'sending') setShown(false) }
  useEffect(() => {
    if (shown) return
    const timer = setTimeout(closeReport, 220)
    return () => clearTimeout(timer)
  }, [shown])

  const send = async () => {
    if (phase.at !== 'editing' || !title.trim()) return
    const { draft } = phase
    let { context } = phase
    setHeld(false)
    if (context.later) {
      // The computers' addresses are still on their way: wait a little for them rather than send without them.
      setPhase({ at: 'sending', draft, context })
      const whole = await within(context.later, REPORT_TIMING.fileWaitMs, undefined)
      if (!whole) {
        setHeld(true)
        setPhase({ at: 'editing', draft, context })
        return
      }
      context = whole
      setPhase({ at: 'editing', draft, context })
    }
    // What the person typed is cleaned too. When that changes anything, they see it before it can go. (The draft the
    // sheet opened with is already clean, so this only ever stops what was typed, or what addresses that came late
    // take out.)
    const cleanTitle = cleanReportText(title, context.clean)
    const cleanBody = cleanReportText(body, context.clean)
    if (cleanTitle !== title || cleanBody !== body) {
      setTitle(cleanTitle)
      setBody(cleanBody)
      setCleaned(true)
      return
    }
    const final = finalDraft(draft, { title, body }, include ? context.diagnostics : undefined, person)
    setPhase({ at: 'sending', draft, context })
    setFailure(undefined)
    try {
      const outcome = await reports.file(final)
      if (open.key && (outcome.status === 'filed' || outcome.status === 'existing')) markReported(open.key, outcome)
      setPhase({ at: 'done', outcome, draft, context })
    } catch {
      setFailure('The report couldn’t be saved on this phone. Try again.')
      setPhase({ at: 'editing', draft, context })
    }
  }

  if (phase.at === 'done') {
    const { outcome } = phase
    const back = () => setPhase({ at: 'editing', draft: phase.draft, context: phase.context })
    return (
      <Sheet
        open={shown}
        title="Report a problem"
        onClose={close}
        footer={
          <div className="m-report__buttons">
            {outcome.status === 'browser'
              ? <>
                  <Button variant="ghost" onClick={back}>Back</Button>
                  <Button variant="primary" icon={<ExternalLink size={16} />} onClick={() => void openLink(outcome.url)}>Open on GitHub</Button>
                </>
              : <Button variant="primary" onClick={close}>Done</Button>}
          </div>
        }
      >
        <ReportOutcome outcome={outcome} />
      </Sheet>
    )
  }

  const editing = phase.at === 'editing' || phase.at === 'sending'
  const sending = phase.at === 'sending'
  const diagnostics = editing ? phase.context.diagnostics : undefined
  return (
    <Sheet
      open={shown}
      title="Report a problem"
      onClose={close}
      dismissible={!sending}
      footer={
        <div className="m-report__footer">
          <p className="m-report__who">{ANONYMOUS_LINE}</p>
          <div className="m-report__buttons">
            <Button variant="ghost" disabled={sending} onClick={close}>Cancel</Button>
            <Button variant="primary" busy={sending} disabled={!editing || !title.trim()} onClick={() => void send()}>
              {sending ? 'Sending…' : 'File on GitHub'}
            </Button>
          </div>
        </div>
      }
    >
      {phase.at === 'loading' && <p className="m-report__muted"><Spinner size={14} /> Preparing the draft…</p>}
      {editing && (
        <form className="m-form m-report" aria-busy={sending} onSubmit={(event) => { event.preventDefault(); void send() }}>
          <p className="m-report__lede">
            This is exactly what goes to GitHub as a public issue, with the app version and system ({__APP_VERSION__}, {platformName()}). Names,
            addresses, paths and keys are taken out.
          </p>
          {cleaned && <Notice tone="info">Some details were taken out. Check the draft and send again.</Notice>}
          {held && <Notice tone="info">{STILL_READING_TEXT}</Notice>}
          {failure && <Notice>{failure}</Notice>}
          <label className="m-field__control" htmlFor={titleId}>
            <span className="m-field__label">Title</span>
            <input
              id={titleId}
              className="m-input"
              value={title}
              maxLength={200}
              disabled={sending}
              placeholder={person ? 'What went wrong?' : undefined}
              onChange={(event) => { setTitle(event.target.value); setCleaned(false) }}
            />
          </label>
          <label className="m-field__control" htmlFor={bodyId}>
            <span className="m-field__label">Details</span>
            <textarea
              id={bodyId}
              className="m-input m-report__body"
              value={body}
              rows={person ? 6 : 9}
              disabled={sending}
              placeholder={person ? 'What you did, what you expected, and what happened instead.' : undefined}
              onChange={(event) => { setBody(event.target.value); setCleaned(false) }}
            />
          </label>
          <label className="m-report__check">
            <input type="checkbox" checked={include} disabled={sending} onChange={(event) => setInclude(event.target.checked)} />
            <span className="m-report__check-text">
              <span>Include diagnostics</span>
              <span className="m-report__muted">App and system versions, how the phone reaches each computer, its last crash</span>
            </span>
          </label>
          {include && diagnostics && (
            <pre className="m-report__preview" aria-label="Diagnostics that will be added">{diagnosticsPreview(diagnostics)}</pre>
          )}
        </form>
      )}
    </Sheet>
  )
}

/** What sending came to. */
export function ReportOutcome({ outcome, now }: { outcome: FileOutcome; now?: number }) {
  switch (outcome.status) {
    case 'filed':
      return (
        <div className="m-report__outcome" role="status">
          <strong>Reported · <IssueLink number={outcome.number} url={outcome.url} /></strong>
          <p className="m-report__muted">{outcome.unlisted ? `Thanks. ${UNLISTED_TEXT}` : 'Thanks. You can find or revoke it in Settings › Your reports.'}</p>
        </div>
      )
    case 'existing':
      return (
        <div className="m-report__outcome" role="status">
          <strong>Added to <IssueLink number={outcome.number} url={outcome.url} /></strong>
          <p className="m-report__muted">
            This problem was already reported, so it got a +1 instead of a new issue.{' '}
            {outcome.unlisted ? UNLISTED_TEXT : 'You can revoke it in Settings › Your reports.'}
          </p>
        </div>
      )
    case 'limited':
      return (
        <div className="m-report__outcome" role="status">
          <strong>Not sent</strong>
          <p className="m-report__muted">{outcome.message}</p>
          <p className="m-report__muted">{retryText(outcome.retryAt, now)}</p>
        </div>
      )
    case 'browser':
      return (
        <div className="m-report__outcome" role="status">
          <strong>Not sent</strong>
          <p className="m-report__muted">
            {outcome.why === 'offline' ? 'Couldn’t reach Mousse. The phone may be offline.' : 'Mousse can’t send reports right now.'}
            {outcome.message ? ` ${outcome.message}` : ''}
          </p>
          <p className="m-report__muted">
            You can open the same draft on GitHub and submit it there from your GitHub account. That issue is public and shows your name.
          </p>
        </div>
      )
  }
}

function IssueLink({ number, url }: { number: number; url: string }) {
  return (
    <a href={url} onClick={(event) => { event.preventDefault(); void openLink(url) }}>#{number}</a>
  )
}
