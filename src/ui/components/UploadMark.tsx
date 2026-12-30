// The mark over a picture, video frame or file of a message that is still going up (bot chats and threads): the
// message shows at once with its real thumbnails, dimmed a little, with a small ring and the percent while its files go
// up ("Preparing…" while the phone still reads them), a clock while it waits, and Retry when it could not be sent. It sits inside the thumbnail's own
// box, so the box keeps the size the sent message has and nothing moves when the computer's copy takes its place.
import { useRef, useSyncExternalStore } from 'react'
import { subscribeUploads, uploadStep } from '../../connection/uploadProgress'
import { Clock, RefreshCw } from './icons'
import './uploadMark.css'

export type UploadPhase =
  /** Going up now; `percent` once the first part is known, `preparing` while the phone reads the files before it. */
  | { kind: 'sending'; percent?: number; preparing?: true }
  /** Queued: the link is down or other messages go first. */
  | { kind: 'waiting' }
  /** Not sent: `onRetry` sends it again (same key, same files). */
  | { kind: 'failed'; onRetry?: () => void }
  /** Just sent: the full ring fades out, and the picture stays as it is. */
  | { kind: 'done' }

const SENDING: UploadPhase = { kind: 'sending' }

/**
 * How far the files of the message `key` have come, for its mark: `before` until its send starts. The last percent
 * stays once the files are up, until the message's place is taken, and through a try again, which goes on from there.
 */
export function useUploadPhase(key: string | undefined, before: UploadPhase = SENDING): UploadPhase {
  const step = useSyncExternalStore(subscribeUploads, () => (key ? uploadStep(key) : undefined))
  const last = useRef<{ key?: string; percent?: number }>({})
  if (last.current.key !== key) last.current = { key }
  if (typeof step === 'number') last.current.percent = step
  const { percent } = last.current
  if (percent !== undefined) return { kind: 'sending', percent }
  return step === 'preparing' ? { kind: 'sending', preparing: true } : before
}

const RADIUS = 13
const CIRCUMFERENCE = 2 * Math.PI * RADIUS

export function UploadMark({ phase, name }: { phase: UploadPhase; name?: string }) {
  const what = name ? ` ${name}` : ''
  if (phase.kind === 'failed') {
    return (
      <span className="m-upload" data-phase="failed">
        {phase.onRetry ? (
          <button type="button" className="m-upload__retry" aria-label={`Retry sending${what}`} onClick={(event) => { event.stopPropagation(); phase.onRetry!() }}>
            <RefreshCw size={18} aria-hidden />
          </button>
        ) : (
          <span className="m-upload__disc" role="img" aria-label={`Not sent${what}`}><RefreshCw size={18} aria-hidden /></span>
        )}
      </span>
    )
  }
  if (phase.kind === 'done') {
    return (
      <span className="m-upload" data-phase="done" aria-hidden="true">
        <span className="m-upload__disc">
          <svg className="m-upload__ring" viewBox="0 0 32 32">
            <circle className="m-upload__track" cx="16" cy="16" r={RADIUS} />
            <circle className="m-upload__arc" cx="16" cy="16" r={RADIUS} strokeDasharray={CIRCUMFERENCE} strokeDashoffset={0} />
          </svg>
        </span>
      </span>
    )
  }
  if (phase.kind === 'waiting') {
    return (
      <span className="m-upload" data-phase="waiting">
        <span className="m-upload__disc" role="img" aria-label={`Waiting to send${what}`}><Clock size={18} aria-hidden /></span>
      </span>
    )
  }
  const percent = phase.percent
  const underOne = percent !== undefined && percent > 0 && percent < 1
  return (
    <span className="m-upload" data-phase="sending">
      <span
        className="m-upload__disc"
        role="progressbar"
        aria-label={`Sending${what}`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuetext={underOne ? 'Less than 1%' : phase.preparing ? 'Preparing' : undefined}
        {...(percent !== undefined ? { 'aria-valuenow': percent } : {})}
      >
        <svg className={`m-upload__ring${percent === undefined ? ' is-unknown' : ''}`} viewBox="0 0 32 32" aria-hidden="true">
          <circle className="m-upload__track" cx="16" cy="16" r={RADIUS} />
          <circle
            className="m-upload__arc"
            cx="16"
            cy="16"
            r={RADIUS}
            strokeDasharray={CIRCUMFERENCE}
            strokeDashoffset={CIRCUMFERENCE * (1 - (percent === undefined ? 0.25 : Math.max(0.04, percent / 100)))}
          />
        </svg>
      </span>
      {percent !== undefined
        ? <span className="m-upload__percent" aria-hidden="true">{underOne ? '<1' : percent}%</span>
        : phase.preparing && <span className="m-upload__percent m-upload__preparing" aria-hidden="true">Preparing…</span>}
    </span>
  )
}
