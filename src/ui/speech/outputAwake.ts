// Keeps the phone's sound output awake while voice chat awaits or reads a reply. An output left idle falls asleep
// (Bluetooth headphones, and some phones' own speaker), and waking it loses the first moments of the sound that wakes
// it: with a reply's opening read on its own, that is all of its first words. Voice chat's microphone already runs an
// audio context whose output stays open, silent, the whole time; a sound too quiet to hear, looped through it, keeps that
// output from being let sleep, without a second player beside the reply's clips.

/** One step of the 16-bit scale (−90 dB): no one hears it, but it is not the silence an output is let sleep in. */
export const QUIET_LEVEL = 1 / 32768
const SECONDS = 0.5

/**
 * Plays the quiet sound through `context` until the returned stop is called. Best effort: a context that will not play it
 * (closed, say) keeps its output as it was. Stopping twice, or after the context has closed, does nothing more.
 */
export function keepContextAwake(context: BaseAudioContext): () => void {
  let source: AudioBufferSourceNode
  try {
    const length = Math.max(4, Math.round(context.sampleRate * SECONDS / 4) * 4)
    const samples = new Float32Array(length)
    // Two steps up, two down: well below the highest pitch the context carries, so resampling keeps it.
    for (let index = 0; index < length; index++) samples[index] = index % 4 < 2 ? QUIET_LEVEL : -QUIET_LEVEL
    const buffer = context.createBuffer(1, length, context.sampleRate)
    buffer.copyToChannel(samples, 0)
    source = context.createBufferSource()
    source.buffer = buffer
    source.loop = true
    source.connect(context.destination)
    source.start()
  } catch {
    return () => undefined
  }
  let stopped = false
  return () => {
    if (stopped) return
    stopped = true
    try {
      source.stop()
      source.disconnect()
    } catch {
      // The context closed first: the sound ended with it.
    }
  }
}
