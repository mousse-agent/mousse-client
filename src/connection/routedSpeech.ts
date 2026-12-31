// Speech on a computer the user picked in Settings › Voice, whichever computer the open thread is on.
// Each request goes to the picked computer first; when it cannot be reached, does not answer in time,
// or has no speech to offer, the request goes to the thread's computer instead. After such a failure
// the picked computer is skipped for a while, so an offline one does not slow every request down.
import { NetError } from '../net/errors'
import type { Access } from '../net/accessByPerson'
import {
  CHANGED_HANDS,
  SpeechError,
  finalRecordingError,
  handedOver,
  holderKey,
  type ComputerSpeech,
  type LocalModelState,
  type SpeakOptions,
  type SpeechChoice,
  type SpeechClip,
  type SpeechKind,
  type SpeechOptions,
  type SentWords,
  type SpeechRecording,
  type RecordingOptions,
  type SpeechSelection,
  type WarmOptions,
} from './speech'
import { isLinkDown } from './types'

/** How long to wait for the picked computer's session before using the thread's computer. */
export const PREFERRED_CONNECT_MS = 8_000
/** How long after the picked computer stops being waited for read aloud options may still share voice chat's answer. */
const SHARED_ANSWER_SLACK_MS = 2_000
/** How long the picked computer is skipped after it failed. */
export const PREFERRED_SKIP_MS = 30_000

export interface RoutedSpeechOptions {
  /** Whose the phone is on the picked computer now (the last known while offline), read as a recording begins. */
  preferredHolder?(): Access | undefined
  /** The picked computer's speech: opens or reuses its session. Rejects or resolves undefined when it has none. */
  preferred(): Promise<ComputerSpeech | undefined>
  /** The thread's computer's speech, used when the picked computer fails. */
  fallback?: ComputerSpeech
  connectMs?: number
  skipMs?: number
  now?(): number
}

class Unreachable extends Error {
  constructor(message = 'The computer chosen for speech could not be reached.', readonly skipped = false) {
    super(message)
    this.name = 'Unreachable'
  }
}

/** Whether `error` means the picked computer cannot do speech now, so the thread's computer should try. */
export function shouldFallBack(error: unknown): boolean {
  if (error instanceof Unreachable) return true
  if (error instanceof SpeechError) return error.code === 'unavailable' || error.code === 'unsupported' || error.code === 'no_host'
  if (error instanceof NetError) return error.code !== 'cancelled'
  if (isLinkDown(error)) return true
  return false
}

function abortError(): Error {
  return new DOMException('The request was cancelled.', 'AbortError')
}

/** Throws when `signal` is aborted, so nothing is sent for a cancelled request. */
function checkAbort(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw abortError()
}

/** Every router started before the last change in Settings › Voice forgets its skip window. */
let generation = 0
export function resetSpeechRouting(): void {
  generation++
}

export class RoutedSpeech implements ComputerSpeech {
  private skipUntil = 0
  private skipGeneration = generation
  /** The computer whose models the chooser shows: choosing or downloading goes to it. */
  private chooser: Partial<Record<SpeechKind, ComputerSpeech>> = {}
  /** The thread's computer's read aloud options `threadProcessingCues` asked for, for the next such ask until `until`. */
  private threadReadAloud: { asked: Promise<SpeechOptions>; until: number } | undefined
  /** A recording refused for having no model waits on this computer: the chooser uses it until it is done. */
  pinned?: ComputerSpeech

  constructor(private readonly opts: RoutedSpeechOptions) {}

  private now(): number {
    return this.opts.now?.() ?? Date.now()
  }

  private skipping(): boolean {
    if (this.skipGeneration !== generation) {
      this.skipGeneration = generation
      this.skipUntil = 0
    }
    return !!this.opts.fallback && this.now() < this.skipUntil
  }

