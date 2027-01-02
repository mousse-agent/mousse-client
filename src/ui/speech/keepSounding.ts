// Keeps Web Audio going when the phone's sound fails (Bluetooth gone, the sound service restarted), as on the desktop
// (renderer/readAloud/playback.ts, keepSounding). The browser then stops the context and tells it only by an `error`
// event; an older web view tells nothing, and the context says that it runs while its clock stands still. What plays on
// it would be silent and never end.

/** Waits before each try to get the sound back. Sound that went on since the last failure starts them over. */
const BACK_MS = [0, 500, 2_000]
/** Sound that has to go on after a failure before the next one counts as a new one. */
const SOUNDED_AGAIN_S = 1
/** How often it is looked at whether the sound goes on, and so the time a try has to bring it back. */
const LOOK_MS = 2_000
/** An audio element that plays, and stood still for this many looks in a row, will not go on. */
const STUCK_LOOKS = 4

const notPlayed = () => new Error('The sound could not be played on this phone.')

/**
 * Brings `context` back when its sound fails; it then goes on where it stopped. `onLost` is told once when that keeps
 * failing. While `idle` a silent context is let be: nothing waits for it. The returned stop ends it.
 */
export function keepSounding(context: AudioContext, { idle = () => false, onLost }: { idle?: () => boolean; onLost: (error: Error) => void }): () => void {
  const target = context as AudioContext & { onerror?: (() => void) | null }
  let failures = 0
  let failedAt = -Infinity
  /** What the last look saw. */
  let seen = { at: context.currentTime, idle: idle() }
  /** A try is on its way: one failure can come as more than one error. */
  let trying = false
  let timer: ReturnType<typeof setTimeout> | undefined

  const stop = () => {
    clearTimeout(timer)
    target.onerror = null
  }
  const look = () => {
    seen = { at: context.currentTime, idle: idle() }
    timer = setTimeout(() => {
      const silent = context.state !== 'running' || context.currentTime === seen.at
      // iOS takes the sound away for a call, and gives it back after: no failure, however long it lasts.
      if (silent && !seen.idle && !idle() && context.state !== 'interrupted') failed()
      else look()
    }, LOOK_MS)
  }
  const failed = () => {
    if (trying || context.state === 'closed') return
    clearTimeout(timer)
    if (context.currentTime - failedAt >= SOUNDED_AGAIN_S) failures = 0
    failedAt = context.currentTime
    const wait = BACK_MS[failures++]
    if (wait === undefined) {
      stop()
      onLost(notPlayed())
      return
    }
    console.warn(`[voice] the sound output failed; trying again (${failures}/${BACK_MS.length})`)
    trying = true
    timer = setTimeout(() => {
      trying = false
      // One that says it runs while it stands still opens the output again only after a stop.
      if (context.state === 'running' && context.currentTime === failedAt) void context.suspend().catch(() => undefined)
      void context.resume().catch(() => undefined)
      look()
    }, wait)
  }
  target.onerror = failed
  look()
  return stop
}

/**
 * Tells once when `audio` plays but stands still: it has no way to say that the phone's sound failed, and would never
 * end. Nothing is looked at while it is paused, by the person or by the phone. The returned stop ends it.
 */
export function watchElement(audio: HTMLAudioElement, stuck: (error: Error) => void): () => void {
  let timer: ReturnType<typeof setInterval> | undefined
  const stop = () => clearInterval(timer)
  const start = () => {
    stop()
    let at = audio.currentTime
    let looks = 0
    timer = setInterval(() => {
      looks = audio.currentTime === at ? looks + 1 : 0
      at = audio.currentTime
      if (looks < STUCK_LOOKS) return
      stop()
      stuck(notPlayed())
    }, LOOK_MS)
  }
  audio.addEventListener('play', start)
  audio.addEventListener('pause', stop)
  return () => {
    stop()
    audio.removeEventListener('play', start)
    audio.removeEventListener('pause', stop)
  }
}
