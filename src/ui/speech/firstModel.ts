// The dictation model a first recording uses when the computer has none chosen yet, by the
// desktop's first-use rule (mousse/src/renderer/dictation/firstModel.ts): the computer never asks
// on first use when it has something it can use.
import { SpeechError, type ComputerSpeech, type LocalModelState, type SpeechLocalModel, type SpeechOptions, type SpeechSelection } from '../../connection/speech'

/**
 * The computer answered that it cannot dictate at all (an older Mousse, no speech host, speech
 * unavailable there), as opposed to having no model chosen yet.
 */
export function computerCannotDictate(cause: unknown): boolean {
  return cause instanceof SpeechError && (cause.code === 'unsupported' || cause.code === 'no_host' || cause.code === 'unavailable')
}

export interface FirstModelOptions {
  /** The model is being downloaded on the computer first; `state` follows it. */
  onDownloading?(label: string, state: LocalModelState): void
  /**
   * Stops waiting. A download this call started is cancelled on the computer; one that was already
   * running there (started in its Settings, say) is left to finish.
   */
  signal?: AbortSignal
}

/**
 * The desktop's recommended local dictation model (`RECOMMENDED_STT_MODEL_ID` in
 * mousse/src/shared/dictation.ts), for computers from before `speech.options` named it.
 */
export const DESKTOP_RECOMMENDED_DICTATION_MODEL = 'parakeet-unified-en-0.6b'

/**
 * The local model a first recording uses: the one the computer recommends; on a computer that
 * names none, the desktop's recommended model when it is listed, else one already downloaded there.
 */
export function firstLocalModel(local: readonly SpeechLocalModel[]): SpeechLocalModel | undefined {
  return local.find((model) => model.recommended)
    ?? local.find((model) => model.id === DESKTOP_RECOMMENDED_DICTATION_MODEL)
    ?? local.find((model) => model.state.status === 'downloaded')
}

/** Resolves with `work`, or with null once `signal` aborts, whichever comes first. */
function untilAborted<T>(work: Promise<T>, signal?: AbortSignal): Promise<T | null> {
  if (!signal) return work
  if (signal.aborted) return Promise.resolve(null)
  return new Promise((resolve, reject) => {
    const onAbort = () => resolve(null)
    signal.addEventListener('abort', onAbort, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort))
  })
}

/**
 * Picks and saves the computer's dictation model when none is chosen there yet: the first
 * speech-to-text model a provider set up there lists, else the local model it recommends
 * (firstLocalModel), downloaded first when it is not there. A model chosen on the computer while
 * the download ran stays chosen and is the one returned. Null when nothing can be had (no provider
 * model, no local model to pick, a download that failed or was cancelled): the chooser opens then.
 * Throws when the computer answers that it cannot dictate (computerCannotDictate): no chooser would help.
 */
export async function firstDictationModel(
  speech: ComputerSpeech,
  options: Pick<SpeechOptions, 'providers' | 'local'>,
  { onDownloading, signal }: FirstModelOptions = {},
): Promise<SpeechSelection | null> {
  try {
    const provider = options.providers[0]
    if (provider) return await speech.choose('dictation', { source: 'provider', providerId: provider.providerId, modelId: provider.modelId })
    const local = firstLocalModel(options.local)
    if (!local) return null
    if (local.state.status !== 'downloaded') {
      const show = (state: LocalModelState) => { if (!signal?.aborted) onDownloading?.(local.label, state) }
      show(local.state.status === 'downloading' ? local.state : { status: 'downloading', receivedBytes: 0, totalBytes: local.bytes })
      if (signal?.aborted) return null
      // A download already running on the computer is someone else's: the phone follows it but never cancels it.
      const ours = local.state.status !== 'downloading'
      const download = speech.download('dictation', local.id, { onState: show, ...(ours && signal ? { signal } : {}) })
      download.catch(() => undefined)
      const done = await untilAborted(download, signal)
      if (!done || done.status !== 'downloaded' || signal?.aborted) return null
      // The download took a while: a model chosen on the computer meanwhile wins over this one.
      const now = await speech.options('dictation')
      if (signal?.aborted) return null
      if (now.selection) return now.selection
      // The list may now come from another computer (the picked one dropped): its model ids only go where they were listed.
      if (!now.local.some((model) => model.id === local.id)) return null
    }
    return await speech.choose('dictation', { source: 'local', modelId: local.id })
  } catch (cause) {
    if (computerCannotDictate(cause)) throw cause
    return null
  }
}

/**
 * "42% · Downloading Parakeet on the computer", for the line shown while it downloads. The share
 * comes first, so a line cut short on a narrow screen still shows how far it is.
 */
export function downloadingText(label: string, state: LocalModelState): string {
  const percent = state.status === 'downloading' && state.totalBytes > 0 ? Math.min(99, Math.floor((state.receivedBytes / state.totalBytes) * 100)) : null
  return `${percent === null ? '' : `${percent}% · `}Downloading ${label} on the computer`
}
