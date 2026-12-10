import { resetSpeechRouting } from '../../connection/routedSpeech'
// Voice chat choices kept on this phone, set in Settings › Voice. Voice chats running now follow a
// change at once.

const INTERRUPT_KEY = 'mousse.voice.interruptByVoice'

const listeners = new Set<() => void>()
let cached: boolean | undefined

function read(): boolean {
  try {
    return globalThis.localStorage?.getItem(INTERRUPT_KEY) === '1'
  } catch {
    return false
  }
}

/** Speaking over a spoken reply cuts it short. Off by default, as on the desktop. */
export function interruptByVoice(): boolean {
  cached ??= read()
  return cached
}

export function setInterruptByVoice(on: boolean): void {
  cached = on
  try {
    if (on) globalThis.localStorage?.setItem(INTERRUPT_KEY, '1')
    else globalThis.localStorage?.removeItem(INTERRUPT_KEY)
  } catch {
    // Storage can be unavailable (private mode, tests); the choice still holds until the app closes.
  }
  for (const listener of listeners) listener()
}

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
    // As above: the choice holds until the app closes.
  }
  for (const listener of listeners) listener()
}
