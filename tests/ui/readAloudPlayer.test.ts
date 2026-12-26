import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { Capacitor } from '@capacitor/core'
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

describe('the clip player between clips', () => {
  const clip = (): SpeechClip => ({ index: 0, bytes: new Uint8Array(4), mimeType: 'audio/wav', rate: 1.25 })
  /** Audio elements by the clip URL they were made for, and the ones play() was called on, in order. */
  function stubAudio() {
    let made = 0
    URL.createObjectURL = vi.fn(() => `blob:clip-${++made}`)
    URL.revokeObjectURL = vi.fn()
    const played: Array<{ audio: HTMLAudioElement; src: string; preload: string; rate: number }> = []
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (this: HTMLMediaElement) {
      played.push({ audio: this as HTMLAudioElement, src: this.src, preload: this.preload, rate: this.playbackRate })
      return Promise.resolve()
    })
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined)
    return { played, ended: (index: number) => played[index]!.audio.onended!(new Event('ended')) }
  }

  it('loads the next clip while one plays, and plays that same element next', async () => {
    vi.useFakeTimers()
    const { played, ended } = stubAudio()
    const player = new ClipPlayer({ playing: vi.fn(), done: vi.fn() })
    player.push(clip())
    player.push(clip())
    await vi.advanceTimersByTimeAsync(0)
    expect(played.map((entry) => entry.src)).toEqual(['blob:clip-1'])
    // The second clip's element is already made and loading, at its rate.
    expect(URL.createObjectURL).toHaveBeenCalledTimes(2)
    ended(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(played.map((entry) => entry.src)).toEqual(['blob:clip-1', 'blob:clip-2'])
    expect(played[1]).toMatchObject({ preload: 'auto', rate: 1.25 })
    expect(URL.createObjectURL).toHaveBeenCalledTimes(2)
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:clip-1')
  })

  it('waits the asked pause after the clip before ends, less the time the clip came late', async () => {
    vi.useFakeTimers()
    const { played, ended } = stubAudio()
    const player = new ClipPlayer({ playing: vi.fn(), done: vi.fn() })
    player.push(clip())
    player.push(clip(), 450)
    await vi.advanceTimersByTimeAsync(0)
    ended(0)
    await vi.advanceTimersByTimeAsync(449)
    expect(played).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(played).toHaveLength(2)

    // A clip that comes 300 ms after the one before ended waits only the rest of its pause.
    ended(1)
    await vi.advanceTimersByTimeAsync(300)
    player.push(clip(), 450)
    await vi.advanceTimersByTimeAsync(149)
    expect(played).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(played).toHaveLength(3)
  })

  it('says how much of each clip came out of the speaker, also once it has stopped', async () => {
    vi.useFakeTimers()
    const { played, ended } = stubAudio()
    const player = new ClipPlayer({ playing: vi.fn(), done: vi.fn() })
    for (let count = 0; count < 3; count++) player.push(clip())
    await vi.advanceTimersByTimeAsync(0)
    // Fetched and queued is not heard.
    expect(player.played()).toEqual([{ share: 0 }, { share: 0 }, { share: 0 }])
    ended(0)
    await vi.advanceTimersByTimeAsync(0)
    const { audio } = played[1]!
    Object.defineProperty(audio, 'duration', { configurable: true, value: 8 })
    Object.defineProperty(audio, 'currentTime', { configurable: true, value: 2 })
    expect(player.played()).toEqual([{ share: 1 }, { share: 0.25, seconds: 8 }, { share: 0 }])
    Object.defineProperty(audio, 'currentTime', { configurable: true, value: 6 })
    player.pause()
    player.stop()
    expect(player.played()).toEqual([{ share: 1 }, { share: 0.75, seconds: 8 }, { share: 0 }])
  })

  it('drops the loading clip and its pause on stop', async () => {
    vi.useFakeTimers()
    const { played, ended } = stubAudio()
    const player = new ClipPlayer({ playing: vi.fn(), done: vi.fn() })
    player.push(clip())
    player.push(clip(), 450)
    await vi.advanceTimersByTimeAsync(0)
    ended(0)
    player.stop()
    await vi.advanceTimersByTimeAsync(1000)
    expect(played).toHaveLength(1)
    expect(vi.mocked(URL.revokeObjectURL).mock.calls.map(([url]) => url).sort()).toEqual(['blob:clip-1', 'blob:clip-2'])
  })
})

