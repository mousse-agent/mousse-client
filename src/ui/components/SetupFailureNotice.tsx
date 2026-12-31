import { useEffect, useRef, useState } from 'react'
import type { ThreadSetupFailure } from '../../connection/types'
import { AlertTriangle } from './icons'
import { Button } from './primitives'

/** What a failure says, to tell a Retry that failed the same way from one that failed for a new reason. */
const said = ({ reason, detail }: ThreadSetupFailure): string => detail ?? reason

/**
 * Why the thread's agent could not start on what it was last sent, at the end of the thread (the desktop's
 * SetupFailureNotice): the computer's reason, and Retry when it kept the message. It stays mounted without a failure,
 * so a Retry that fails again says so. `onRetry` is absent where this phone cannot ask the computer.
 */
export function SetupFailureNotice({ failure, threadId, computerName, onRetry }: { failure?: ThreadSetupFailure; threadId: string; computerName?: string; onRetry?: () => Promise<void> }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [again, setAgain] = useState(false)
  /** The failure Retry was tapped on. */
  const retried = useRef<{ threadId: string; at: string; said: string }>()
  // A new failure starts clean. The one after a Retry is how that Retry ended.
  useEffect(() => {
    setError(undefined)
    if (!failure) return
    const before = retried.current?.threadId === threadId ? retried.current : undefined
    if (before?.at === failure.at) return
    setAgain(before?.said === said(failure))
    retried.current = undefined
  }, [threadId, failure?.at])
  if (!failure) return null
  const retry = () => {
    if (!onRetry || busy) return
    retried.current = { threadId, at: failure.at, said: said(failure) }
    setBusy(true)
    setError(undefined)
    onRetry()
      .catch((cause: unknown) => setError(cause instanceof Error && cause.message ? cause.message : 'That didn’t work. Try again.'))
      .finally(() => setBusy(false))
  }
  const where = computerName ? `on ${computerName}` : 'on the computer'
  return (
    <div className="m-paused m-paused--failed" role="alert" data-testid="setup-failure">
      <div className="m-paused__title"><AlertTriangle size={14} aria-hidden="true" /> {failure.passed ? 'An earlier message didn’t start' : again ? 'The agent still can’t start' : 'The agent couldn’t start'}</div>
      <div className="m-paused__detail">{failure.reason}</div>
      {failure.detail && <div className="m-paused__detail m-paused__said">{failure.detail}</div>}
      <div className="m-paused__detail">{failure.retryable ? `What you sent is kept ${where}. ${onRetry ? 'Retry sends it again.' : 'Tap Retry there to send it again.'}` : 'Once that is fixed, send a message to go on.'}</div>
      {failure.retryable && onRetry && (
        <div className="m-paused__actions">
          <Button variant="primary" busy={busy} disabled={busy} onClick={retry}>Retry</Button>
        </div>
      )}
      {error && <div className="m-paused__error">{error}</div>}
    </div>
  )
}
