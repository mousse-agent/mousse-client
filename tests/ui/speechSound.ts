// Sound for tests of what voice chat hears, and what it makes of it with the real speech model.
import { readFileSync } from 'node:fs'
import type { ComputerSpeech } from '../../src/connection/speech'
import { SPEECH_FRAME_SAMPLES, SPEECH_SAMPLE_RATE, SpeechModel } from '../../src/ui/speech/speechModel'
import { listen } from '../../src/ui/speech/voiceMic'

const file = (path: string) => {
  const bytes = readFileSync(new URL(path, import.meta.url))
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length)
}
const weights = new Float32Array(file('../../src/ui/speech/models/silero_vad_16k.bin'))
export const speechModel = () => new SpeechModel(weights)

/** "Can you hear me?", 0.7 s. */
export const QUESTION = Float32Array.from(new Int16Array(file('../fixtures/speech/can-you-hear-me.s16le')), (sample) => sample / 32768)

const samples = (ms: number) => Math.round((ms * SPEECH_SAMPLE_RATE) / 1000)
export const silence = (ms: number) => new Float32Array(samples(ms))
export const join = (...parts: Float32Array[]) => {
  const whole = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0))
  let at = 0
  for (const part of parts) { whole.set(part, at); at += part.length }
  return whole
}
export const mix = (sound: Float32Array, other: Float32Array) => sound.map((sample, at) => sample + (other[at] ?? 0))
export const louder = (sound: Float32Array, db: number) => sound.map((sample) => sample * 10 ** (db / 20))

/** The same numbers from -1 to 1 every time. */
function dice() {
  let seed = 7
  return () => ((seed = (seed * 1_664_525 + 1_013_904_223) >>> 0) / 2 ** 31) - 1
}

/** The hum of a room or a fan, `db` against full scale. */
export function room(length: number, db: number): Float32Array {
  const next = dice()
  let low = 0
  const noise = Float32Array.from({ length }, () => (low = 0.97 * low + 0.03 * next()) * 4 + 0.15 * next())
  const strength = Math.sqrt(noise.reduce((sum, sample) => sum + sample * sample, 0) / length)
  return louder(noise, db - 20 * Math.log10(strength))
}

/** Typing: a knock of 40 ms every 180 ms. */
export function typing(ms: number): Float32Array {
  const next = dice()
  return Float32Array.from({ length: samples(ms) }, (_, at) => next() * 0.4 * Math.exp(-(at % samples(180)) / samples(12)))
}

/** What voice chat makes of `sound`: each thing said, the sound of it sent to the computer, and how often someone was heard. */
export async function hears(sound: Float32Array, { overReply = false, endOfTurnMs = 800 } = {}) {
  const model = speechModel()
  const sent: number[][] = []
  const speech = {
    startRecording: () => {
      const said: number[] = []
      sent.push(said)
      return { add: (bytes: Uint8Array) => said.push(...new Int16Array(bytes.slice().buffer)), finish: async () => '', cancel: () => undefined }
    },
  } as unknown as ComputerSpeech
  let started = 0
  const ended: Promise<string>[] = []
  const ears = listen(speech, {
    endOfTurnMs: () => endOfTurnMs,
    replyPlays: () => overReply,
    onStart: () => { started++ },
    onEnd: (said) => { ended.push(said.text()) },
    onWords: () => undefined,
    onError: () => undefined,
  }, (frame) => model.push(frame))
  for (let at = 0; at + SPEECH_FRAME_SAMPLES <= sound.length; at += SPEECH_FRAME_SAMPLES) ears.hear(sound.slice(at, at + SPEECH_FRAME_SAMPLES))
  await Promise.all(ended)
  return { turns: ended.length, started, sent }
}