  /**
   * The picked computer's speech, or an Unreachable error; never waits longer than `connectMs`.
   * Aborting `signal` ends the wait at once.
   */
  private async target(signal?: AbortSignal): Promise<ComputerSpeech> {
    checkAbort(signal)
    if (this.skipping()) throw new Unreachable(undefined, true)
    let timer: ReturnType<typeof setTimeout> | undefined
    let onAbort: (() => void) | undefined
    const stop = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Unreachable()), this.opts.connectMs ?? PREFERRED_CONNECT_MS)
      onAbort = () => reject(abortError())
      signal?.addEventListener('abort', onAbort, { once: true })
    })
    try {
      const speech = await Promise.race([this.opts.preferred(), stop])
      if (!speech) throw new Unreachable('The computer chosen for speech does not offer it.')
      return speech
    } catch (error) {
      if (signal?.aborted) throw abortError()
      // Any failure to open its session means it cannot be reached now.
      throw error instanceof Unreachable ? error : new Unreachable()
    } finally {
      clearTimeout(timer)
      if (onAbort) signal?.removeEventListener('abort', onAbort)
    }
  }

  /** Whether to try the thread's computer after `error` from `used`. */
  private fallsBack(error: unknown, used: ComputerSpeech | undefined, signal: AbortSignal | undefined, started: number): boolean {
    const fallback = this.opts.fallback
    // The picked computer is the thread's computer: its error stands, without a second try.
    if (signal?.aborted || !fallback || used === fallback || !shouldFallBack(error)) return false
    // Only a real failure starts the skip window; a request skipped during it does not make it longer.
    // A failure that started before the last change in Settings says nothing about the new choice.
    if (!(error instanceof Unreachable && error.skipped) && started === generation) {
      this.skipGeneration = generation
      this.skipUntil = this.now() + (this.opts.skipMs ?? PREFERRED_SKIP_MS)
    }
    return true
  }

  private stands(error: unknown): unknown {
    return error instanceof Unreachable && !this.opts.fallback ? new SpeechError('unavailable', error.message) : error
  }

  /** Runs `call` on the picked computer, else on the thread's; resolves with the computer that answered. */
  private async run<T>(call: (speech: ComputerSpeech) => Promise<T>, signal?: AbortSignal): Promise<{ value: T; speech: ComputerSpeech }> {
    let used: ComputerSpeech | undefined
    const started = generation
    try {
      used = await this.target(signal)
      checkAbort(signal)
      return { value: await call(used), speech: used }
    } catch (error) {
      if (!this.fallsBack(error, used, signal, started)) throw this.stands(error)
      checkAbort(signal)
      const fallback = this.opts.fallback!
      return { value: await call(fallback), speech: fallback }
    }
  }

  async options(kind: SpeechKind): Promise<SpeechOptions> {
    return (await this.optionsFrom(kind)).value
  }

  /** Voice chat's waiting sound is the thread's computer's, whichever computer speaks; unsaid when it does not say or cannot be asked. */
  threadProcessingCues(): Promise<boolean | undefined> | undefined {
    const thread = this.opts.fallback
    if (!thread) return undefined
    // Read aloud options the thread's computer is asked for next share this answer, so the two never disagree: while
    // it is on its way, or once within the time speech waits for the picked computer before it goes there.
    const asked = thread.options('readAloud')
    this.threadReadAloud = { asked, until: this.now() + (this.opts.connectMs ?? PREFERRED_CONNECT_MS) + SHARED_ANSWER_SLACK_MS }
    return asked.then(({ processingCues }) => processingCues, () => undefined)
  }

  /** `kind`'s options from `target`: the thread's computer's read aloud answer still on its way, when there is one. */
  private optionsOf(target: ComputerSpeech, kind: SpeechKind): Promise<SpeechOptions> {
    const shared = kind === 'readAloud' && target === this.opts.fallback ? this.threadReadAloud : undefined
    if (shared) this.threadReadAloud = undefined
    return shared && this.now() < shared.until ? shared.asked : target.options(kind)
  }

  private async optionsFrom(kind: SpeechKind): Promise<{ value: SpeechOptions; speech: ComputerSpeech }> {
    const pinned = this.pinned
    const started = generation
    if (pinned) {
      try {
        const value = await this.optionsOf(pinned, kind)
        this.chooser[kind] = pinned
        return { value, speech: pinned }
      } catch (error) {
        // The waiting recording's computer cannot list models now: let the chooser route as usual.
        if (!shouldFallBack(error)) throw error
        // Starts its skip window when it is the picked computer, so routing does not ask it again at once.
        this.fallsBack(error, pinned, undefined, started)
        if (this.pinned === pinned) this.pinned = undefined
      }
    }
    const { value, speech } = await this.run((target) => this.optionsOf(target, kind))
    this.chooser[kind] = speech
    return { value, speech }
  }

  /** Model ids belong to the computer that listed them: choosing goes there, with no other try. */
  private chosen(kind: SpeechKind): ComputerSpeech | undefined {
    return this.pinned ?? this.chooser[kind]
  }

  async choose(kind: SpeechKind, choice: SpeechChoice): Promise<SpeechSelection> {
    const bound = this.chosen(kind)
    if (bound) return bound.choose(kind, choice)
    return (await this.run((target) => target.choose(kind, choice))).value
  }

  async download(kind: SpeechKind, modelId: string, options?: { onState?: (state: LocalModelState) => void; signal?: AbortSignal }): Promise<LocalModelState> {
    const bound = this.chosen(kind)
    if (bound) {
      checkAbort(options?.signal)
      return bound.download(kind, modelId, options)
    }
    return (await this.run((target) => target.download(kind, modelId, options), options?.signal)).value
  }

  async speak(markdown: string, options: SpeakOptions): Promise<void> {
    let played = false
    const onClip = (clip: SpeechClip) => {
      played = true
      options.onClip(clip)
    }
    let used: ComputerSpeech | undefined
    const started = generation
    try {
      used = await this.target(options.signal)
      checkAbort(options.signal)
      return await used.speak(markdown, { ...options, onClip })
    } catch (error) {
      // Records the failure (and its skip window) first; clips already played are not read again elsewhere.
      if (!this.fallsBack(error, used, options.signal, started) || played) throw this.stands(error)
      checkAbort(options.signal)
      return this.opts.fallback!.speak(markdown, options)
    }
  }

  /**
   * Warms the computer that serves speech now: the picked one, or the thread's when the picked one cannot be reached.
   * Its dictation only when it is the computer whose dictation options were read last: what another one said about
   * warming safely says nothing of this one.
   */
  warm({ dictation = true, current }: WarmOptions = {}): void {
    // Finding the computer can take a while: the one who asked may be gone by then.
    void this.run(async (target) => {
      if (current && !current()) return
      target.warm?.({ dictation: dictation && target === this.chooser.dictation, ...(current ? { current } : {}) })
    }).catch(() => undefined)
  }

  /** On the computer that serves speech now, leaving the chooser's computer as it is. */
  async recheck(): Promise<void> {
    await this.run(async (target) => {
      if (target.recheck) await target.recheck()
    })
  }

  handoverKey(): string | undefined {
    const picked = holderKey(this.opts.preferredHolder?.())
    const thread = this.opts.fallback?.handoverKey?.()
    return picked === undefined && thread === undefined ? undefined : `${picked ?? ''}|${thread ?? ''}`
  }

  startRecording(mimeType: string, onWords: (words: SentWords) => void, options: RecordingOptions = {}): SpeechRecording {
    this.pinned = undefined
    // Whose the phone is on each computer as the person begins: wherever the recording goes later goes by that.
    return new RoutedRecording(this, mimeType, onWords, options, this.opts.preferredHolder?.(), this.opts.fallback?.whose?.())
  }

  /** @internal for RoutedRecording: whose the phone is on the picked computer now. */
  preferredHolderNow(): Access | undefined {
    return this.opts.preferredHolder?.()
  }

  /** @internal for RoutedRecording */
  get fallbackSpeech(): ComputerSpeech | undefined {
    return this.opts.fallback
  }

  /** @internal for RoutedRecording */
  pick(signal?: AbortSignal): Promise<ComputerSpeech> {
    return this.target(signal)
  }

  /** @internal for RoutedRecording */
  switchAfter(error: unknown, used: ComputerSpeech | undefined, signal: AbortSignal | undefined, started: number): ComputerSpeech | undefined {
    return this.fallsBack(error, used, signal, started) ? this.opts.fallback : undefined
  }

  /** @internal for RoutedRecording */
  standing(error: unknown): unknown {
    return this.stands(error)
  }
}

