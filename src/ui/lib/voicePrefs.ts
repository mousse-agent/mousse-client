import { resetSpeechRouting } from '../../connection/routedSpeech'
import { voiceValuesOf, type VoiceValues } from '../../connection/voiceAsk'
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

const PILL_KEY = 'mousse.voice.pill'
let pillCached: boolean | undefined
/** Chosen since the app opened, also where the choice could not be stored. */
let pillChosen = false

/** Whether voice chat shows its floating pill over other apps (Android); on until turned off. */
export function voicePill(): boolean {
  if (pillCached === undefined) {
    try {
      pillCached = globalThis.localStorage?.getItem(PILL_KEY) !== 'off'
    } catch {
      pillCached = true
    }
  }
  return pillCached
}

export function setVoicePill(on: boolean): void {
  pillCached = on
  pillChosen = true
  try {
    globalThis.localStorage?.setItem(PILL_KEY, on ? 'on' : 'off')
  } catch {
    // As above: the choice holds until the app closes.
  }
  for (const listener of listeners) listener()
}

/** The person has chosen about the pill: in Settings, or in the question before the first voice chat. */
export function voicePillChosen(): boolean {
  if (pillChosen) return true
  try {
    return globalThis.localStorage?.getItem(PILL_KEY) != null
  } catch {
    // Never ask again and again where the answer cannot be kept.
    return true
  }
}

const VALUES_KEY = 'mousse.voice.values'
let valuesCached: Partial<VoiceValues> | undefined

/** How the person asked voice chat to speak and listen, by voice: only what they changed. Read aloud speaks at that speed too. */
export function voiceValues(): Partial<VoiceValues> {
  if (!valuesCached) {
    try {
      valuesCached = voiceValuesOf(JSON.parse(globalThis.localStorage?.getItem(VALUES_KEY) ?? '{}')) ?? {}
    } catch {
      valuesCached = {}
    }
  }
  return valuesCached
}

/** Keeps a change to them. Throws when it cannot be kept, and then nothing changes. */
export function setVoiceValues(change: Partial<VoiceValues>): void {
  const next = { ...voiceValues(), ...change }
  globalThis.localStorage.setItem(VALUES_KEY, JSON.stringify(next))
  valuesCached = next
}

/** Reads the choices from storage again; tests start clean. */
export function resetVoicePrefs(): void {
  valuesCached = undefined
  speechCached = undefined
  pillCached = undefined
  pillChosen = false
}
