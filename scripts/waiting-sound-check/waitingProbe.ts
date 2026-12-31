// TEST ONLY (ci/waiting-sound-check, never merged): put into src/ui/dev of the DEMO build under test by probe.mjs.
// It makes the demo's computers answer read aloud's speech.options with the waiting sound switch the check asks for,
// gives voice chat a microphone that "hears" a made-up spoken sentence, and counts the waiting sounds voice chat
// really starts (playWaitingSound, with the loudness its notes reach in the audio graph). Configured from
// localStorage `wsProbe` before the page loads: { thread: true|false|null, other?: true|false|null }.
//   thread: the thread's computer's switch (null: an older computer that does not send the field)
//   other:  when present, another computer is picked to run speech (Settings › Voice), with this switch
import type { SpeechKind, SpeechOptions } from '../../connection/speech'
import type { VoiceAsk } from '../../connection/voiceAsk'
import { FakeComputerSpeech } from './fakeSpeech'

type Cue = boolean | null
interface Config { thread?: Cue; other?: Cue }
interface Sound { at: number; stoppedAt?: number; peak: number; state: string }

interface Host {
  speech: FakeComputerSpeech
  askVoice(threadId: string, ask: VoiceAsk): void
}

function config(): Config | null {
  try {
    return JSON.parse(globalThis.localStorage?.getItem('wsProbe') ?? 'null') as Config | null
  } catch {
    return null
  }
}

export function installWaitingProbe(host: Host): void {
  const wanted = config()
  if (!wanted) return
  const started = performance.now()
  const now = () => Math.round(performance.now() - started)
  const sounds: Sound[] = []
  const asked: Array<{ at: number; computer: string; kind: SpeechKind; processingCues: boolean | 'absent' }> = []
  let asks = 0

  const answer = (speech: FakeComputerSpeech, computer: string, cue: Cue | undefined) => {
    // Models chosen, so voice chat starts without the first-use chooser.
    const selections = speech.selections as Record<SpeechKind, unknown>
    selections.dictation = { source: 'local', modelId: 'moonshine-base', label: 'Moonshine Base' }
    selections.readAloud = { source: 'local', modelId: 'kokoro-82m', label: 'Kokoro 82M' }
    const options = speech.options.bind(speech)
    ;(speech as { options: (kind: SpeechKind) => Promise<SpeechOptions> }).options = async (kind) => {
      const value = (await options(kind)) as SpeechOptions & { processingCues?: boolean }
      const { processingCues: _own, ...rest } = value
      const out = kind === 'readAloud' && typeof cue === 'boolean' ? { ...rest, processingCues: cue } : rest
      asked.push({ at: now(), computer, kind, processingCues: 'processingCues' in out ? (out.processingCues as boolean) : 'absent' })
      return out as SpeechOptions
    }
  }
  answer(host.speech, 'thread computer (Studio Mac)', wanted.thread)
  let other: FakeComputerSpeech | undefined
  if ('other' in wanted) {
    other = new FakeComputerSpeech(5, 0)
    answer(other, 'speech computer (Travel laptop)', wanted.other)
    globalThis.localStorage?.setItem('mousse.voice.speechComputer', 'node-laptop')
  }

  // The microphone: a made-up sentence (probe-speech.wav, synthesized on the runner) played into it on `say()`.
  const ears = new AudioContext({ sampleRate: 16_000 })
  const into = ears.createMediaStreamDestination()
  let mics = 0
  const devices = navigator.mediaDevices as MediaDevices & { getUserMedia: MediaDevices['getUserMedia'] }
  devices.getUserMedia = async () => {
    mics++
    await ears.resume()
    return new MediaStream(into.stream.getAudioTracks().map((track) => track.clone()))
  }
  let speech: AudioBuffer | undefined
  const say = async () => {
    await ears.resume()
    speech ??= await ears.decodeAudioData(await (await fetch('/probe-speech.wav')).arrayBuffer())
    const source = ears.createBufferSource()
    source.buffer = speech
    source.connect(into)
    const ended = new Promise((resolve) => { source.onended = resolve })
    source.start()
    await ended
    return Math.round(speech.duration * 1000)
  }

  ;(globalThis as Record<string, unknown>).__wsProbe = {
    config: wanted,
    sounds,
    asked,
    get mics() { return mics },
    say,
    /** The thread's agent sets voice values by voice (voice_settings_set). */
    ask: (threadId: string, set: Record<string, unknown>) => host.askVoice(threadId, { askId: `probe-${++asks}`, set } as VoiceAsk),
    /** Called by waitingSound.ts (patched): a waiting sound starts on `context`, its notes going through `out`. */
    started(context: BaseAudioContext, out: AudioNode) {
      const sound: Sound = { at: now(), peak: 0, state: context.state }
      sounds.push(sound)
      const meter = context.createAnalyser()
      meter.fftSize = 2048
      out.connect(meter)
      const data = new Float32Array(meter.fftSize)
      const timer = setInterval(() => {
        meter.getFloatTimeDomainData(data)
        for (const sample of data) sound.peak = Math.max(sound.peak, Math.abs(sample))
        if (sound.stoppedAt !== undefined && now() - sound.stoppedAt > 300) clearInterval(timer)
      }, 40)
      return () => { sound.stoppedAt = now() }
    },
  }
  if (other) (globalThis as Record<string, unknown>).__wsOther = () => other
}
