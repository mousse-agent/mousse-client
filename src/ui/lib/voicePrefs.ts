import { resetSpeechRouting } from '../../connection/routedSpeech'
// Voice choices kept on this phone, set in Settings › Voice. What uses them follows a change at once.
//
// Interrupt by voice is always on now (speaking over a reply pauses it until the words decide). An
// older app kept that choice under `mousse.voice.interruptByVoice`; a value still saved there is left
// alone and never read.

const listeners = new Set<() => void>()

export function subscribeVoicePrefs(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const SPEECH_COMPUTER_KEY = 'mousse.voice.speechComputer'
let speechCached: string | null | undefined

/** The computer picked for dictation, read aloud and voice chat, or null for the thread's computer. */
export function speechComputer(): string | null {
  if (speechCached === undefined) {
    try {
      speechCached = globalThis.localStorage?.getItem(SPEECH_COMPUTER_KEY) || null
    } catch {
      speechCached = null
    }
  }
  return speechCached
}

export function setSpeechComputer(nodeId: string | null): void {
  speechCached = nodeId
  // A new choice tries every computer again, also one skipped a moment ago.
  resetSpeechRouting()
  try {
    if (nodeId) globalThis.localStorage?.setItem(SPEECH_COMPUTER_KEY, nodeId)
    else globalThis.localStorage?.removeItem(SPEECH_COMPUTER_KEY)
  } catch {
    // Storage can be unavailable (private mode, tests); the choice still holds until the app closes.
  }
  for (const listener of listeners) listener()
}
