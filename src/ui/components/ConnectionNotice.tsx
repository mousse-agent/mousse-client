// The one way a screen says its computer's link is down (docs/connection.md). Nothing while the link is up or
// reconnecting for a moment; a small "Reconnecting…" line once a reconnect takes longer than a short wait; a calm line
// with Retry only after a real failure (still down after the quiet window, or the computer refused). Never a red alert.
import type { ComputerView } from '../../connection/computerStore'
import { Loader2 } from './icons'
import { Button } from './primitives'
import '../theme/notices.css'

/** Why the link is down, in words, or undefined while it is up or still reconnecting quietly. */
export function connectionProblem(name: string, view: Pick<ComputerView, 'link' | 'error'>): string | undefined {
  if (view.link === 'error') return view.error ?? `Couldn’t reach ${name}.`
  if (view.link === 'closed') return view.error ? `Lost the connection to ${name}: ${view.error}` : `Lost the connection to ${name}.`
  return undefined
}

export function ConnectionNotice({ name, view, onRetry, note, hint = true }: {
  name: string
  view: Pick<ComputerView, 'link' | 'error' | 'reconnecting'>
  onRetry(): void
  /** Said after the problem, such as what still shows ("Showing saved messages."). */
  note?: string
  /** Whether to show the "Reconnecting…" line; false where the screen already says it (a header). */
  hint?: boolean
}) {
  const problem = connectionProblem(name, view)
  if (problem) {
    return (
      <div className="m-conn-notice" role="status">
        <span>{note ? `${problem.replace(/\.?$/, '.')} ${note}` : problem}</span>
        <Button variant="ghost" onClick={onRetry}>Retry</Button>
      </div>
    )
  }
  if (hint && view.link === 'connecting' && view.reconnecting) {
    return (
      <div className="m-conn-notice m-conn-notice--quiet" role="status">
        <Loader2 size={12} className="m-sb-spin" aria-hidden />
        <span>Reconnecting…</span>
      </div>
    )
  }
  return null
}
