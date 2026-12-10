// Speech on a computer the user picked in Settings › Voice, whichever computer the open thread is on.
// Each request goes to the picked computer first; when it cannot be reached, does not answer in time,
// or has no speech to offer, the request goes to the thread's computer instead. After such a failure
// the picked computer is skipped for a while, so an offline one does not slow every request down.
import { NetError } from '../net/errors'
import {
  SpeechError,
  type ComputerSpeech,
  type LocalModelState,
  type SpeechChoice,
  type SpeechClip,
  type SpeechKind,
  type SpeechOptions,
  type SpeechRecordingUpload,
  type SpeechSelection,
} from './speech'

/** How long to wait for the picked computer's session before using the thread's computer. */
export const PREFERRED_CONNECT_MS = 8_000
/** How long the picked computer is skipped after it failed. */
export const PREFERRED_SKIP_MS = 30_000

export interface RoutedSpeechOptions {
  /** The picked computer's speech: opens or reuses its session. Rejects or resolves undefined when it has none. */
  preferred(): Promise<ComputerSpeech | undefined>
  /** The thread's computer's speech, used when the picked computer fails. */
  fallback?: ComputerSpeech
  connectMs?: number
  skipMs?: number
  now?(): number
}

class Unreachable extends Error {
  constructor(message = 'The computer chosen for speech could not be reached.') {
    super(message)
    this.name = 'Unreachable'
  }
}

/** Whether `error` means the picked computer cannot do speech now, so the thread's computer should try. */
export function shouldFallBack(error: unknown): boolean {
  if (error instanceof Unreachable) return true
  if (error instanceof SpeechError) return error.code === 'unavailable' || error.code === 'unsupported' || error.code === 'no_host'
  if (error instanceof NetError) return error.code !== 'cancelled'
  return false
}

function aborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true
}

export class RoutedSpeech implements ComputerSpeech {
  private skipUntil = 0

  constructor(private readonly opts: RoutedSpeechOptions) {}

  private now(): number {
    return this.opts.now?.() ?? Date.now()
  }

  /** The picked computer's speech, or an Unreachable error; never waits longer than `connectMs`. */
  private async target(): Promise<ComputerSpeech> {
    if (this.opts.fallback && this.now() < this.skipUntil) throw new Unreachable()
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Unreachable()), this.opts.connectMs ?? PREFERRED_CONNECT_MS)
    })
    try {
      const speech = await Promise.race([this.opts.preferred(), timeout])
      if (!speech) throw new Unreachable('The computer chosen for speech does not offer it.')
      return speech
    } catch (error) {
      // Any failure to open its session means it cannot be reached now.
      throw error instanceof Unreachable ? error : new Unreachable()
    } finally {
      clearTimeout(timer)
    }
  }

  /** Whether to try the thread's computer after `error` from `used`. */
  private fallsBack(error: unknown, used: ComputerSpeech | undefined): boolean {
    const fallback = this.opts.fallback
    // The picked computer is the thread's computer: its error stands, without a second try.
    if (!fallback || used === fallback || !shouldFallBack(error)) return false
    this.skipUntil = this.now() + (this.opts.skipMs ?? PREFERRED_SKIP_MS)
    return true
  }

  private async run<T>(call: (speech: ComputerSpeech) => Promise<T>, signal?: AbortSignal): Promise<T> {
    let used: ComputerSpeech | undefined
    try {
      used = await this.target()
      return await call(used)
    } catch (error) {
      if (aborted(signal) || !this.fallsBack(error, used)) {
        if (error instanceof Unreachable && !this.opts.fallback) throw new SpeechError('unavailable', error.message)
        throw error
      }
      return call(this.opts.fallback!)
    }
  }

  options(kind: SpeechKind): Promise<SpeechOptions> {
    return this.run((speech) => speech.options(kind))
  }

  choose(kind: SpeechKind, choice: SpeechChoice): Promise<SpeechSelection> {
    return this.run((speech) => speech.choose(kind, choice))
  }

  download(kind: SpeechKind, modelId: string, options?: { onState?: (state: LocalModelState) => void; signal?: AbortSignal }): Promise<LocalModelState> {
    return this.run((speech) => speech.download(kind, modelId, options), options?.signal)
  }

  speak(markdown: string, options: { onClip: (clip: SpeechClip) => void; signal?: AbortSignal }): Promise<void> {
    let played = false
    const onClip = (clip: SpeechClip) => {
      played = true
      options.onClip(clip)
    }
    let used: ComputerSpeech | undefined
    return (async () => {
      try {
        used = await this.target()
        return await used.speak(markdown, { ...options, onClip })
      } catch (error) {
        // Clips already played: starting over elsewhere would repeat them.
        if (played || aborted(options.signal) || !this.fallsBack(error, used)) {
          if (error instanceof Unreachable && !this.opts.fallback) throw new SpeechError('unavailable', error.message)
          throw error
        }
        return this.opts.fallback!.speak(markdown, options)
      }
    })()
  }

  startRecording(): SpeechRecordingUpload {
    return new RoutedRecording(this)
  }

  /** @internal for RoutedRecording */
  pick(): Promise<ComputerSpeech> {
    return this.target()
  }

  /** @internal for RoutedRecording */
  switchAfter(error: unknown, used: ComputerSpeech | undefined): ComputerSpeech | undefined {
    return this.fallsBack(error, used) ? this.opts.fallback : undefined
  }

  /** @internal for RoutedRecording */
  get hasFallback(): boolean {
    return !!this.opts.fallback
  }
}