describe('a clip the phone pauses (a call, another app that plays)', () => {
  const clip = (): SpeechClip => ({ index: 0, bytes: new Uint8Array(4), mimeType: 'audio/wav', rate: 1 })
  /** One clip playing, as the phone's audio element: `phone` pauses it or lets it go on. */
  async function playing(events: { playing(): void; done(): void; held?(): void }) {
    vi.useFakeTimers()
    URL.createObjectURL = vi.fn(() => 'blob:clip')
    URL.revokeObjectURL = vi.fn()
    const state = { paused: true, ended: false }
    let audio!: HTMLMediaElement
    vi.spyOn(HTMLMediaElement.prototype, 'paused', 'get').mockImplementation(() => state.paused)
    vi.spyOn(HTMLMediaElement.prototype, 'ended', 'get').mockImplementation(() => state.ended)
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (this: HTMLMediaElement) {
      audio = this
      state.paused = false
      return Promise.resolve()
    })
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => { state.paused = true })
    const player = new ClipPlayer(events)
    player.push(clip())
    await vi.advanceTimersByTimeAsync(0)
    const phone = {
      pauses(ended = false) { state.paused = true; state.ended = ended; audio.onpause?.(new Event('pause')) },
      letsGoOn() { state.paused = false; audio.onplay?.(new Event('play')) },
    }
    return { player, phone, play }
  }

  it('says it is held, and playing again once the phone lets it go on', async () => {
    const events = { playing: vi.fn(), done: vi.fn(), held: vi.fn() }
    const { phone } = await playing(events)
    events.playing.mockClear()
    phone.pauses()
    expect(events.held).toHaveBeenCalledTimes(1)
    phone.letsGoOn()
    expect(events.playing).toHaveBeenCalledTimes(1)
  })

  it('goes on when the person resumes it first', async () => {
    const { phone, player, play } = await playing({ playing: vi.fn(), done: vi.fn(), held: vi.fn() })
    phone.pauses()
    player.resume()
    expect(play).toHaveBeenCalledTimes(2)
  })

  it('takes neither the person’s own pause nor the pause at a clip’s end for the phone’s', async () => {
    const events = { playing: vi.fn(), done: vi.fn(), held: vi.fn() }
    const { phone, player } = await playing(events)
    phone.pauses(true)
    expect(events.held).not.toHaveBeenCalled()
    phone.letsGoOn()
    player.pause()
    phone.pauses()
    events.playing.mockClear()
    // The phone's audio coming back never undoes the person's pause.
    phone.letsGoOn()
    expect(events.held).not.toHaveBeenCalled()
    expect(events.playing).not.toHaveBeenCalled()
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

describe('a sound that fades out', () => {
  const clip = (): SpeechClip => ({ bytes: new Uint8Array(4), mimeType: 'audio/wav', rate: 1 }) as SpeechClip

  it('lowers the volume to nothing over the time asked, with nothing played after it', async () => {
    vi.useFakeTimers()
    URL.createObjectURL = vi.fn(() => 'blob:clip')
    URL.revokeObjectURL = vi.fn()
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve())
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined)
    const audios: HTMLAudioElement[] = []
    const Real = globalThis.Audio
    vi.stubGlobal('Audio', class extends Real { constructor() { super(); audios.push(this) } })
    const player = new ClipPlayer({ playing: vi.fn(), done: vi.fn(), failed: vi.fn() }, 0.6)
    player.push(clip())
    player.push(clip())
    await vi.advanceTimersByTimeAsync(0)
    const playing = audios.find((audio) => audio.volume === 0.6)!
    expect(player.fadeOut(120)).toBe(true)
    await vi.advanceTimersByTimeAsync(60)
    expect(playing.volume).toBeGreaterThan(0)
    expect(playing.volume).toBeLessThan(0.6 * 0.5)
    await vi.advanceTimersByTimeAsync(80)
    expect(playing.volume).toBe(0)
    // The clip after it never plays, even once this one ends, and the audio loaded for it is let go at once.
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1)
    playing.dispatchEvent(new Event('ended'))
    playing.onended?.(new Event('ended'))
    await vi.advanceTimersByTimeAsync(0)
    expect(play).toHaveBeenCalledTimes(1)
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['the iOS app', () => vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('ios')],
    ['Safari on an iPhone', () => vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15')],
    ['Safari on an iPad, which calls itself a Mac', () => {
      vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15')
      Object.defineProperty(navigator, 'maxTouchPoints', { value: 5, configurable: true })
      onTestFinished(() => { Reflect.deleteProperty(navigator, 'maxTouchPoints') })
    }],
  ])('says it cannot fade in %s, where the volume set reads back but is not heard, and changes nothing', (_where, on) => {
    on()
    URL.createObjectURL = vi.fn(() => 'blob:clip')
    URL.revokeObjectURL = vi.fn()
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve())
    const player = new ClipPlayer({ playing: vi.fn(), done: vi.fn(), failed: vi.fn() })
    player.push(clip())
    player.push(clip())
    expect(player.fadeOut(120)).toBe(false)
    // Nothing was dropped: the cue plays to its end.
    expect(URL.revokeObjectURL).not.toHaveBeenCalled()
  })
})

describe('read aloud without a computer voice', () => {
  it('says no computer is available and makes no speech on the phone', () => {
    const speak = vi.fn()
    vi.stubGlobal('speechSynthesis', { speak, cancel: vi.fn() })
    readAloud.toggle(undefined, 'a', 'Hello.')
    expect(readAloud.get().activeKey).toBeNull()
    expect(readAloud.get().hint).toEqual({ key: 'a', message: NO_COMPUTER_READ_MESSAGE })
    expect(speak).not.toHaveBeenCalled()
  })
})
