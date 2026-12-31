// Keeps the phone's sound output awake while voice chat awaits or reads a reply. An output left idle falls asleep
// (Bluetooth headphones, and some phones' own speaker), and waking it loses the first moments of the sound that wakes
// it: with a reply's opening read on its own, that is all of its first words. A sound too quiet to hear, looped in an
// audio element as the reply's clips are, keeps it awake from when the words are sent, so the reply's first clip
// starts on an output that is already on, with nothing added before it.

const RATE = 8000
/** One step of the 16-bit scale (−90 dB): no one hears it, but it is not the silence an output is let sleep in. */
const LEVEL = 1

/** Half a second of the quiet sound as a 16-bit mono WAV file. */
export function quietWav(): Uint8Array<ArrayBuffer> {
  const samples = RATE / 2
  const bytes = new Uint8Array(44 + samples * 2)
  const view = new DataView(bytes.buffer)
  const text = (at: number, value: string) => { for (let index = 0; index < value.length; index++) bytes[at + index] = value.charCodeAt(index) }
  text(0, 'RIFF')
  view.setUint32(4, 36 + samples * 2, true)
  text(8, 'WAVE')
  text(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, RATE, true)
  view.setUint32(28, RATE * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  text(36, 'data')
  view.setUint32(40, samples * 2, true)
  for (let index = 0; index < samples; index++) view.setInt16(44 + index * 2, index % 2 ? -LEVEL : LEVEL, true)
  return bytes
}

/** Plays the quiet sound until the returned stop is called; stopping twice does nothing more. */
export function keepOutputAwake(): () => void {
  const url = URL.createObjectURL(new Blob([quietWav()], { type: 'audio/wav' }))
  const audio = new Audio()
  audio.loop = true
  audio.src = url
  // Best effort: a phone that will not play it only keeps its output as it was.
  void audio.play()?.catch(() => undefined)
  let stopped = false
  return () => {
    if (stopped) return
    stopped = true
    audio.pause()
    audio.removeAttribute('src')
    URL.revokeObjectURL(url)
  }
}
