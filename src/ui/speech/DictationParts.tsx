import { useLayoutEffect, useRef, type PointerEvent } from 'react'
import { CircleAlert, Loader2, X } from '../components/icons'
import type { SentWords } from '../../connection/speech'
import type { AudioLevels } from './audioLevels'
import { SpeechHistoryWave } from './SpeechHistoryWave'
import { formatDuration } from './useDictation'
import './speech.css'

// Dictation in the composer, "words in place": the text box stays, and while dictating the row under it is the
// recorder (as the desktop's footer), with Done in send's place.

/** Buttons that leave the text box its focus and selection, where the words go. */
const keepFocus = (event: PointerEvent) => event.preventDefault()

/** Space between the text and where the words land, as the words will get when inserted (insertTranscript). */
const room = (text: string, edge: RegExp) => (text && !edge.test(text) ? ' ' : '')

/**
 * The text as it will read once the words land: the draft, the words heard so far where they go (in the accent, and
 * dimmed while they may still change), and a caret after them while listening; while transcribing, a shimmer until the
 * first words come. It lies over the text box,
 * which keeps its place, height and focus underneath; the selection the words replace is left out.
 */
export function DictationText({ text, start, end, words, pending }: { text: string; start: number; end: number; words: SentWords | null; pending: boolean }) {
  const box = useRef<HTMLDivElement>(null)
  const caret = useRef<HTMLSpanElement>(null)
  const before = text.slice(0, start)
  const after = text.slice(end)
  const heard = !!words && !!(words.settled + words.open)

  // A draft taller than the box: keep the words and the caret in view.
  useLayoutEffect(() => {
    const element = box.current
    const mark = caret.current
    if (!element || !mark || element.scrollHeight <= element.clientHeight) return
    const pad = 12
    const top = mark.offsetTop - pad
    const bottom = mark.offsetTop + mark.offsetHeight + pad
    if (bottom > element.scrollTop + element.clientHeight) element.scrollTop = bottom - element.clientHeight
    else if (top < element.scrollTop) element.scrollTop = top
  })

  return (
    <>
      <div ref={box} className="m-composer__input m-dictation-text" aria-hidden="true" data-testid="dictation-text">
        {before}
        {room(before, /\s$/)}
        {heard && <span className="m-dictation-text__heard">{words.settled}<span className="m-dictation-text__open">{words.open}</span></span>}
        {!heard && pending && <span className="m-dictation-text__pending" />}
        <span ref={caret} className={pending ? 'm-dictation-text__caret m-dictation-text__caret--hidden' : 'm-dictation-text__caret'} />
        {heard && room(after, /^\s/)}
        {after}
      </div>
      {/* The text box already reads the draft; the words are read once they stay. */}
      <span className="m-sr-only" role="status">{words?.settled}</span>
    </>
  )
}

/**
 * The recorder under the text: a still red dot, the time and the scrolling wave, then Cancel; while the recording
 * turns into text it says so in the same place, and Cancel stops waiting.
 */
export function DictationRecorder({ phase, duration, levels, onCancel }: { phase: 'recording' | 'transcribing'; duration: number; levels: AudioLevels | null; onCancel(): void }) {
  return (
    <div className="m-recorder">
      {phase === 'recording' ? (
        <div className="m-recorder__status" role="group" aria-label="Recording">
          <span className="m-recorder__dot" aria-hidden="true" />
          <span className="m-recorder__time" role="timer" aria-label="Recording time">{formatDuration(duration)}</span>
          <SpeechHistoryWave levels={levels} className="m-recorder__wave" />
        </div>
      ) : (
        <div className="m-recorder__status" role="status">
          <Loader2 size={16} className="m-speech-spin" aria-hidden="true" />
          <span className="m-recorder__label">Transcribing…</span>
        </div>
      )}
      <button
        type="button"
        className="m-composer__icon m-recorder__cancel"
        aria-label={phase === 'recording' ? 'Cancel recording' : 'Stop transcribing'}
        onPointerDown={keepFocus}
        onClick={onCancel}
      >
        <X size={20} />
      </button>
    </div>
  )
}

/** A microphone or dictation error under the text, with Retry and Dismiss. */
/** `resend`: Retry sends the kept recording to the computer again rather than recording anew. */
export function DictationError({ message, retryDisabled, resend = false, onRetry, onDismiss }: { message: string; retryDisabled: boolean; resend?: boolean; onRetry(): void; onDismiss(): void }) {
  return (
    <div className="m-dictation-error" role="alert">
      <CircleAlert size={18} aria-hidden="true" />
      <p>{message}</p>
      <button type="button" className="m-dictation-error__retry" aria-label={resend ? 'Send the recording again' : 'Retry microphone'} disabled={retryDisabled} onPointerDown={keepFocus} onClick={onRetry}>Retry</button>
      <button type="button" className="m-dictation-error__dismiss" aria-label="Dismiss" onClick={onDismiss}><X size={18} /></button>
    </div>
  )
}
