// Same meter as mousse/src/renderer/speech/audioLevels.ts: an AnalyserNode watches the audio, and
// each bar of the wave shows one band of the speech range.

/** Returns one level per bar, each 0 (silent) to 1 (loud). */
export type AudioLevels = () => readonly number[]

/** Bars of the wave, from low to high pitch. */
export const WAVE_BARS = 4

const LOW_HZ = 100
const HIGH_HZ = 4000
const MIN_DB = -85
const MAX_DB = -25

/** Splits LOW_HZ..HIGH_HZ into `bars` bands of equal width on a log scale; returns FFT bin edges. */
export function bandEdges(sampleRate: number, fftSize: number, bars: number): number[] {
  const binHz = sampleRate / fftSize
  const edges: number[] = []
  for (let index = 0; index <= bars; index += 1) {
    const hz = LOW_HZ * (HIGH_HZ / LOW_HZ) ** (index / bars)
    edges.push(Math.max(1, Math.round(hz / binHz)))
  }
  return edges
}

/** Average of each band of a dB spectrum, mapped to 0..1. */
export function bandLevels(spectrum: ArrayLike<number>, edges: readonly number[]): number[] {
  const levels: number[] = []
  for (let band = 0; band < edges.length - 1; band += 1) {
    const from = edges[band]
    const to = Math.max(from + 1, edges[band + 1])
    let sum = 0
    for (let bin = from; bin < to; bin += 1) sum += spectrum[bin] ?? MIN_DB
    const db = sum / (to - from)
    levels.push(Math.min(1, Math.max(0, (db - MIN_DB) / (MAX_DB - MIN_DB))))
  }
  return levels
}

/** Loudness of a time-domain frame (samples in -1..1), mapped from -60..-10 dBFS onto 0..1. */
export function frameLevel(samples: ArrayLike<number>): number {
  if (!samples.length) return 0
  let sum = 0
  for (let index = 0; index < samples.length; index++) sum += samples[index] * samples[index]
  const rms = Math.sqrt(sum / samples.length)
  if (rms <= 0) return 0
  const db = 20 * Math.log10(rms)
  return Math.min(1, Math.max(0, (db + 60) / 50))
}

/** A microphone's meter: `levels` draws the wave, `loudness` is the overall level (0..1) of the latest frame. */
export interface Meter {
  levels: AudioLevels
  loudness(): number
}

/** Meters what `source` gives in `context`. */
export function meter(context: AudioContext, source: AudioNode): Meter {
  const analyser = context.createAnalyser()
  analyser.fftSize = 1024
  analyser.smoothingTimeConstant = 0.55
  analyser.minDecibels = -100
  analyser.maxDecibels = 0
  source.connect(analyser)
  const spectrum = new Float32Array(analyser.frequencyBinCount)
  const edges = bandEdges(context.sampleRate, analyser.fftSize, WAVE_BARS)
  const frame = new Float32Array(analyser.fftSize)
  return {
    levels: () => {
      analyser.getFloatFrequencyData(spectrum)
      return bandLevels(spectrum, edges)
    },
    loudness: () => {
      analyser.getFloatTimeDomainData(frame)
      return frameLevel(frame)
    },
  }
}

/** Meters a microphone stream in a context of its own. `stop` closes the context. */
export function meterStream(stream: MediaStream): (Meter & { stop(): void }) | undefined {
  const Context = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!Context) return undefined
  try {
    const context = new Context()
    const source = context.createMediaStreamSource(stream)
    void context.resume().catch(() => undefined)
    return {
      ...meter(context, source),
      stop: () => {
        source.disconnect()
        void context.close().catch(() => undefined)
      },
    }
  } catch {
    return undefined
  }
}