/**
 * A recording sent to the picked computer while it is made, or to the thread's computer when the picked one cannot be
 * reached. The phone keeps the bytes too, so one that fails later is sent again to the thread's computer. Nothing is
 * sent before the picked computer answers, and nothing at all once the recording is cancelled.
 */
class RoutedRecording implements SpeechRecording {
  private readonly parts: Uint8Array[] = []
  private total = 0
  private speech?: ComputerSpeech
  private recording?: SpeechRecording
  private error?: unknown
  /** The final no this recording got: it is given again, never sent again. */
  private ended?: unknown
  private controller = new AbortController()
  private ready: Promise<void>
  private readonly started = generation

  /** Each computer it goes to decides from its own dictation options whether `voice` reaches it. */
  constructor(private readonly routed: RoutedSpeech, private readonly mimeType: string, private readonly onWords: (words: SentWords) => void, private readonly options: RecordingOptions, private readonly preferredBegan?: Access, private readonly fallbackBegan?: Access) {
    this.ready = this.open()
  }

  private async open(): Promise<void> {
    const { signal } = this.controller
    try {
      this.use(await this.routed.pick(signal), signal)
    } catch (error) {
      // An attempt cancelled and replaced by a Retry leaves the new one alone.
      if (signal !== this.controller.signal) return
      if (this.changedHandsOnPicked()) {
        this.error = this.ended = new SpeechError('failed', CHANGED_HANDS, true)
        return
      }
      const next = this.routed.switchAfter(error, undefined, signal, this.started)
      if (next) this.use(next, signal)
      else this.error = error
    }
  }