/**
 * A recording sent to the picked computer while it is made. The phone keeps the bytes too, so a
 * failed transcription can be sent again to the thread's computer.
 */
class RoutedRecording implements SpeechRecordingUpload {
  private readonly parts: Uint8Array[] = []
  private total = 0
  private upload?: { speech: ComputerSpeech | undefined; upload?: SpeechRecordingUpload; error?: unknown }
  private readonly ready: Promise<void>

  constructor(private readonly routed: RoutedSpeech) {
    this.ready = routed.pick().then(
      (speech) => {
        const upload = speech.startRecording()
        for (const part of this.parts) upload.add(part)
        this.upload = { speech, upload }
      },
      (error: unknown) => { this.upload = { speech: undefined, error } },
    )
  }

  get bytes(): number {
    return this.total
  }

  add(bytes: Uint8Array): void {
    if (!bytes.length) return
    this.parts.push(bytes)
    this.total += bytes.length
    this.upload?.upload?.add(bytes)
  }

  async transcribe(mimeType: string, options?: { onPartial?: (text: string) => void; signal?: AbortSignal }): Promise<string> {
    await this.ready
    const current = this.upload!
    try {
      if (current.error !== undefined) throw current.error
      return await current.upload!.transcribe(mimeType, options)
    } catch (error) {
      const next = aborted(options?.signal) ? undefined : this.routed.switchAfter(error, current.speech)
      if (!next) {
        if (error instanceof Unreachable && !this.routed.hasFallback) throw new SpeechError('unavailable', error.message)
        throw error
      }
      const upload = next.startRecording()
      for (const part of this.parts) upload.add(part)
      // Later tries (after a `no_model` refusal) go to the thread's computer too.
      this.upload = { speech: next, upload }
      return upload.transcribe(mimeType, options)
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
): ComputerSpeech | undefined {
  if (!preferredNodeId || preferredNodeId === threadNodeId) return threadSpeech
  const key = threadSpeech ?? NO_FALLBACK
  let byNode = cache.get(key)
  if (!byNode) cache.set(key, (byNode = new Map()))
  let routed = byNode.get(preferredNodeId)
  if (!routed) {
    routed = new RoutedSpeech({ preferred: () => open(preferredNodeId), ...(threadSpeech ? { fallback: threadSpeech } : {}) })
    byNode.set(preferredNodeId, routed)
  }
  return routed
}
