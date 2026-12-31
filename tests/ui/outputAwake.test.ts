import { afterEach, expect, it, vi } from 'vitest'
import { keepOutputAwake, quietWav } from '../../src/ui/speech/outputAwake'

afterEach(() => vi.restoreAllMocks())

it('makes a sound no one hears that is not silence', () => {
  const bytes = quietWav()
  const view = new DataView(bytes.buffer)
  const tag = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4))
  expect([tag(0), tag(8), tag(12), tag(36)]).toEqual(['RIFF', 'WAVE', 'fmt ', 'data'])
  // 16-bit PCM, mono.
  expect([view.getUint16(20, true), view.getUint16(22, true), view.getUint16(34, true)]).toEqual([1, 1, 16])
  const samples = Array.from({ length: view.getUint32(40, true) / 2 }, (_, index) => view.getInt16(44 + index * 2, true))
  expect(samples.length).toBeGreaterThan(0)
  expect(samples.every((sample) => sample !== 0 && Math.abs(sample) <= 1)).toBe(true)
})

it('loops it until stopped, then lets its audio go once', async () => {
  URL.createObjectURL = vi.fn(() => 'blob:quiet')
  URL.revokeObjectURL = vi.fn()
  const playing: HTMLMediaElement[] = []
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (this: HTMLMediaElement) {
    playing.push(this)
    return Promise.resolve()
  })
  const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined)
  const stop = keepOutputAwake()
  expect(playing).toHaveLength(1)
  expect(playing[0]).toMatchObject({ loop: true, src: 'blob:quiet' })
  stop()
  stop()
  expect(pause).toHaveBeenCalledTimes(1)
  expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1)
  expect(playing[0]!.getAttribute('src')).toBeNull()
})

it('changes nothing when the phone will not play it', async () => {
  URL.createObjectURL = vi.fn(() => 'blob:quiet')
  URL.revokeObjectURL = vi.fn()
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.reject(new DOMException('Not allowed', 'NotAllowedError')))
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined)
  const stop = keepOutputAwake()
  await new Promise((resolve) => setTimeout(resolve, 0))
  stop()
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:quiet')
})
