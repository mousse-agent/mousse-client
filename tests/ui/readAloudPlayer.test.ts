import { afterEach, describe, expect, it, vi } from 'vitest'
import { ClipPlayer, NO_COMPUTER_READ_MESSAGE, readAloud } from '../../src/ui/speech/readAloud'
import type { ComputerSpeech, SpeechClip } from '../../src/connection/speech'

afterEach(() => {
  readAloud.setBlocked(false)
  readAloud.stop()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('the computer voice when paused', () => {
  const clip = (): SpeechClip => ({ bytes: new Uint8Array(4), mimeType: 'audio/mpeg', rate: 1 }) as SpeechClip
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

  it('does not start a clip whose play was queued before Pause', async () => {
    URL.createObjectURL = vi.fn(() => 'blob:clip')
    URL.revokeObjectURL = vi.fn()
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve())
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined)
    const events = { playing: vi.fn(), done: vi.fn(), failed: vi.fn() }
    const player = new ClipPlayer(events)
    player.push(clip())
    player.pause()
    await flush()
    expect(play).not.toHaveBeenCalled()
    expect(events.playing).not.toHaveBeenCalled()
    player.resume()
    await flush()
    expect(play).toHaveBeenCalledTimes(1)
    expect(events.playing).toHaveBeenCalled()
  })

  it('holds a clip paused while its play() was settling, and keeps the next clip waiting', async () => {
    URL.createObjectURL = vi.fn(() => 'blob:clip')
    URL.revokeObjectURL = vi.fn()
    let started!: () => void
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => new Promise<void>((resolve) => { started = resolve }))
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined)
    const events = { playing: vi.fn(), done: vi.fn(), failed: vi.fn() }
    const player = new ClipPlayer(events)
    player.push(clip())
    player.push(clip())
    await flush()
    expect(play).toHaveBeenCalledTimes(1)
    player.pause()
    pause.mockClear()
    started()
    await flush()
    expect(pause).toHaveBeenCalled()
    expect(events.playing).not.toHaveBeenCalled()
  })


  it('keeps the clip when Pause interrupts a pending play()', async () => {
    URL.createObjectURL = vi.fn(() => 'blob:clip')
    URL.revokeObjectURL = vi.fn()
    let reject!: (error: unknown) => void
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementationOnce(() => new Promise<void>((_resolve, rej) => { reject = rej }))
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined)
    const events = { playing: vi.fn(), done: vi.fn(), failed: vi.fn() }
    const player = new ClipPlayer(events)
    player.push(clip())
    await flush()
    player.pause()
    reject(new DOMException('The play() request was interrupted by a call to pause().', 'AbortError'))
    await flush()
    expect(events.failed).not.toHaveBeenCalled()
    play.mockImplementation(() => Promise.resolve())
    player.resume()
    await flush()
    expect(events.playing).toHaveBeenCalled()
  })
})

describe('read aloud during voice chat', () => {
  it('stops what is being read and ignores taps until voice chat ends', () => {
    const spoken: string[] = []
    const speech = { speak: vi.fn((text: string) => { spoken.push(text); return new Promise<void>(() => undefined) }) } as unknown as ComputerSpeech
    readAloud.toggle(speech, 'a', 'Hello.')
    expect(readAloud.get().activeKey).toBe('a')
    readAloud.setBlocked(true)
    expect(readAloud.get().activeKey).toBeNull()
    readAloud.toggle(speech, 'b', 'Hi.')
    expect(readAloud.get().activeKey).toBeNull()
    expect(spoken).toEqual(['Hello.'])
    readAloud.setBlocked(false)
    readAloud.toggle(speech, 'b', 'Hi.')
    expect(readAloud.get().activeKey).toBe('b')
  })
})

describe('read aloud without a computer voice', () => {
  it('says no computer is available and makes no speech on the phone', () => {
    const speak = vi.fn()
    vi.stubGlobal('speechSynthesis', { speak, cancel: vi.fn() })
    readAloud.toggle(undefined, 'a', 'Hello.')
    expect(readAloud.get().activeKey).toBeNull()
    expect(readAloud.get().error).toEqual({ key: 'a', message: NO_COMPUTER_READ_MESSAGE })
    expect(speak).not.toHaveBeenCalled()
  })
})
