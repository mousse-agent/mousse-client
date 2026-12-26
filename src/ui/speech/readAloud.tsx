import { createContext, useContext, useEffect, useSyncExternalStore, type ReactNode } from 'react'
import { Capacitor } from '@capacitor/core'
import { SpeechError, splitSpeakParts, type ComputerSpeech, type SpeechClip } from '../../connection/speech'
import { errorMessage } from '../hooks/useAsync'
import { voiceValues } from '../lib/voicePrefs'
import { Loader2, Pause, Play, Stop, VolumeHigh } from '../components/icons'
import { SpeechModelSheet } from './SpeechModelSheet'
import type { ClipPlayed } from './heardReply'
import { offerSpeech, type BackgroundSpeech, type SpeechSource } from './backgroundVoice'
import './speech.css'

/**
 * Read aloud on the phone, as on the desktop (readAloudStore, ReadAloudButton): one message speaks
 * at a time; the computer voices it with its read aloud model and voice and streams the audio,
 * which plays here clip by clip while the rest is still being made. The phone never makes speech
 * itself: without a computer that offers speech, it says so. As in the mobile app, a bar shows
 * the message being read with pause, resume and stop. On Android it goes on when the app leaves the
 * screen or the phone is locked, with a notification (backgroundVoice.ts); elsewhere leaving pauses it.
 *
 * Reading is quiet when something goes wrong: a long reply is voiced in parts, each fetched while
 * the one before plays and retried a few times when it fails; a part or clip that still fails is
 * skipped. Only a read that cannot start at all ends, and then the button just goes back to idle
 * with a short hint in its tooltip. Failures go to the console, never to a toast.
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
  /** Why the last read of this message could not start: a quiet hint on its button, for a few seconds. */
  hint: { key: string; message: string } | null
  /** The message to read once a model is chosen in the chooser. */
  chooser: PendingRead | null
}

const HINT_VISIBLE_MS = 4000
const EXCERPT_LENGTH = 80
/** Waits before each new try of a part that failed. */
export const SPEAK_RETRY_DELAYS_MS = [300, 1000, 2500]

/** Refusals that another try would only repeat. */
const FINAL_CODES = new Set(['no_model', 'invalid', 'unsupported'])

const warn = (message: string, error?: unknown): void => console.warn(`[read aloud] ${message}`, ...(error === undefined ? [] : [errorMessage(error)]))

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve() }
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done)
  })
}

interface PlayerEvents {
  playing(): void
  done(): void
  /** A clip could not be played: ends the playback. Without it, the clip is skipped instead. */
  failed?(error: Error): void
  /**
   * The phone stopped the audio (a call, another app that plays): it is paused, until `resume`, or `playing` when the
   * phone lets it go on. Without it, the audio waits for the phone alone.
   */
  held?(): void
}

interface Playback {
  pause(): void
  resume(): void
  stop(): void
}

/** play() interrupted by pause() rejects with AbortError: that is the pause, not a failure. */
const isAbort = (error: unknown): boolean => !!error && typeof error === 'object' && (error as { name?: unknown }).name === 'AbortError'

const asError = (error: unknown): Error => (error instanceof Error ? error : new Error(String(error)))

interface LoadedClip {
  clip: SpeechClip
  audio: HTMLAudioElement
  url: string
}

/** An audio element for `clip`, loading its audio at once. `volume`: of the full volume; some phones (iOS) ignore it. */
function load(clip: SpeechClip, volume = 1): LoadedClip {
  const url = URL.createObjectURL(new Blob([clip.bytes as Uint8Array<ArrayBuffer>], { type: clip.mimeType }))
  const audio = new Audio()
  audio.preload = 'auto'
  audio.src = url
  audio.preservesPitch = true
  audio.playbackRate = clip.rate
  if (volume < 1) audio.volume = volume
  return { clip, audio, url }
}

/**
 * Whether the page can set how loud a sound plays. iOS keeps every sound at the volume of the phone's buttons. A volume
 * set there even reads back as set until WebKit quietly puts it back a moment later, so asking the element cannot tell:
 * the platform does.
 */
function canSetVolume(): boolean {
  return !volumeLocked()
}

/** iOS (the app, or Safari on an iPhone or iPad), where an <audio> element plays at the volume of the phone's buttons. */
export function volumeLocked(): boolean {
  if (Capacitor.getPlatform() === 'ios') return true
  const { userAgent, maxTouchPoints } = navigator
  // Safari on an iPhone or iPad, which calls itself a Mac.
  return /iP(hone|ad|od)/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1)
}