  private use(speech: ComputerSpeech, signal: AbortSignal): void {
    checkAbort(signal)
    this.speech = speech
    const began = speech === this.routed.fallbackSpeech ? this.fallbackBegan : this.preferredBegan
    this.recording = speech.startRecording(this.mimeType, this.onWords, { ...this.options, ...(began ? { began } : {}) })
    for (const part of this.parts) this.recording.add(part)
  }

  get bytes(): number {
    return this.total
  }

  add(bytes: Uint8Array): void {
    if (!bytes.length) return
    this.parts.push(bytes)
    this.total += bytes.length
    this.recording?.add(bytes)
  }

  cancel(): void {
    this.controller.abort()
    this.recording?.cancel()
  }

  async finish(): Promise<string> {
    // A final no stands, also for Retry: nothing of this recording goes anywhere again.
    if (this.ended !== undefined) throw this.ended
    // Cancelled before: the same recording on the same computer tries again, under its name, so that computer can still
    // tell whose it is. The picked computer could not be reached and there was no other: starts over.
    if (this.controller.signal.aborted || this.error !== undefined) {
      this.controller = new AbortController()
      if (this.error !== undefined || !this.recording) {
        this.error = undefined
        this.recording = undefined
        this.ready = this.open()
      }
    }
    const { signal } = this.controller
    await this.ready
    checkAbort(signal)
    if (this.error !== undefined) throw this.routed.standing(this.error)
    try {
      return await this.settle()
    } catch (error) {
      // A recording that may not go to the picked computer any more goes nowhere else either.
      if (finalRecordingError(error)) {
        this.ended = error
        throw error
      }
      // The picked computer failed because it was given to somebody else (its new grant ended the old session): the
      // recording is the last person's, so it goes nowhere else either.
      if (this.speech !== this.routed.fallbackSpeech && this.changedHandsOnPicked()) {
        this.ended = new SpeechError('failed', CHANGED_HANDS, true)
        throw this.ended
      }
      const next = this.routed.switchAfter(error, this.speech, signal, this.started)
      if (!next) throw this.routed.standing(error)
      // Later tries (after a `no_model` refusal) go to the thread's computer too.
      this.use(next, signal)
      return await this.settle()
    }
  }

  /** Whether whose the phone is on the picked computer changed since this recording began (both known). */
  private changedHandsOnPicked(): boolean {
    return handedOver(holderKey(this.preferredBegan), holderKey(this.routed.preferredHolderNow()))
  }

  /** A `no_model` refusal keeps the model chooser on the computer this recording waits on. */
  private async settle(): Promise<string> {
    const { speech } = this
    try {
      const text = await this.recording!.finish()
      if (this.routed.pinned === speech) this.routed.pinned = undefined
      return text
    } catch (error) {
      if (error instanceof SpeechError && error.code === 'no_model' && speech) this.routed.pinned = speech
      throw error
    }
  }
}

const cache = new WeakMap<object, Map<string, RoutedSpeech>>()
const NO_FALLBACK = {}

/**
 * The speech to use in a thread on `threadNodeId`: the thread's own when no other computer is picked
 * (or the picked one is the thread's), else one RoutedSpeech per pair, kept so screens share it.
 */
export function routeSpeech(
  threadSpeech: ComputerSpeech | undefined,
  threadNodeId: string | undefined,
  preferredNodeId: string | null,
  open: (nodeId: string) => Promise<ComputerSpeech | undefined>,
  holderOf?: (nodeId: string) => Access | undefined,
): ComputerSpeech | undefined {
  if (!preferredNodeId || preferredNodeId === threadNodeId) return threadSpeech
  const key = threadSpeech ?? NO_FALLBACK
  let byNode = cache.get(key)
  if (!byNode) cache.set(key, (byNode = new Map()))
  let routed = byNode.get(preferredNodeId)
  if (!routed) {
    routed = new RoutedSpeech({ preferred: () => open(preferredNodeId), ...(holderOf ? { preferredHolder: () => holderOf(preferredNodeId) } : {}), ...(threadSpeech ? { fallback: threadSpeech } : {}) })
    byNode.set(preferredNodeId, routed)
  }
  return routed
}
