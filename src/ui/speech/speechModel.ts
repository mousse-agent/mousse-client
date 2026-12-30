// Silero VAD v6.2, the speech detector of the desktop's voice chat, run in plain TypeScript: four small convolutions
// and one LSTM cell. The runtime the desktop runs it with (ONNX Runtime) is 11 MB and does not start on iOS before 16.4.
import weightsUrl from './models/silero_vad_16k.bin?url'
// Keep the upstream notice alongside the model in the built assets.
import './models/SILERO-LICENSE.txt?url&no-inline'

export const SPEECH_SAMPLE_RATE = 16_000
/** Sound judged at a time: 32 ms. */
export const SPEECH_FRAME_SAMPLES = 512
/** The end of the frame before, which the model hears again. */
const CONTEXT = 64
/** The spectrum: windows of `WINDOW` samples, one every `HOP`, over the frame, its context and `CONTEXT` samples mirrored at the end. */
const WINDOW = 256
const HOP = 128
const BINS = WINDOW / 2 + 1
const STEPS = 4
/** The LSTM's cells. */
const CELLS = 128

/** Channels in, channels out and stride of each convolution; all are 3 wide, with a zero on both sides. */
const CONVOLUTIONS = [[BINS, 128, 1], [128, 64, 2], [64, 64, 2], [64, CELLS, 1]] as const

const HANN = Float32Array.from({ length: WINDOW }, (_, at) => 0.5 - 0.5 * Math.cos((2 * Math.PI * at) / WINDOW))
const COS = Float32Array.from({ length: WINDOW }, (_, at) => Math.cos((2 * Math.PI * at) / WINDOW))

const sigmoid = (x: number) => 1 / (1 + Math.exp(-x))

/** Hears one stream of sound: each frame is judged by what came before it too. */
export class SpeechModel {
  private readonly layers: { weight: Float32Array; bias: Float32Array; from: number; to: number; stride: number }[]
  private readonly cell: { input: Float32Array; hidden: Float32Array; inputBias: Float32Array; hiddenBias: Float32Array }
  private readonly out: { weight: Float32Array; bias: number }
  private readonly sound = new Float32Array(CONTEXT + SPEECH_FRAME_SAMPLES + CONTEXT)
  private hidden = new Float32Array(CELLS)
  private readonly memory = new Float32Array(CELLS)

  /** `weights`: the model file (models/README.md says what is where in it). */
  constructor(weights: Float32Array) {
    let at = 0
    const take = (length: number) => weights.subarray(at, (at += length))
    this.layers = CONVOLUTIONS.map(([from, to, stride]) => ({ weight: take(to * from * 3), bias: take(to), from, to, stride }))
    this.cell = { input: take(4 * CELLS * CELLS), hidden: take(4 * CELLS * CELLS), inputBias: take(4 * CELLS), hiddenBias: take(4 * CELLS) }
    this.out = { weight: take(CELLS), bias: take(1)[0] }
    if (at !== weights.length) throw new Error('The speech detector could not be read')
  }

  /** How likely the next `SPEECH_FRAME_SAMPLES` samples are speech, 0 to 1. */
  push(frame: Float32Array): number {
    const { sound } = this
    const end = CONTEXT + SPEECH_FRAME_SAMPLES
    sound.copyWithin(0, SPEECH_FRAME_SAMPLES, end)
    sound.set(frame, CONTEXT)
    for (let at = 0; at < CONTEXT; at++) sound[end + at] = sound[end - 2 - at]
    let x = this.spectrum()
    let steps = STEPS
    for (const { weight, bias, from, to, stride } of this.layers) {
      const next = Math.ceil(steps / stride)
      const y = new Float32Array(to * next)
      for (let channel = 0; channel < to; channel++) {
        for (let step = 0; step < next; step++) {
          const middle = step * stride
          let sum = bias[channel]
          for (let input = 0, w = channel * from * 3, at = middle; input < from; input++, w += 3, at += steps) {
            sum += weight[w + 1] * x[at]
            if (middle > 0) sum += weight[w] * x[at - 1]
            if (middle + 1 < steps) sum += weight[w + 2] * x[at + 1]
          }
          y[channel * next + step] = sum > 0 ? sum : 0
        }
      }
      x = y
      steps = next
    }
    return this.remember(x)
  }

  /** How strong each pitch is in each window, as [bin][step]. */
  private spectrum(): Float32Array {
    const strength = new Float32Array(BINS * STEPS)
    for (let step = 0; step < STEPS; step++) {
      const windowed = this.sound.slice(step * HOP, step * HOP + WINDOW)
      for (let at = 0; at < WINDOW; at++) windowed[at] *= HANN[at]
      for (let bin = 0; bin < BINS; bin++) {
        let real = 0
        let imaginary = 0
        for (let at = 0, turn = 0; at < WINDOW; at++, turn = (turn + bin) & (WINDOW - 1)) {
          real += windowed[at] * COS[turn]
          imaginary += windowed[at] * COS[(turn + WINDOW / 4) & (WINDOW - 1)]
        }
        strength[bin * STEPS + step] = Math.sqrt(real * real + imaginary * imaginary)
      }
    }
    return strength
  }

  /** One step of the LSTM, and the likelihood it leads to. */
  private remember(x: Float32Array): number {
    const { cell, hidden, memory, out } = this
    const next = new Float32Array(CELLS)
    const gate = (row: number) => {
      let sum = cell.inputBias[row] + cell.hiddenBias[row]
      for (let at = 0, w = row * CELLS; at < CELLS; at++, w++) sum += cell.input[w] * x[at] + cell.hidden[w] * hidden[at]
      return sum
    }
    let sum = out.bias
    for (let at = 0; at < CELLS; at++) {
      memory[at] = sigmoid(gate(CELLS + at)) * memory[at] + sigmoid(gate(at)) * Math.tanh(gate(2 * CELLS + at))
      next[at] = sigmoid(gate(3 * CELLS + at)) * Math.tanh(memory[at])
      if (next[at] > 0) sum += out.weight[at] * next[at]
    }
    this.hidden = next
    return sigmoid(sum)
  }
}

/** Reads the model, once for the app: it is the same for every voice chat. */
let weights: Promise<Float32Array> | undefined

export async function loadSpeechModel(): Promise<SpeechModel> {
  weights ??= fetch(weightsUrl)
    .then(async (response) => {
      if (!response.ok) throw new Error(`The speech detector could not be read (HTTP ${response.status})`)
      return new Float32Array(await response.arrayBuffer())
    })
    .catch((error: unknown) => {
      weights = undefined
      throw error
    })
  return new SpeechModel(await weights)
}
