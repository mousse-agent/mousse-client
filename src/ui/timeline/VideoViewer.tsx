// A video full screen, for a video a person sent in a thread (SentFiles.tsx) and a bot chat's videos: read from its
// computer to the phone first (`load`, a file in `replyFiles.ts`), with how far it came, then played with the system's
// controls. A video this phone still has plays at once from its own address (`src`). Back or Close stops reading it.
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { mayFetchAgain, shownAddress, type ReplyFileFailure, type ReplyFileLoad } from '../lib/replyFiles'
import { pauseOtherMedia } from '../lib/playOne'
import { useBackLayer } from '../state/backLayers'
import { Spinner } from '../components/primitives'
import { X } from './icons'
import './sentFiles.css'

export interface VideoViewerProps {
  name: string
  /** The video read to the phone; not used when `src` is given. */
  load?: ReplyFileLoad
  /** Where it plays from now, without reading it (a video this phone sent). */
  src?: string
  /** The computer it comes from, for the progress line. */
  from: string
  /** Reads it (again). */
  start?(): void
  /** Stops a read under way. */
  stop?(): void
  failureLine(reason: ReplyFileFailure): string
  /** Hands a video this phone can't play here to another app. */
  onElsewhere?(): void
  onClose(): void
  /** The video is ready to play from `address`: a poster may be made from it. */
  onReady?(address: string): void
}

export function VideoViewer({ name, load = { step: 'idle' }, src: own, from, start, stop, failureLine, onElsewhere, onClose, onReady }: VideoViewerProps) {
  const [unplayable, setUnplayable] = useState(false)
  const close = useRef<HTMLButtonElement>(null)
  const latest = useRef({ load, stop })
  latest.current = { load, stop }
  const shut = () => {
    // Also a read about to begin (its size or kept copy still being looked up, a retry after a failure): it never begins.
    if (latest.current.load.step !== 'ready') latest.current.stop?.()
    onClose()
  }
  useBackLayer(true, shut)
  const begin = () => {
    setUnplayable(false)
    start?.()
  }
  // A file already read plays at once, and one that failed waits for Try again. Opened again while the read it stopped
  // is still ending, it starts a new read once that one is cancelled.
  const cancelled = load.step === 'failed' && load.reason === 'cancelled'
  useEffect(() => {
    if (!own && (load.step === 'idle' || cancelled)) begin()
  }, [load.step, cancelled, own])
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    close.current?.focus()
    return () => opener?.focus()
  }, [])
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') shut()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const src = own ?? (load.step === 'ready' ? shownAddress(load) : undefined)
  const told = useRef<string>(undefined)
  useEffect(() => {
    if (!src || told.current === src) return
    told.current = src
    onReady?.(src)
  }, [src])
  let body
  if (src && !unplayable) {
    body = (
      <video
        className="m-tl-video__player"
        src={src}
        controls
        autoPlay
        playsInline
        aria-label={name}
        onPlay={(event) => pauseOtherMedia(event.currentTarget)}
        onError={() => setUnplayable(true)}
      />
    )
  } else if (load.step === 'failed' && load.reason !== 'cancelled' && !own) {
    body = (
      <div className="m-tl-video__state">
        <p role="alert">{failureLine(load.reason)}</p>
        {mayFetchAgain(load.reason) && start && (
          <button type="button" className="m-tl-video__retry" onClick={begin}>
            Try again
          </button>
        )}
      </div>
    )
  } else if (unplayable || (load.step === 'ready' && !src)) {
    body = (
      <div className="m-tl-video__state">
        <p role="alert">{onElsewhere ? 'Mousse can’t play this video.' : 'This video can’t be played on this phone.'}</p>
        {onElsewhere && (
          <button type="button" className="m-tl-video__retry" onClick={onElsewhere}>
            Open in another app
          </button>
        )}
      </div>
    )
  } else {
    const percent = load.step === 'reading' && load.size > 0 ? Math.min(100, Math.floor((load.received / load.size) * 100)) : 0
    body = (
      <div className="m-tl-video__state">
        <Spinner size={28} />
        <p role="status">Getting the video from {from}… {percent}%</p>
        <span className="m-tl-video__bar" role="progressbar" aria-label={`Getting ${name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
          <span style={{ width: `${percent}%` }} />
        </span>
      </div>
    )
  }
  return createPortal(
    <div className="m-tl-lightbox m-tl-video" role="dialog" aria-modal="true" aria-label={name}>
      {body}
      <button ref={close} type="button" className="m-tl-lightbox__close" aria-label="Close video" onClick={shut}>
        <X size={20} />
      </button>
    </div>,
    document.body,
  )
}
