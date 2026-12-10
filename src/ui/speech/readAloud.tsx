import { createContext, useContext, useEffect, useSyncExternalStore, type ReactNode } from 'react'
import { SpeechError, type ComputerSpeech, type SpeechClip } from '../../connection/speech'
import { errorMessage } from '../hooks/useAsync'
import { Loader2, Pause, Play, Stop, VolumeHigh } from '../components/icons'
import { SpeechModelSheet } from './SpeechModelSheet'
import { showToast } from '../toast/toastStore'
import './speech.css'

/**
 * Read aloud on the phone, as on the desktop (readAloudStore, ReadAloudButton): one message speaks
 * at a time; the computer voices it with its read aloud model and voice and streams the audio,
 * which plays here clip by clip while the rest is still being made. Without a computer that offers
 * speech, the phone's own voice reads it paragraph by paragraph. As in the mobile app, a bar shows
 * the message being read with pause, resume and stop, and leaving the app pauses it.
 */

export type ReadAloudStatus = 'idle' | 'loading' | 'playing' | 'paused'

interface PendingRead {
  speech: ComputerSpeech
  key: string
  text: string
}

interface ReadAloudState {
  /** Voice chat is on: read aloud is unavailable until it ends. */
  blocked: boolean
  activeKey: string | null
  status: ReadAloudStatus
  /** The start of the message being read, for the bar. */
  excerpt: string
  error: { key: string; message: string } | null
  /** The message to read once a model is chosen in the chooser. */
  chooser: PendingRead | null
}

const ERROR_VISIBLE_MS = 6000
const EXCERPT_LENGTH = 80

interface PlayerEvents {
  playing(): void
  done(): void
  failed(error: Error): void
}

interface Playback {
  pause(): void
  resume(): void
  stop(): void
}

const asError = (error: unknown): Error => (error instanceof Error ? error : new Error(String(error)))

/** play() interrupted by pause() rejects with AbortError: that is the pause, not a failure. */
const isAbort = (error: unknown): boolean => !!error && typeof error === 'object' && (error as { name?: unknown }).name === 'AbortError'

/** Plays clips in order through audio elements, which keep the pitch when the rate changes. */
export class ClipPlayer implements Playback {
  private readonly queue: SpeechClip[] = []
  private current: { audio: HTMLAudioElement; url: string } | null = null
  private finished = false
  private stopped = false
  private paused = false

  constructor(private readonly events: PlayerEvents) {}

  push(clip: SpeechClip): void {
    if (this.stopped) return
    this.queue.push(clip)
    if (!this.current && !this.paused) this.next()
  }

  /** No more clips will come; ends once the last one has played. */
  end(): void {
    this.finished = true
    if (!this.current && this.queue.length === 0 && !this.stopped && !this.paused) this.events.done()
  }

  /** Holds the clip playing where it is; clips still coming wait. */
  pause(): void {
    if (this.stopped || this.paused) return
    this.paused = true
    this.current?.audio.pause()
  }

  resume(): void {
    if (this.stopped || !this.paused) return
    this.paused = false
    const current = this.current
    if (!current) return this.next()
    const audio = current.audio
    audio.play().then(() => { if (this.current?.audio === audio && !this.paused) this.events.playing() }).catch((error: unknown) => {
      if (this.current?.audio !== audio || (this.paused && isAbort(error))) return
      this.fail(asError(error))
    })
  }

  stop(): void {
    this.stopped = true
    this.queue.length = 0
    this.release()
  }

  private release(): void {
    const current = this.current
    this.current = null
    if (!current) return
    current.audio.onended = null
    current.audio.onerror = null
    current.audio.pause()
    current.audio.removeAttribute('src')
    URL.revokeObjectURL(current.url)
  }

