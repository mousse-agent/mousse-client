// Voice chat for the demo build (`VITE_FAKE_CONNECTION=1`) without a voice in the room, behind `?voiceDemo`: a made-up
// microphone, and buttons to speak into it, to take it away for 2 s, and to make the sound or a part of a reply fail.
//   ?signedIn&speechSet&speakMsPerChar=60&longReply=1&voiceDemo&screen=thread:node-studio:t-redesign
import speechUrl from '../../../tests/fixtures/speech/can-you-hear-me.s16le?url&inline'
import { demoReads } from './fakeSpeech'

const RATE = 16_000
const AWAY_MS = 2_000

export async function startVoiceDemo(): Promise<void> {
  const room = new AudioContext({ sampleRate: RATE })
  const samples = new Int16Array(await (await fetch(speechUrl)).arrayBuffer())
  const words = room.createBuffer(1, samples.length, RATE)
  words.copyToChannel(Float32Array.from(samples, (sample) => sample / 0x8000), 0)
  const voice = room.createGain()
  let track: MediaStreamTrack | undefined
  let away = false
  navigator.mediaDevices.getUserMedia = async () => {
    if (away) throw new DOMException('The demo’s microphone is away', 'NotFoundError')
    await room.resume()
    const into = room.createMediaStreamDestination()
    voice.connect(into)
    track = into.stream.getAudioTracks()[0]
    return into.stream
  }

  /** The sound output that voice chat opened last, told apart from its microphone's by the rate. */
  let output: AudioContext | undefined
  const Real = window.AudioContext
  window.AudioContext = class extends Real {
    constructor(options?: AudioContextOptions) {
      super(options)
      if (options?.sampleRate !== RATE) output = this
    }
  }

  const row = document.createElement('div')
  row.style.cssText = 'position:fixed;z-index:9999;top:64px;left:8px;right:8px;display:flex;flex-wrap:wrap;gap:6px;pointer-events:none'
  const button = (label: string, act: () => void) => {
    const key = document.createElement('button')
    key.textContent = label
    key.style.cssText = 'pointer-events:auto;padding:8px 10px;border:1px solid #8886;border-radius:10px;background:#222e;color:#fff;font:500 13px system-ui'
    key.onclick = act
    row.append(key)
  }
  button('Say something', () => {
    const source = room.createBufferSource()
    source.buffer = words
    source.connect(voice)
    source.start()
  })
  button('Microphone away', () => {
    away = true
    track?.stop()
    track?.dispatchEvent(new Event('ended'))
    setTimeout(() => { away = false }, AWAY_MS)
  })
  // As the browser does it: the context stops, and only an `error` event says so.
  button('Sound fails', () => void output?.suspend().then(() => output?.dispatchEvent(new Event('error'))))
  button('Next part fails twice', () => { demoReads.fail = 2 })
  document.body.append(row)
}
