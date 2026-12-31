import { expect, it, vi } from 'vitest'
import { keepContextAwake, QUIET_LEVEL } from '../../src/ui/speech/outputAwake'

/** An audio context as keepContextAwake uses it: what it was given, and what it did. */
function fakeContext(options: { closed?: boolean; closesBeforeStop?: boolean } = {}) {
  const samples: Float32Array[] = []
  const destination = {}
  const source = {
    buffer: null as unknown,
    loop: false,
    connected: null as unknown,
    started: 0,
    stopped: 0,
    disconnected: 0,
    connect(to: unknown) { this.connected = to; return to },
    start() {
      if (options.closed) throw new DOMException('closed', 'InvalidStateError')
      this.started++
    },
    stop() {
      if (options.closesBeforeStop) throw new DOMException('closed', 'InvalidStateError')
      this.stopped++
    },
    disconnect() { this.disconnected++ },
  }
  const context = {
    sampleRate: 16_000,
    destination,
    createBuffer: vi.fn((_channels: number, length: number, sampleRate: number) => ({ length, sampleRate, copyToChannel: (data: Float32Array) => samples.push(data.slice()) })),
    createBufferSource: vi.fn(() => source),
  }
  return { context: context as unknown as BaseAudioContext, source, samples, destination }
}

it('loops a sound no one hears that is not silence, into the context\'s output', () => {
  const { context, source, samples, destination } = fakeContext()
  keepContextAwake(context)
  expect(source).toMatchObject({ loop: true, started: 1, connected: destination })
  const [sound] = samples
  expect(sound.length).toBe(8000)
  expect(sound.every((sample) => Math.abs(sample) === QUIET_LEVEL)).toBe(true)
  // It goes up and down, so nothing on the way takes it for silence or an offset to remove.
  expect(Math.max(...sound)).toBe(QUIET_LEVEL)
  expect(Math.min(...sound)).toBe(-QUIET_LEVEL)
})

it('stops once, however often it is told', () => {
  const { context, source } = fakeContext()
  const stop = keepContextAwake(context)
  stop()
  stop()
  expect(source).toMatchObject({ stopped: 1, disconnected: 1 })
})

it('changes nothing, and does not throw, when the context will not play it', () => {
  const { context, source } = fakeContext({ closed: true })
  const stop = keepContextAwake(context)
  expect(source.started).toBe(0)
  expect(() => stop()).not.toThrow()
})

it('can be stopped after the context closed under it (the microphone let go, or taken away)', () => {
  const { context, source } = fakeContext({ closesBeforeStop: true })
  const stop = keepContextAwake(context)
  expect(() => stop()).not.toThrow()
  expect(() => stop()).not.toThrow()
  expect(source.started).toBe(1)
})
