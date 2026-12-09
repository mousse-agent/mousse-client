import { useEffect, useState } from 'react'
import type { RunPause } from '../../connection/types'
import { describePausedRun } from '../lib/pausedRun'
import { Pause } from './icons'
import { Button } from './primitives'

/**
 * A run paused by a provider's usage limit, at the end of the thread (the desktop's paused notice): which limit, when
 * it resets, what happens next, and Try now and Cancel. Messages sent meanwhile wait in the queue below it.
 * `onAction` is absent where this phone cannot ask the computer; the notice then says to use the computer.
 */
export function PausedRunNotice({ pause, queued, onAction }: { pause: RunPause; queued: boolean; onAction?: (action: 'resume' | 'cancel', runId: string) => Promise<void> }) {
  const [now, setNow] = useState(() => Date.now())
  const [busy, setBusy] = useState<'resume' | 'cancel'>()
  const [error, setError] = useState<string>()
  // The time left and "should have reset" move on by themselves.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [])
  // A new pause starts clean.
  useEffect(() => {
    setBusy(undefined)
    setError(undefined)
  }, [pause.runId, pause.until])
  const text = describePausedRun(pause, now)
  const act = (action: 'resume' | 'cancel') => {
    if (!onAction || busy) return
    setBusy(action)
    setError(undefined)
    onAction(action, pause.runId).then(
      () => setBusy(undefined),
      (cause: unknown) => {
        setBusy(undefined)
        setError(cause instanceof Error && cause.message ? cause.message : 'That didn’t work. Try again.')
      },
    )
  }
  return (
    <div className="m-paused" role="status" data-testid="paused-run">
      <div className="m-paused__title"><Pause size={14} aria-hidden="true" /> {text.title}</div>
      <div className="m-paused__detail">{text.detail}</div>
      {queued && <div className="m-paused__detail">Messages you send wait until the run continues.</div>}
      {onAction ? (
        <div className="m-paused__actions">
          <Button variant="primary" busy={busy === 'resume'} disabled={!!busy} onClick={() => act('resume')}>Try now</Button>
          <Button variant="ghost" busy={busy === 'cancel'} disabled={!!busy} onClick={() => act('cancel')}>Cancel run</Button>
        </div>
      ) : (
        <div className="m-paused__detail">Continue or cancel it in Mousse on the computer.</div>
      )}
      {error && <div className="m-paused__error" role="alert">{error}</div>}
    </div>
  )
}