/** Notes how far a clip has played, from the sound itself. */
function listenedTo({ audio, sound }: { audio: HTMLAudioElement; sound: ClipPlayed }): void {
  const { currentTime, duration } = audio
  const known = Number.isFinite(duration) && duration > 0
  if (known) sound.seconds = duration
  // Of a clip whose length the phone cannot read, only that it was begun is known.
  if (sound.share < 1 && currentTime > 0) sound.share = known ? Math.min(1, currentTime / duration) : 0.5
}

function unload({ audio, url }: LoadedClip): void {
  audio.onended = null
  audio.onerror = null
  audio.onpause = null
  audio.onplay = null
  audio.pause()
  audio.removeAttribute('src')
  URL.revokeObjectURL(url)
}

/**
 * Plays clips in order through audio elements, which keep the pitch when the rate changes. While a
 * clip plays, the next one loads in its own element, so it starts with almost no gap; a clip pushed
 * with `gapMs` waits that long after the one before ended. A clip that cannot be played ends the
 * playback when the caller handles `failed`, and is skipped otherwise.
 */
export class ClipPlayer implements Playback {
  private readonly queue: { clip: SpeechClip; gapMs: number; sound: ClipPlayed }[] = []
  /** What came out of the speaker of each clip, in the order they were pushed. */
  private readonly sounds: ClipPlayed[] = []
  /** Clips taken from the queue to play so far. */
  private started = 0
  private readonly waiters = new Set<() => void>()
  private current: (LoadedClip & { sound: ClipPlayed }) | null = null
  /** The next clip in the queue, loading while the one before plays. */
  private prepared: LoadedClip | null = null
  /** The pause before the next clip, while it runs. */
  private gap: ReturnType<typeof setTimeout> | null = null
  /** When the last clip stopped playing. */
  private endedAt = Number.NEGATIVE_INFINITY
  private finished = false
  private stopped = false
  private paused = false
  /** Paused by the phone, which may let it go on by itself. */
  private heldByPhone = false
  /** Lowers the volume while the sound fades out. */
  private fade: ReturnType<typeof setInterval> | null = null

  constructor(private readonly events: PlayerEvents, private readonly volume = 1) {}

  push(clip: SpeechClip, gapMs = 0): void {
    if (this.stopped) return
    const sound: ClipPlayed = { share: 0 }
    this.sounds.push(sound)
    this.queue.push({ clip, gapMs, sound })
    if (!this.current && !this.gap && !this.paused) this.next()
    // Held, it loads meanwhile, so it starts at once on resume.
    else this.prepare()
  }

  /**
   * Lowers the sound to nothing over `ms`, with nothing after it; the caller stops it then. False where the page cannot
   * set the volume (iOS), and nothing changes.
   */
  fadeOut(ms: number): boolean {
    if (this.stopped || !canSetVolume()) return false
    this.queue.length = 0
    // The clip loading next never plays: its audio goes now.
    if (this.prepared) unload(this.prepared)
    this.prepared = null
    const audio = this.current?.audio
    if (!audio || this.fade) return true
    const from = audio.volume
    const started = Date.now()
    this.fade = setInterval(() => {
      const left = Math.max(0, 1 - (Date.now() - started) / ms)
      // Quieter faster at first, so it sounds like a fade and not a cut.
      audio.volume = from * left * left
      if (!left) this.clearFade()
    }, 16)
    return true
  }

  private clearFade(): void {
    if (this.fade) clearInterval(this.fade)
    this.fade = null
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
    this.clearGap()
    this.current?.audio.pause()
  }

  resume(): void {
    if (this.stopped || !this.paused) return
    this.paused = false
    this.heldByPhone = false
    const current = this.current
    if (!current) return this.next()
    const audio = current.audio
    audio.play().then(() => { if (this.current?.audio === audio && !this.paused) this.events.playing() }).catch((error: unknown) => {
      if (this.current?.audio !== audio || (this.paused && isAbort(error))) return
      this.skip(error)
    })
  }

  stop(): void {
    this.stopped = true
    this.queue.length = 0
    this.clearFade()
    this.clearGap()
    this.release()
    if (this.prepared) unload(this.prepared)
    this.prepared = null
    for (const wake of this.waiters) wake()
  }

  /** How much of each clip has played, in the order they were pushed; it stays readable after `stop`. */
  played(): readonly ClipPlayed[] {
    if (this.current) listenedTo(this.current)
    return this.sounds
  }

