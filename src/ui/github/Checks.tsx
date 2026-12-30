// The checks of a pull request: the ones that need a look, then one line for the rest. A tap shows the end of a failed
// one's log, and what can be done about it.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { panelMessage } from '../../connection/threadPanels'
import { checkNeedsAttention, checkStateText, checkSummary, logPieces, pullRequestCheckRows, type PullRequestCheckRow } from '../../github/panelLogic'
import type { PullRequestCheckLog, PullRequestDetail } from '../../github/types'
import { ChevronDown, ChevronRight, ChevronUp, ExternalLink, RefreshCw, Wrench } from '../components/icons'
import { Button, Notice, Spinner } from '../components/primitives'
import { Sheet } from '../components/Sheet'
import { openLink } from '../timeline/actions'
import { CheckIcon } from './parts'
import { ignore, useViewer } from './viewer'

/** Checks that need a look shown at first: a big matrix can fail in dozens of jobs. */
const FIRST = 6

export function Checks({ page }: { page: PullRequestDetail }) {
  const { actions } = useViewer()
  const rows = useMemo(() => pullRequestCheckRows(page.checkRuns), [page.checkRuns])
  const [all, setAll] = useState(false)
  const [open, setOpen] = useState<string>()
  const waiting = page.activity?.waitingRuns ?? []
  if (!rows.length && !waiting.length) return null
  const canWrite = page.state === 'open' && page.activity?.canWrite === true
  const attention = rows.filter(({ tone }) => checkNeedsAttention(tone))
  const quiet = rows.filter(({ tone }) => !checkNeedsAttention(tone))
  const failedRuns = [...new Set(attention.flatMap(({ tone, check }) => (tone === 'failing' && check.run ? check.run : [])))]
  const shown = all ? rows : attention.slice(0, FIRST)
  const rest = [...checkSummary(attention.slice(FIRST)), ...checkSummary(quiet)].map(({ text }) => text).join(', ')
  const keyOf = (row: PullRequestCheckRow) => `${row.workflow ?? ''}/${row.name}`
  return (
    <section className="m-gh-section" aria-label="Checks">
      <header>
        <h3>Checks</h3>
        <span className="m-gh-sum" />
        {canWrite && failedRuns.length > 0 && <button type="button" className="m-gh-do" onClick={() => void actions.change({ type: 'rerun', what: 'failed-jobs', ids: failedRuns }).catch(ignore)}><RefreshCw size={15} aria-hidden="true" />Run failed again</button>}
      </header>
      <div className="m-gh-card m-gh-checks">
        {waiting.length > 0 && (
          <div className="m-gh-check">
            <CheckIcon tone="waiting" />
            <span className="m-gh-check__name">{waiting.map(({ name }) => name).filter(Boolean).join(', ') || 'Workflows'}<small>{waiting.length === 1 ? 'waits' : 'wait'} for approval to run</small></span>
            {canWrite && <button type="button" className="m-gh-do" onClick={() => void actions.change({ type: 'approve-runs', ids: waiting.map(({ id }) => id) }).catch(ignore)}>Approve</button>}
          </div>
        )}
        {shown.map((row) => (
          <button key={keyOf(row)} type="button" className="m-gh-check" onClick={() => setOpen(keyOf(row))}>
            <CheckIcon tone={row.tone} />
            <span className="m-gh-check__name">{row.name}{row.workflow && row.workflow !== row.name && <small>{row.workflow}</small>}</span>
            <span className="m-gh-check__state">{checkStateText(row.check, row.label)}</span>
            <ChevronRight size={16} aria-hidden="true" />
          </button>
        ))}
        {rows.length > shown.length || all ? (
          <button type="button" className="m-gh-check m-gh-check--rest" aria-expanded={all} onClick={() => setAll(!all)}>
            {all ? <ChevronUp size={17} aria-hidden="true" /> : <CheckIcon tone={quiet.some(({ tone }) => tone === 'passing') ? 'passing' : quiet.length ? 'skipped' : 'failing'} />}
            <span className="m-gh-check__name">{all ? 'Show fewer' : rest}</span>
            {!all && <ChevronDown size={16} aria-hidden="true" />}
          </button>
        ) : null}
      </div>
      <CheckSheet row={rows.find((row) => keyOf(row) === open)} canWrite={canWrite} onClose={() => setOpen(undefined)} />
    </section>
  )
}

function CheckSheet({ row, canWrite, onClose }: { row?: PullRequestCheckRow; canWrite: boolean; onClose(): void }) {
  const { api, threadId, actions, ask } = useViewer()
  const [last, setLast] = useState(row)
  if (row && row !== last) setLast(row)
  const [log, setLog] = useState<PullRequestCheckLog>()
  const [error, setError] = useState<string>()
  const [tries, setTries] = useState(0)
  const [asking, setAsking] = useState(false)
  const box = useRef<HTMLPreElement>(null)
  const job = row?.tone === 'failing' ? row.check.job : undefined
  useEffect(() => {
    if (!job) return undefined
    let live = true
    setLog(undefined)
    setError(undefined)
    api.checkLog(threadId, actions.target, job).then((read) => { if (live) setLog(read) }, (failure: unknown) => { if (live) setError(panelMessage(failure, 'The log could not be read.')) })
    return () => { live = false }
    // One read for each check opened, and each Try again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job, tries])
  // Why it failed is at the end.
  useLayoutEffect(() => { if (box.current) box.current.scrollTop = box.current.scrollHeight }, [log])
  if (!last) return null
  const failing = last.tone === 'failing'
  return (
    <Sheet open={row !== undefined} title={last.name} onClose={onClose} swipeToClose>
      <p className="m-gh-check-line"><CheckIcon tone={last.tone} />{[last.workflow !== last.name && last.workflow, checkStateText(last.check, last.label)].filter(Boolean).join(', ')}</p>
      {failing && last.check.job && (
        error || log?.none ? <Notice tone="info">{error ?? log?.none} <button type="button" className="m-gh-do" onClick={() => setTries(tries + 1)}>Try again</button></Notice>
          : !log ? <div className="m-loading"><Spinner label="Reading the log" /></div>
            : (
              <div className="m-gh-log">
                {log.step && <p>{log.step}</p>}
                <pre ref={box} tabIndex={0} aria-label={`The end of the log of ${last.name}`}>
                  {log.truncated && <span className="m-gh-log__cut">{'Earlier lines are on GitHub\n'}</span>}
                  {log.lines.map((line, index) => <span key={index}>{logPieces(line).map((piece, at) => (piece.bad ? <b key={at}>{piece.text}</b> : piece.text))}{'\n'}</span>)}
                </pre>
              </div>
            )
      )}
      <div className="m-actions-row">
        {last.url && <Button icon={<ExternalLink size={16} aria-hidden="true" />} onClick={() => void openLink(last.url!)}>Open on GitHub</Button>}
        {failing && canWrite && last.check.job && <Button icon={<RefreshCw size={16} aria-hidden="true" />} onClick={() => { onClose(); void actions.change({ type: 'rerun', what: 'job', ids: [last.check.job!] }).catch(ignore) }}>Run again</Button>}
        {failing && <Button variant="primary" busy={asking} icon={<Wrench size={16} aria-hidden="true" />} onClick={() => { setAsking(true); void ask({ type: 'check', check: last.check }).finally(() => { setAsking(false); onClose() }) }}>Fix</Button>}
      </div>
    </Sheet>
  )
}
