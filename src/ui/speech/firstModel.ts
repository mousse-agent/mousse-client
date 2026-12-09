// The dictation model a first recording uses when the computer has none chosen yet, by the
// desktop's first-use rule (mousse/src/renderer/dictation/firstModel.ts): the computer never asks
// on first use when it has something it can use.
import type { ComputerSpeech, LocalModelState, SpeechOptions, SpeechSelection } from '../../connection/speech'

export interface FirstModelOptions {
  /** The recommended model is being downloaded on the computer first; `state` follows it. */
  onDownloading?(label: string, state: LocalModelState): void
  /** Stops waiting and cancels the download on the computer. */
  signal?: AbortSignal
}

/**
 * Picks and saves the computer's dictation model when none is chosen there yet: the first
 * speech-to-text model a provider set up there lists, else the model the computer recommends,
 * downloaded first when it is not there. Null when neither can be had (no provider model, a
 * computer that names no recommended model, a download that failed or was cancelled): the
 * chooser opens then.
 */
export async function firstDictationModel(
  speech: ComputerSpeech,
  options: Pick<SpeechOptions, 'providers' | 'local'>,
  { onDownloading, signal }: FirstModelOptions = {},
): Promise<SpeechSelection | null> {
  try {
    const provider = options.providers[0]
    if (provider) return await speech.choose('dictation', { source: 'provider', providerId: provider.providerId, modelId: provider.modelId })
    const local = options.local.find((model) => model.recommended)
    if (!local) return null
    if (local.state.status !== 'downloaded') {
      onDownloading?.(local.label, local.state.status === 'downloading' ? local.state : { status: 'downloading', receivedBytes: 0, totalBytes: local.bytes })
      if (signal?.aborted) return null
      const done = await speech.download('dictation', local.id, {
        onState: (state) => onDownloading?.(local.label, state),
        ...(signal ? { signal } : {}),
      })
      if (done.status !== 'downloaded' || signal?.aborted) return null
    }
    return await speech.choose('dictation', { source: 'local', modelId: local.id })
  } catch {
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