  private next(): void {
    this.release()
    // While paused the next clip waits in the queue; resume() starts it.
    if (this.stopped || this.paused) return
    const clip = this.queue.shift()
    if (!clip) {
      if (this.finished) this.events.done()
      return
    }
    const url = URL.createObjectURL(new Blob([clip.bytes as Uint8Array<ArrayBuffer>], { type: clip.mimeType }))
    const audio = new Audio(url)
    audio.preservesPitch = true
    audio.playbackRate = clip.rate
    this.current = { audio, url }
    audio.onended = () => this.next()
    audio.onerror = () => this.fail(new Error('The audio from the computer could not be played.'))
    Promise.resolve()
      // Paused before this clip's play ran: it starts on resume instead.
      .then(() => (this.current?.audio === audio && !this.paused ? audio.play() : undefined))
      .then(
        () => {
          if (this.current?.audio !== audio) return
          // Paused while play() was settling: hold it there.
          if (this.paused) audio.pause()
          else this.events.playing()
        },
        (error: unknown) => {
          if (this.current?.audio !== audio || (this.paused && isAbort(error))) return
          this.fail(asError(error))
        },
      )
  }

  private fail(error: Error): void {
    this.stop()
    this.events.failed(error)
  }
}

/** Markdown as words to speak, without code, link addresses or formatting marks. */
export function plainText(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[#*_>~|-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** The message's paragraphs as plain text: what the phone's voice speaks, and resumes from. */
export function paragraphs(markdown: string): string[] {
  return markdown.replace(/```[\s\S]*?```/g, '\n\n').split(/\n\s*\n/).map(plainText).filter(Boolean)
}

export const canSpeakOnDevice = (): boolean =>
  typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined'

/**
 * Speaks paragraphs with the phone's voice. Pausing cancels the paragraph being spoken and resuming
 * starts it again, as the mobile app does on Android, where speechSynthesis.pause is unreliable.
 */
export class DevicePlayer implements Playback {
  private index = 0
  private generation = 0
  private stopped = false

  constructor(private readonly parts: string[], private readonly events: PlayerEvents) {}

  play(): void {
    if (this.stopped) return
    const generation = ++this.generation
    const synth = window.speechSynthesis
    synth.cancel()
    const text = this.parts[this.index]
    if (text === undefined) {
      this.stopped = true
      this.events.done()
      return
    }
    const utterance = new SpeechSynthesisUtterance(text)
    utterance.onstart = () => { if (generation === this.generation) this.events.playing() }
    utterance.onend = () => {
      if (generation !== this.generation || this.stopped) return
      this.index += 1
      this.play()
    }
    utterance.onerror = (event) => {
      if (generation !== this.generation || this.stopped) return
      if (event.error === 'interrupted' || event.error === 'canceled') return
      this.stop()
      this.events.failed(new Error('The phone could not read this message aloud.'))
    }
    synth.speak(utterance)
  }

  pause(): void {
    if (this.stopped) return
    this.generation += 1
    window.speechSynthesis.cancel()
  }

  resume(): void {
    this.play()
  }

  stop(): void {
    if (this.stopped) return
    this.stopped = true
    this.generation += 1
    window.speechSynthesis.cancel()
  }
}

class ReadAloudStore {
  private state: ReadAloudState = { blocked: false, activeKey: null, status: 'idle', excerpt: '', error: null, chooser: null }
  private readonly listeners = new Set<() => void>()
  private session: { id: number; controller: AbortController; player: Playback } | null = null
  private lastId = 0
  private errorTimer: ReturnType<typeof setTimeout> | null = null

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  get = (): ReadAloudState => this.state

  private set(change: Partial<ReadAloudState>): void {
    this.state = { ...this.state, ...change }
    for (const listener of this.listeners) listener()
  }

  /** Says why reading failed in a toast, and marks the message's button meanwhile. */
  private showError(key: string, message: string): void {
    if (this.errorTimer) clearTimeout(this.errorTimer)
    showToast({ key: 'read-aloud', tone: 'error', message })
    this.set({ error: { key, message } })
    this.errorTimer = setTimeout(() => {
      this.errorTimer = null
      if (this.state.error?.key === key) this.set({ error: null })
    }, ERROR_VISIBLE_MS)
  }

  /**
   * Starts reading the message, or stops it when it is the one speaking. Without `speech` the
   * phone's own voice reads it.
   */
  toggle(speech: ComputerSpeech | undefined, key: string, text: string): void {
    if (this.state.blocked) return
    if (this.state.activeKey === key && this.state.status !== 'idle') {
      this.stop()
      return
    }
    if (speech) this.start({ speech, key, text })
    else this.startOnDevice(key, text)
  }

  pause = (): void => {
    if (!this.session || (this.state.status !== 'playing' && this.state.status !== 'loading')) return
    this.session.player.pause()
    this.set({ status: 'paused' })
  }

  resume = (): void => {
    if (!this.session || this.state.status !== 'paused') return
    this.set({ status: 'playing' })
    this.session.player.resume()
  }

  stop = (): void => {
    const current = this.session
    this.session = null
    current?.controller.abort()
    current?.player.stop()
    if (this.state.activeKey !== null || this.state.status !== 'idle') this.set({ activeKey: null, status: 'idle', excerpt: '' })
  }

  /** Voice chat started or ended: while it runs nothing is read aloud, and the buttons hide. */
  setBlocked = (blocked: boolean): void => {
    if (blocked) {
      this.stop()
      if (this.state.chooser) this.set({ chooser: null })
    }
    if (this.state.blocked !== blocked) this.set({ blocked })
  }

  closeChooser = (): void => this.set({ chooser: null })

  /**
   * A model was chosen in the chooser `asked` opened: read that message. A choice that lands after the chooser was
   * cancelled or opened again for another message reads nothing.
   */
  chosen = (asked: PendingRead | null = this.state.chooser): void => {
    const pending = this.state.chooser
    if (!pending || pending !== asked) return
    this.set({ chooser: null })
    if (!this.state.blocked) this.start(pending)
  }

  /** Begins a read; its player's events reach the store only while it is the current read. */
  private begin(key: string, text: string) {
    this.stop()
    const id = ++this.lastId
    const controller = new AbortController()
    const mine = (): boolean => this.session?.id === id
    const finish = (): void => {
      if (!mine()) return
      this.session = null
      this.set({ activeKey: null, status: 'idle', excerpt: '' })
    }
    const excerpt = plainText(text)
    this.set({ activeKey: key, status: 'loading', excerpt: excerpt.length > EXCERPT_LENGTH ? `${excerpt.slice(0, EXCERPT_LENGTH).trimEnd()}…` : excerpt, error: null })
    const events: PlayerEvents = {
      playing: () => { if (mine() && this.state.status === 'loading') this.set({ status: 'playing' }) },
      done: finish,
      failed: (error) => {
        if (!mine()) return
        controller.abort()
        finish()
        this.showError(key, errorMessage(error))
      },
    }
    return { id, controller, mine, finish, events }
  }

  private startOnDevice(key: string, text: string): void {
    if (!canSpeakOnDevice()) return
    const parts = paragraphs(text)
    if (parts.length === 0) return
    const { id, controller, events } = this.begin(key, text)
    const player = new DevicePlayer(parts, events)
    this.session = { id, controller, player }
    player.play()
  }

  private start(read: PendingRead): void {
    const { id, controller, mine, finish, events } = this.begin(read.key, read.text)
    const player = new ClipPlayer(events)
    this.session = { id, controller, player }
    read.speech.speak(read.text, { onClip: (clip) => { if (mine()) player.push(clip) }, signal: controller.signal }).then(
      () => { if (mine()) player.end() },
      (error: unknown) => {
        if (!mine()) return
        player.stop()
        finish()
        if (error instanceof SpeechError && error.code === 'no_model') {
          this.set({ chooser: read })
          return
        }
        if (controller.signal.aborted) return
        this.showError(read.key, errorMessage(error))
      },
    )
  }
}

export const readAloud = new ReadAloudStore()

export function useReadAloud(): ReadAloudState {
  return useSyncExternalStore(readAloud.subscribe, readAloud.get)
}

const SpeechContext = createContext<ComputerSpeech | undefined>(undefined)

/** The computer's speech models for this thread, when it offers them. */
export function useComputerSpeech(): ComputerSpeech | undefined {
  return useContext(SpeechContext)
}

/**
 * Gives a thread's messages the computer's read aloud, and hosts its first-use chooser. Leaving
 * or changing the thread stops reading; leaving the app pauses it.
 */
export function SpeechProvider({ speech, scope, children }: { speech?: ComputerSpeech; scope?: string; children: ReactNode }) {
  const state = useReadAloud()
  // The read this chooser was opened for: the choice it saves reads that one only.
  const asked = state.chooser
  // A new thread or chat (the wide layout keeps this mounted, and a link can open another) or computer stops the
  // message being read, and drops one still waiting for a voice to be chosen, so it is never read in the next.
  useEffect(() => () => {
    readAloud.stop()
    if (readAloud.get().chooser) readAloud.closeChooser()
  }, [speech, scope])
  useEffect(() => {
    const onVisibility = () => { if (document.visibilityState === 'hidden') readAloud.pause() }
    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  }, [])
  return (
    <SpeechContext.Provider value={speech}>
      {children}
      {speech && (
        <SpeechModelSheet
          open={state.chooser?.speech === speech}
          kind="readAloud"
          speech={speech}
          continues
          onClose={readAloud.closeChooser}
          onChosen={() => readAloud.chosen(asked)}
        />
      )}
    </SpeechContext.Provider>
  )
}

/**
 * The message read aloud button: speaker to start, spinner while loading, stop while playing or
 * paused. Uses the computer's voice when it offers one, else the phone's. `toolbar` styles it as
 * one of the timeline's message actions.
 */
export function ReadAloudButton({ speechKey, text, toolbar = false, className, iconSize, onToggle }: {
  speechKey: string
  text: string
  toolbar?: boolean
  /** Styles it as another row's action (a bot reply's tools, the selection bar) instead. */
  className?: string
  iconSize?: number
  /** Called after the tap started or stopped reading, as the selection bar closes. */
  onToggle?: () => void
}) {
  const speech = useContext(SpeechContext)
  const state = useReadAloud()
  if (state.blocked || (!speech && !canSpeakOnDevice()) || !text.trim()) return null
  const status = state.activeKey === speechKey ? state.status : 'idle'
  const error = state.error?.key === speechKey ? state.error.message : null
  const active = status !== 'idle'
  const label = active ? 'Stop reading' : 'Read aloud'
  const size = iconSize ?? (toolbar ? 14 : 15)
  const icon = status === 'loading' ? <Loader2 size={size} className="m-speech-spin" /> : active ? <Stop size={size} /> : <VolumeHigh size={size} />
  const button = (
    <button
      type="button"
      className={className ?? (toolbar ? 'm-tl-action' : 'm-read-aloud__button')}
      aria-label={label}
      title={status === 'loading' ? 'Loading voice, tap to stop' : label}
      aria-busy={status === 'loading' || undefined}
      data-read-aloud={status}
      {...(toolbar ? { 'data-pinned': active || undefined } : { 'data-active': active || error ? '' : undefined })}
      onClick={(event) => {
        // Not the row's own tap, which would select the message.
        event.stopPropagation()
        readAloud.toggle(speech, speechKey, text)
        onToggle?.()
      }}
    >
      {icon}
    </button>
  )
  if (toolbar || className) return button
  return <div className="m-read-aloud">{button}</div>
}

/**
 * The mobile app's read aloud bar (ReadAloudBar): while a message is read, shows which one with
 * pause or resume and stop, above the composer.
 */
export function ReadAloudBar() {
  const state = useReadAloud()
  if (state.activeKey === null || state.status === 'idle') return null
  const paused = state.status === 'paused'
  const loading = state.status === 'loading'
  return (
    <div className="m-read-aloud-bar" role="region" aria-label="Read aloud">
      <span className="m-read-aloud-bar__icon" aria-hidden>
        {loading ? <Loader2 size={15} className="m-speech-spin" /> : <VolumeHigh size={15} />}
      </span>
      <span className="m-read-aloud-bar__text">
        <span className="m-read-aloud-bar__status" role="status">{loading ? 'Loading voice' : paused ? 'Paused' : 'Reading aloud'}</span>
        <span className="m-read-aloud-bar__excerpt">{state.excerpt}</span>
      </span>
      <button type="button" className="m-read-aloud-bar__button" aria-label={paused ? 'Resume reading' : 'Pause reading'} onClick={paused ? readAloud.resume : readAloud.pause}>
        {paused ? <Play size={16} /> : <Pause size={16} />}
      </button>
      <button type="button" className="m-read-aloud-bar__button" aria-label="Stop reading" onClick={readAloud.stop}>
        <Stop size={16} />
      </button>
    </div>
  )
}
