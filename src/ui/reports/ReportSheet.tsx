// The problem report, over every screen (one at a time): the draft exactly as it will go out, already cleaned of the
// person's names, addresses, paths and keys, editable, with diagnostics only when turned on. Nothing is sent until
// they press File on GitHub. It goes anonymously through Mousse (Plus files it as its bot).
import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import { Capacitor } from '@capacitor/core'
import { buildReportDraft, cleanReportText, prepareReport, withoutSignature, type CleanContext, type ReportDraft } from '../../reports/draft'
import type { FileOutcome } from '../../reports/filedReports'
import { useConnectionContext } from '../hooks/connection'
import { Sheet } from '../components/Sheet'
import { Button, Notice, Spinner } from '../components/primitives'
import { ExternalLink } from '../components/icons'
import { openLink } from '../timeline/actions'
import { closeReport, markReported, useOpenReport, type OpenReport } from './reportStore'
import { useReports } from './reportsContext'
import { mergeReportCleaning, readReportContext, REPORT_TIMING, within, type ReportContext } from './reportContext'
import './reports.css'

/** The line under every draft: how it goes and that nothing goes before the person has seen it. */
export const ANONYMOUS_LINE = 'Sent anonymously through Mousse. You see it first.'

/** File pressed before the computers' names and addresses could all be read: nothing goes until they can be taken out. */
export const STILL_READING_TEXT = 'Still reading how this phone reaches your computers, so their addresses can be taken out. Try again in a moment.'

/** What the notice over the draft says. */
type NoticeKind = 'cleaned' | 'shortened' | 'changed' | 'held' | 'without'
export const NOTICE_TEXT: Record<NoticeKind, string> = {
  cleaned: 'Some details were taken out. Check the draft and send again.',
  shortened: 'Details were shortened to fit the report. Check the draft and send again.',
  changed: 'The diagnostics changed while they were read. Check them and send again.',
  held: STILL_READING_TEXT,
  without: 'Your computers’ details are left out, and so are the diagnostics. Names and addresses this phone couldn’t read may still be in the text, so check it, then press File on GitHub.',
}

const LISTING_PENDING_TEXT = 'The report was confirmed. Save it to Your reports so you can revoke it from this phone.'

type DisplayedOutcome = Exclude<FileOutcome, { status: 'review_required' }>