  /**
   * Resolves once `count` clips have started playing, or it has nothing left to play, or it
   * stopped, or `signal` aborted.
   */
  whenStarted(count: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const check = () => {
        const idle = !this.current && this.queue.length === 0
        if (this.started < count && !idle && !this.stopped && !signal.aborted) return
        this.waiters.delete(check)
        signal.removeEventListener('abort', check)
        resolve()
      }
      this.waiters.add(check)
      signal.addEventListener('abort', check)
      check()
    })
  }

  private clearGap(): void {
    if (this.gap) clearTimeout(this.gap)
    this.gap = null
  }

  private release(): void {
    const current = this.current
    this.current = null
    if (!current) return
    this.endedAt = Date.now()
    listenedTo(current)
    unload(current)
  }

  /** Starts loading the next clip in the queue, unless it already is. */
  private prepare(): void {
    const head = this.queue[0]
    if (!head || this.stopped || this.prepared?.clip === head.clip) return
    if (this.prepared) unload(this.prepared)
    this.prepared = load(head.clip, this.volume)
  }

  private next(): void {
    this.release()
    // While paused the next clip waits in the queue; resume() starts it.
    if (this.stopped || this.paused) return
    const head = this.queue[0]
    if (!head) {
      for (const wake of this.waiters) wake()
      if (this.finished) this.events.done()
      return
    }
    // A pause before this clip counts from when the one before ended, so a clip that came late waits less.
    const wait = head.gapMs - (Date.now() - this.endedAt)
    if (wait > 0) {
      this.prepare()
      this.gap = setTimeout(() => {
        this.gap = null
        this.next()
      }, wait)
      return
    }
    this.queue.shift()
    this.started++
    for (const wake of this.waiters) wake()
    const loaded = this.prepared?.clip === head.clip ? this.prepared : load(head.clip, this.volume)
    this.prepared = null
    const { audio } = loaded
    const { sound } = head
    this.current = { ...loaded, sound }
    this.prepare()
    audio.onended = () => {
      sound.share = 1
      this.next()
    }
    audio.onerror = () => this.skip(new Error('The audio from the computer could not be played.'))
    if (this.events.held) {
      // A pause this player did not ask for, and not the one at the clip's end, is the phone's.
      audio.onpause = () => {
        if (this.paused || audio.ended || !audio.paused) return
        this.paused = true
        this.heldByPhone = true
        this.events.held?.()
      }
      audio.onplay = () => {
        if (!this.heldByPhone || audio.paused) return
        this.paused = false
        this.heldByPhone = false
        this.events.playing()
      }
    }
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
          this.skip(error)
        },
      )
  }

  private skip(error: unknown): void {
    if (this.events.failed) {
      this.stop()
      this.events.failed(asError(error))
      return
    }
    warn('skipped a clip that could not be played:', error)
    this.next()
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

/** Read aloud runs only on a computer's voice; the phone plays the audio it sends, nothing more. */
export const NO_COMPUTER_READ_MESSAGE = 'No computer is available to read aloud.'

class ReadAloudStore {
  private state: ReadAloudState = { blocked: false, activeKey: null, status: 'idle', excerpt: '', hint: null, chooser: null }
  private readonly listeners = new Set<() => void>()
  private session: { id: number; controller: AbortController; player: Playback } | null = null
  private lastId = 0
  private hintTimer: ReturnType<typeof setTimeout> | null = null

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  get = (): ReadAloudState => this.state

  private set(change: Partial<ReadAloudState>): void {
    this.state = { ...this.state, ...change }
    for (const listener of this.listeners) listener()
  }

  /** A read that could not start: its button's tooltip says why for a few seconds, nothing more. */
  private showHint(key: string, message: string): void {
    if (this.hintTimer) clearTimeout(this.hintTimer)
    this.set({ hint: { key, message } })
    this.hintTimer = setTimeout(() => {
      this.hintTimer = null
      if (this.state.hint?.key === key) this.set({ hint: null })
    }, HINT_VISIBLE_MS)
  }

  /**
   * Starts reading the message, or stops it when it is the one speaking. Without `speech` it says
   * no computer can read it.
   */
  toggle(speech: ComputerSpeech | undefined, key: string, text: string): void {
    if (this.state.blocked) return
    if (this.state.activeKey === key && this.state.status !== 'idle') {
      this.stop()
      return
    }
    if (speech) this.start({ speech, key, text })
    else {
      warn(NO_COMPUTER_READ_MESSAGE)
      this.showHint(key, NO_COMPUTER_READ_MESSAGE)
    }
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
    this.set({ activeKey: key, status: 'loading', excerpt: excerpt.length > EXCERPT_LENGTH ? `${excerpt.slice(0, EXCERPT_LENGTH).trimEnd()}…` : excerpt, hint: null })
    const events: PlayerEvents = {
      playing: () => { if (mine() && this.state.status !== 'playing') this.set({ status: 'playing' }) },
      done: finish,
      held: () => { if (mine()) this.set({ status: 'paused' }) },
    }
    return { id, controller, mine, finish, events }
  }

  /**
   * Reads the message part by part. Each part is fetched once the one before has all its clips, so
   * it is ready while that one still plays, and its clips queue behind it in order. At most one part
   * waits ahead of the one playing: while paused or slow to play, nothing more is fetched.
   */
  private start(read: PendingRead): void {
    const { id, controller, mine, finish, events } = this.begin(read.key, read.text)
    const player = new ClipPlayer(events)
    this.session = { id, controller, player }
    const { signal } = controller
    const parts = splitSpeakParts(read.text)
    void (async () => {
      let queued = 0
      // Clips queued by the end of each part.
      const queuedBy: number[] = []
      for (const [index, part] of parts.entries()) {
        // The part two back has finished playing: the one before this is next, so fetch this one now.
        if (index >= 2) {
          await player.whenStarted(queuedBy[index - 2]! + 1, signal)
          if (!mine() || signal.aborted) return
        }
        // Clips this part already gave: a new try skips that many, so none plays twice.
        let received = 0
        for (let attempt = 0; ; attempt++) {
          let clips = 0
          try {
            await read.speech.speak(part, {
              signal,
              speed: voiceValues().speed,
              onClip: (clip) => {
                if (!mine() || ++clips <= received) return
                received = clips
                queued++
                player.push(clip)
              },
            })
            break
          } catch (error) {
            if (!mine() || signal.aborted) return
            if (error instanceof SpeechError && error.code === 'no_model') {
              player.stop()
              finish()
              this.set({ chooser: read })
              return
            }
            const final = error instanceof SpeechError && FINAL_CODES.has(error.code)
            if (final || attempt >= SPEAK_RETRY_DELAYS_MS.length) {
              warn(`part ${index + 1} of ${parts.length} failed${final ? '' : ` after ${attempt + 1} tries`}:`, error)
              if (queued === 0 && index === 0) {
                player.stop()
                finish()
                this.showHint(read.key, "Couldn't read this aloud. Try again.")
                return
              }
              break
            }
            await wait(SPEAK_RETRY_DELAYS_MS[attempt]!, signal)
            if (!mine() || signal.aborted) return
          }
        }
        queuedBy.push(queued)
      }
      if (mine()) player.end()
    })()
  }
}

export const readAloud = new ReadAloudStore()

const READ_ALOUD_LABEL: Record<Exclude<ReadAloudStatus, 'idle'>, string> = { loading: 'Loading voice', playing: 'Playing', paused: 'Paused' }

/** Read aloud for the notification and the lock screen (backgroundVoice.ts). */
const READ_ALOUD_SOURCE: SpeechSource = {
  subscribe: readAloud.subscribe,
  get: (): BackgroundSpeech | null => {
    const { status } = readAloud.get()
    return status === 'idle' ? null : { kind: 'readAloud', status, label: READ_ALOUD_LABEL[status] }
  },
  act: (action) => {
    if (action === 'pause') readAloud.pause()
    else if (action === 'resume') readAloud.resume()
    else if (action === 'stop') readAloud.stop()
  },
  leave: readAloud.pause,
}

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
 * or changing the thread stops reading; leaving the app pauses it where it cannot go on in the
 * background (backgroundVoice.ts).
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
  useEffect(() => offerSpeech(READ_ALOUD_SOURCE), [])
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
 * paused. Uses the computer's voice; with none, a tap says so. `toolbar` styles it as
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
  if (state.blocked || !text.trim()) return null
  const status = state.activeKey === speechKey ? state.status : 'idle'
  const hint = state.hint?.key === speechKey ? state.hint.message : null
  const active = status !== 'idle'
  const label = active ? 'Stop reading' : 'Read aloud'
  const size = iconSize ?? (toolbar ? 14 : 15)
  const icon = status === 'loading' ? <Loader2 size={size} className="m-speech-spin" /> : active ? <Stop size={size} /> : <VolumeHigh size={size} />
  const button = (
    <button
      type="button"
      className={className ?? (toolbar ? 'm-tl-action' : 'm-read-aloud__button')}
      aria-label={label}
      title={status === 'loading' ? 'Loading voice, tap to stop' : (!active && hint) || label}
      aria-busy={status === 'loading' || undefined}
      data-read-aloud={status}
      {...(toolbar ? { 'data-pinned': active || undefined } : { 'data-active': active ? '' : undefined })}
      onClick={(event) => {
        // Not the row's own tap, which would select the message.
        event.stopPropagation()
        readAloud.toggle(speech, speechKey, text)
        onToggle?.()
      }}
    >
      {icon}
      {hint && !active && <span className="m-sr-only" role="status">{hint}</span>}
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
