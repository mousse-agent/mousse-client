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
