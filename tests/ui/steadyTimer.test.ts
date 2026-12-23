import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { steadyInterval } from '../../src/ui/lib/steadyTimer'

class FakeWorker {
  static last: FakeWorker
  onmessage: (() => void) | null = null
  onerror: (() => void) | null = null
  posted: unknown[] = []
  ended = false
  constructor(readonly url: string) { FakeWorker.last = this }
  postMessage(message: unknown) { this.posted.push(message) }
  terminate() { this.ended = true }
}

beforeEach(() => {
  vi.useFakeTimers()
  URL.createObjectURL = vi.fn(() => 'blob:timer')
  URL.revokeObjectURL = vi.fn()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('steadyInterval', () => {
  it('ticks from a worker, which a hidden page does not slow down, and drops a late tick after the stop', () => {
    vi.stubGlobal('Worker', FakeWorker)
    const tick = vi.fn()
    const stop = steadyInterval(tick, 25)
    expect(FakeWorker.last.posted).toEqual([25])
    FakeWorker.last.onmessage?.()
    vi.advanceTimersByTime(1000)
    expect(tick).toHaveBeenCalledTimes(1)
    stop()
    FakeWorker.last.onmessage?.()
    expect(tick).toHaveBeenCalledTimes(1)
    expect(FakeWorker.last.ended).toBe(true)
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:timer')
  })

  it.each([
    ['there are no workers', () => vi.stubGlobal('Worker', undefined)],
    ['a worker is refused', () => vi.stubGlobal('Worker', class { constructor() { throw new Error('refused') } })],
  ])('is a plain timer when %s', (_why, arrange) => {
    arrange()
    const tick = vi.fn()
    const stop = steadyInterval(tick, 25)
    vi.advanceTimersByTime(100)
    expect(tick).toHaveBeenCalledTimes(4)
    stop()
    vi.advanceTimersByTime(100)
    expect(tick).toHaveBeenCalledTimes(4)
  })

  it('goes on with a plain timer when the worker fails', () => {
    vi.stubGlobal('Worker', FakeWorker)
    const tick = vi.fn()
    const stop = steadyInterval(tick, 25)
    FakeWorker.last.onerror?.()
    vi.advanceTimersByTime(50)
    expect(tick).toHaveBeenCalledTimes(2)
    stop()
    FakeWorker.last.onerror?.()
    vi.advanceTimersByTime(50)
    expect(tick).toHaveBeenCalledTimes(2)
  })
})
