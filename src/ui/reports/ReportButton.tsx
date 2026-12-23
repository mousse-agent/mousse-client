// An error's Report: opens the report sheet with this error's draft. Once filed it reads "Reported · #N" (or "Added
// to #N") and opens the issue. As the desktop's ReportButton.tsx.
import type { ReportSource } from '../../reports/draft'
import { openLink } from '../timeline/actions'
import { errorReportKey, reportError, useReported } from './reportStore'
import './reports.css'

export function ReportButton({ error }: { error: Omit<ReportSource, 'kind'> }) {
  const outcome = useReported(errorReportKey(error))
  if (outcome) {
    return (
      <a className="m-report-action m-report-action--done" href={outcome.url} onClick={(event) => { event.preventDefault(); event.stopPropagation(); void openLink(outcome.url) }}>
        {outcome.status === 'filed' ? `Reported · #${outcome.number}` : `Added to #${outcome.number}`}
      </a>
    )
  }
  return (
    <button
      type="button"
      className="m-report-action"
      aria-label="Report this error"
      title="Report this error as a public GitHub issue, sent anonymously through Mousse. You see the draft first."
      onClick={(event) => { event.stopPropagation(); reportError(error) }}
    >
      Report
    </button>
  )
}
