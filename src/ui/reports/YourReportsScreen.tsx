// Settings › About › Your reports: the reports filed from this phone, newest first, each with its issue and Revoke, which asks
// first and then takes the report back through Mousse. As the desktop's FiledReports.tsx. The revoke key never shows.
// A report there is nothing left to revoke for (no key on this phone, or Mousse doesn't know it) can be removed from
// the list instead.
import { useState } from 'react'
import type { FiledReport, RevokeOutcome } from '../../reports/filedReports'
import { reportIssueUrl } from '../../reports/draft'
import { Button, IconButton, Notice, Spinner, TopBar } from '../components/primitives'
import { ExternalLink, ChevronLeft } from '../components/icons'
import { Sheet } from '../components/Sheet'
import { openLink } from '../timeline/actions'
import { showToast } from '../toast/toastStore'
import { useFiledReports, useReports } from './reportsContext'
import { retryText } from './ReportSheet'
import './reports.css'

const shortDate = (iso: string): string => {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' })
}

/** Said before Remove from list: what it gives up. */
export const REMOVE_TEXT = 'Remove from list forgets this phone’s key for it, so it can’t be revoked from this phone after.'

/**
 * What Revoke does to the issue, as far as this phone knows. Plus closes a withdrawn report's issue as not planned only
 * once no +1 on it is live, this phone's own included.
 */
export function revokeText(report: FiledReport, list: readonly FiledReport[]): string {
  if (report.existing) return 'Your +1 is taken back. The issue stays open for the person who filed it.'
  const ownPlusOne = list.some((other) => other.id !== report.id && other.number === report.number && other.existing)
  if (ownPlusOne) return `This phone also added a +1 to #${report.number}, so the issue stays open until you revoke that too, and no one else added one.`
  return 'The issue is closed on GitHub as not planned, unless others added a +1 to it.'
}

export function YourReportsScreen({ onBack }: { onBack(): void }) {
  const reports = useReports()
  const list = useFiledReports()
  const [confirm, setConfirm] = useState<FiledReport | null>(null)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<Extract<RevokeOutcome, { status: 'failed' }>>()

  const ask = (report: FiledReport) => {
    setProblem(undefined)
    setConfirm(report)
    setOpen(true)
  }

  const revoke = async () => {
    if (!confirm) return
    setBusy(true)
    setProblem(undefined)
    const outcome: RevokeOutcome = await reports.revoke(confirm.id).catch(() => ({ status: 'failed' as const, message: 'The report couldn’t be revoked. Try again.' }))
    setBusy(false)
    if (outcome.status === 'revoked') {
      setOpen(false)
      const revoked = `Report #${confirm.number} revoked.`
      const message = outcome.stillListed ? `${revoked} It’s still in Your reports because this phone couldn’t update the list.` : revoked
      showToast({ key: 'report-revoked', tone: 'success', message })
    } else {
      setProblem(outcome)
    }
  }

  const remove = async () => {
    if (!confirm) return
    setBusy(true)
    const removed = await reports.remove(confirm.id).then(() => true, () => false)
    setBusy(false)
    if (removed) {
      setOpen(false)
      showToast({ key: 'report-removed', tone: 'success', message: `#${confirm.number} removed from Your reports.` })
    } else {
      setProblem({ status: 'failed', removable: true, message: 'It couldn’t be removed from this phone’s list. Try again.' })
    }
  }

  return (
    <main className="m-screen">
      <TopBar leading={<IconButton label="Back" onClick={onBack}><ChevronLeft size={22} /></IconButton>} title="Your reports" />
      <div className="m-scroll" data-overscroll=""><div className="m-content m-settings">
        <p className="m-report__intro">Reports sent from this phone. Revoke closes the issue.</p>
        {list === null
          ? <p className="m-report__muted"><Spinner size={14} /> Loading…</p>
          : list.length === 0
            ? <p className="m-report__muted">No reports yet.</p>
            : (
              <ul className="m-set-rows m-report__rows" aria-label="Your reports">
                {list.map((report) => {
                  const url = reportIssueUrl(report.number)
                  return (
                    <li key={report.id} className="m-set-row">
                      <div className="m-set-row__main">
                        <span className="m-set-row__text">
                          <span className="m-set-row__title">{report.title}</span>
                          <span className="m-set-row__desc">{[`#${report.number}`, report.existing ? '+1' : undefined, shortDate(report.filedAt)].filter(Boolean).join(' · ')}</span>
                        </span>
                        <span className="m-set-row__control m-report__row-actions">
                          <IconButton label={`Open #${report.number} on GitHub`} onClick={() => void openLink(url)}><ExternalLink size={18} /></IconButton>
                          <Button variant="ghost" onClick={() => ask(report)} aria-label={`Revoke #${report.number}`}>Revoke</Button>
                        </span>
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}
      </div></div>
      <Sheet
        open={open}
        title="Revoke this report?"
        onClose={() => { if (!busy) setOpen(false) }}
        dismissible={!busy}
        footer={
          <div className="m-report__buttons">
            <Button variant="ghost" disabled={busy} onClick={() => setOpen(false)}>Cancel</Button>
            {problem?.removable
              ? <Button variant="danger" busy={busy} onClick={() => void remove()}>{busy ? 'Removing…' : 'Remove from list'}</Button>
              : <Button variant="danger" busy={busy} onClick={() => void revoke()}>{busy ? 'Revoking…' : 'Revoke'}</Button>}
          </div>
        }
      >
        {confirm && (
          <div className="m-report__confirm">
            <p><strong>{confirm.title}</strong> · #{confirm.number}</p>
            <p className="m-report__muted">{revokeText(confirm, list ?? [])}</p>
            {problem && (
              <Notice tone="info">
                {problem.message}
                {problem.retryAt !== undefined ? ` ${retryText(problem.retryAt)}` : ''}
                {problem.removable ? ` ${REMOVE_TEXT}` : ''}
              </Notice>
            )}
          </div>
        )}
      </Sheet>
    </main>
  )
}