/** `checking`: File waits for the context before anything goes (Cancel still works). `sending`: it is on its way. */
type Phase =
  | { at: 'loading' | 'editing' | 'checking' | 'sending' }
  | { at: 'done'; outcome: DisplayedOutcome }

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
  const computerView = useSyncExternalStore(computers.subscribe, computers.get)
  const [phase, setPhase] = useState<Phase>({ at: 'loading' })
  const [draft, setDraft] = useState<ReportDraft>()
  // The context the sheet shows (the diagnostics preview), and the newest one, which File uses.
  const [context, setContext] = useState<ReportContext>()
  const newest = useRef<{ context: ReportContext; view: typeof computerView }>()
  const known = useRef<CleanContext>({})
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [detailsReviewed, setDetailsReviewed] = useState(false)
  const [include, setInclude] = useState(false)
  // The person chose to send without their computers' details: no diagnostics, and no waiting for them.
  const [without, setWithout] = useState(false)
  const [retryUnconfirmed, setRetryUnconfirmed] = useState(false)
  const [savingToList, setSavingToList] = useState(false)
  const [listSaveFailed, setListSaveFailed] = useState(false)
  const [notice, setNotice] = useState<NoticeKind>()
  const [failure, setFailure] = useState<string>()
  const [shown, setShown] = useState(true)
  const titleId = useId()
  const bodyId = useId()
  const person = open.source.kind === 'person'

  // The draft's text as built, to tell whether the person has changed it yet; what they see now; and whether File is
  // under way (its own text is then left alone) or the sheet is closing (File then stops).
  const built = useRef<{ title: string; body: string }>()
  const typed = useRef({ title, body })
  typed.current = { title, body }
  const filing = useRef(false)
  const closing = useRef(false)
  // Wakes a File waiting for the context.
  const waiting = useRef<() => void>()

  useEffect(() => {
    // A list read that started before opening is fine if it is still in progress and succeeds.
    if (!computers.get().loading) computers.reload()
    return connection.onComputersChange?.(computers.reload)
  }, [computers, connection])

  useEffect(() => {
    if (computerView !== computers.get()) return
    let live = true
    // A context read now, or the whole one landing later. A draft the person hasn't touched is built again with it;
    // one they changed keeps their words, and File cleans them with it before anything goes.
    const take = (next: ReportContext) => {
      if (!live || computerView !== computers.get()) return
      newest.current = { context: next, view: computerView }
      setContext(next)
      const untouched = !built.current || (typed.current.title === built.current.title && typed.current.body === built.current.body)
      if (untouched && !filing.current) {
        const rebuilt = buildReportDraft(open.source, known.current)
        built.current = { title: rebuilt.title, body: withoutSignature(rebuilt) }
        setDraft((previous) => previous ?? rebuilt)
        setTitle(built.current.title)
        setBody(built.current.body)
      }
      setPhase((now) => (now.at === 'loading' ? { at: 'editing' } : now))
      waiting.current?.()
    }
    void readReportContext({
      connection,
      computers: computerView.data,
      listCurrent: !computerView.loading && computerView.error === undefined,
      store: computer,
      known: known.current,
      onClean: (found) => { known.current = mergeReportCleaning(known.current, found) },
    }).then((read) => {
      take(read)
      void read.later?.then(take)
    })
    return () => { live = false }
  }, [open, connection, computers, computerView, computer])

  const contextIsCurrent = () => {
    const read = newest.current
    return read?.context.complete && read.view === computers.get()
  }

  /** Wait for a complete read of the current computer list, even if the previous read was complete. */
  const waitForContext = async (ms: number): Promise<void> => {
    const deadline = Date.now() + ms
    while (!closing.current && !contextIsCurrent()) {
      const left = deadline - Date.now()
      if (left <= 0) return
      await within(new Promise<void>((wake) => { waiting.current = wake }), left, undefined)
      waiting.current = undefined
    }
  }

  // The sheet slides away before the store lets it go.
  const close = () => {
    if (phase.at === 'sending') return
    closing.current = true
    waiting.current?.()
    setShown(false)
  }
  useEffect(() => {
    if (shown) return
    const timer = setTimeout(closeReport, 220)
    return () => clearTimeout(timer)
  }, [shown])

  const preview = draft && prepareReport(draft, { title, body }, include && !without ? context?.diagnostics : undefined)
  const shownDetails = detailsReviewed && preview ? preview.details : body

  const send = async () => {
    if (phase.at !== 'editing' || filing.current || closing.current || !draft || !preview || !title.trim()) return
    setNotice(undefined)
    setFailure(undefined)
    filing.current = true
    setPhase({ at: 'checking' })
    try {
      if (!without) {
        if (notice === 'held' && !computers.get().loading) computers.reload()
        await waitForContext(REPORT_TIMING.fileWaitMs)
      }
      const ready = newest.current?.context
      if (closing.current) return
      if (!ready || (!without && !contextIsCurrent())) {
        setNotice('held')
        return
      }
      const prepare = () => prepareReport(draft, {
        title: cleanReportText(title, known.current),
        body: cleanReportText(body, known.current),
      }, include && !without ? newest.current?.context.diagnostics : undefined)
      const review = (next: ReturnType<typeof prepareReport>): boolean => {
        const sameText = next.draft.title === title && next.details === shownDetails
        if (sameText && next.diagnostics === preview.diagnostics && next.diagnosticsOmitted === preview.diagnosticsOmitted) return false
        setTitle(next.draft.title)
        setBody(next.fullDetails)
        setDetailsReviewed(true)
        setNotice(sameText ? 'changed' : next.shortened ? 'shortened' : 'cleaned')
        return true
      }
      const next = prepare()
      if (review(next)) return
      const approvedContext = newest.current
      const approvedCleaning = known.current
      setPhase({ at: 'sending' })
      const outcome = await reports.file(next.draft, {
        retryUnconfirmed,
        approved: () => {
          if (!without && !contextIsCurrent()) return false
          if (newest.current === approvedContext && known.current === approvedCleaning) return true
          const latest = prepare()
          return latest.draft.title === next.draft.title && latest.draft.body === next.draft.body
            && latest.draft.writtenFingerprint === next.draft.writtenFingerprint
        },
      })
      if (outcome.status === 'review_required') {
        if ((!without && !contextIsCurrent()) || !review(prepare())) setNotice('held')
        return
      }
      setRetryUnconfirmed(false)
      if (open.key && (outcome.status === 'filed' || outcome.status === 'existing')) markReported(open.key, outcome)
      setPhase({ at: 'done', outcome })
    } catch {
      setFailure('The report couldn’t be saved on this phone. Try again.')
    } finally {
      filing.current = false
      setPhase((now) => now.at === 'done' ? now : { at: 'editing' })
    }
  }

  // The way out of a hold: the computers' details are left out, the text is cleaned with what is known, and shown.
  const sendWithout = () => {
    setWithout(true)
    setInclude(false)
    setTitle(cleanReportText(title, known.current))
    setBody(cleanReportText(body, known.current))
    setNotice('without')
  }

  if (phase.at === 'done') {
    const { outcome } = phase
    const back = () => setPhase({ at: 'editing' })
    const saveToList = async () => {
      if (savingToList || (outcome.status !== 'filed' && outcome.status !== 'existing') || !outcome.listingPending) return
      setSavingToList(true)
      setListSaveFailed(false)
      try {
        const list = await reports.list()
        if (list.some(({ id }) => id === outcome.listingPending)) {
          setPhase({ at: 'done', outcome: { ...outcome, listingPending: undefined } })
        } else {
          setListSaveFailed(true)
        }
      } catch {
        setListSaveFailed(true)
      } finally {
        setSavingToList(false)
      }
    }
    return (
      <Sheet
        open={shown}
        title="Report a problem"
        onClose={close}
        footer={
          <div className="m-report__buttons">
            {(outcome.status === 'browser' || outcome.status === 'not_sent') && <Button variant="ghost" onClick={back}>Back</Button>}
            {outcome.status === 'unconfirmed' && (
              <Button variant="ghost" onClick={() => { setRetryUnconfirmed(true); back() }}>Review another attempt</Button>
            )}
            {(outcome.status === 'filed' || outcome.status === 'existing') && outcome.listingPending && (
              <Button variant="ghost" busy={savingToList} onClick={() => void saveToList()}>Save to Your reports</Button>
            )}
            {outcome.status === 'browser'
              ? <Button variant="primary" icon={<ExternalLink size={16} />} onClick={() => void openLink(outcome.url)}>Open on GitHub</Button>
              : <Button variant="primary" onClick={close}>Done</Button>}
          </div>
        }
      >
        <ReportOutcome outcome={outcome} />
        {listSaveFailed && <Notice tone="info">Your reports is still unavailable. Try saving again in a moment.</Notice>}
      </Sheet>
    )
  }

  const editing = phase.at !== 'loading'
  const busy = phase.at === 'checking' || phase.at === 'sending'
  const sending = phase.at === 'sending'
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
            {/* Cancel works while File waits for the context; only the send itself can't be called back. */}
            <Button variant="ghost" disabled={sending} onClick={close}>Cancel</Button>
            <Button variant="primary" busy={busy} disabled={!editing || busy || !title.trim()} onClick={() => void send()}>
              {phase.at === 'checking' ? 'Checking…' : sending ? 'Sending…' : retryUnconfirmed ? 'Send another attempt' : 'File on GitHub'}
            </Button>
          </div>
        </div>
      }
    >
      {phase.at === 'loading' && <p className="m-report__muted"><Spinner size={14} /> Preparing the draft…</p>}
      {editing && (
        <form className="m-form m-report" aria-busy={busy} onSubmit={(event) => { event.preventDefault(); void send() }}>
          <p className="m-report__lede">
            This is exactly what goes to GitHub as a public issue, with the app version and system ({__APP_VERSION__}, {platformName()}). Names,
            addresses, paths and keys are taken out.
          </p>
          {notice && (
            <Notice tone="info">
              <div>
                {NOTICE_TEXT[notice]}
                {notice === 'held' && (
                  <span className="m-report__notice-action">
                    <Button variant="ghost" onClick={sendWithout}>Send without computer details</Button>
                  </span>
                )}
              </div>
            </Notice>
          )}
          {failure && <Notice>{failure}</Notice>}
          {retryUnconfirmed && <Notice tone="info">The earlier attempt may already be on GitHub. Sending again can add to that report or create a second issue.</Notice>}
          <label className="m-field__control" htmlFor={titleId}>
            <span className="m-field__label">Title</span>
            <input
              id={titleId}
              className="m-input"
              value={title}
              maxLength={200}
              disabled={busy}
              placeholder={person ? 'What went wrong?' : undefined}
              onChange={(event) => { setTitle(event.target.value); setNotice(undefined); setRetryUnconfirmed(false) }}
            />
          </label>
          <label className="m-field__control" htmlFor={bodyId}>
            <span className="m-field__label">Details</span>
            <textarea
              id={bodyId}
              className="m-input m-report__body"
              value={shownDetails}
              rows={person ? 6 : 9}
              disabled={busy}
              placeholder={person ? 'What you did, what you expected, and what happened instead.' : undefined}
              onChange={(event) => { setBody(event.target.value); setDetailsReviewed(false); setNotice(undefined); setRetryUnconfirmed(false) }}
            />
          </label>
          <label className="m-report__check">
            <input type="checkbox" checked={include} disabled={busy || without} onChange={(event) => setInclude(event.target.checked)} />
            <span className="m-report__check-text">
              <span>Include diagnostics</span>
              <span className="m-report__muted">
                {without ? 'Left out: this report goes without your computers’ details.' : 'App and system versions, how the phone reaches each computer, its last crash'}
              </span>
            </span>
          </label>
          {include && preview?.diagnostics && (
            <pre className="m-report__preview" aria-label="Diagnostics that will be added">{preview.diagnostics}</pre>
          )}
          {include && preview?.diagnosticsOmitted && <Notice tone="info">The diagnostics are too large to include in this report.</Notice>}
        </form>
      )}
    </Sheet>
  )
}

/** What sending came to. */
export function ReportOutcome({ outcome, now }: { outcome: DisplayedOutcome; now?: number }) {
  switch (outcome.status) {
    case 'filed':
      return (
        <div className="m-report__outcome" role="status">
          <strong>Reported · <IssueLink number={outcome.number} url={outcome.url} /></strong>
          <p className="m-report__muted">{`Thanks. ${listingText(outcome, 'You can find or revoke it in Settings › Your reports.')}`}</p>
        </div>
      )
    case 'existing':
      return (
        <div className="m-report__outcome" role="status">
          <strong>Added to <IssueLink number={outcome.number} url={outcome.url} /></strong>
          <p className="m-report__muted">
            This problem was already reported, so it got a +1 instead of a new issue.{' '}
            {listingText(outcome, 'You can revoke it in Settings › Your reports.')}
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
            The phone is offline.
          </p>
          <p className="m-report__muted">
            You can open the same draft on GitHub and submit it there from your GitHub account. That issue is public and shows your name.
          </p>
        </div>
      )
    case 'not_sent':
      return <div className="m-report__outcome" role="status"><strong>Not sent</strong><p className="m-report__muted">{outcome.message}</p></div>
    case 'unconfirmed':
      return (
        <div className="m-report__outcome" role="status">
          <strong>Delivery unconfirmed</strong>
          <p className="m-report__muted">Mousse may have filed this report. Check the GitHub issue list before sending it again.</p>
        </div>
      )
  }
}

function IssueLink({ number, url }: { number: number; url: string }) {
  return (
    <a href={url} onClick={(event) => { event.preventDefault(); void openLink(url) }}>#{number}</a>
  )
}

function listingText(outcome: Extract<FileOutcome, { status: 'filed' | 'existing' }>, listed: string): string {
  return outcome.listingPending ? LISTING_PENDING_TEXT : listed
}
