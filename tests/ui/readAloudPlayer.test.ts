import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
    const idle = vi.fn()
    const player = new ClipPlayer({ playing: vi.fn(), idle, done: vi.fn() })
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
    // It says once that nothing is left to play, while more may come.
    expect(idle).not.toHaveBeenCalled()
    ended(1)
    expect(idle).toHaveBeenCalledOnce()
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

describe('a voice chat reply paused for a long time (a noise the person made over it)', () => {
  const clip = (index: number): SpeechClip => ({ index, bytes: new Uint8Array(4), mimeType: 'audio/wav', rate: 1 })

  /**
   * Audio elements as the phone's: play() settles on the next task, pause() rejects a play() still settling with
   * AbortError on a later task, as browsers do; `log` has each play() by clip URL and where it started from.
   */
  function fakeAudio(options: { reject?: (audio: FakeAudio) => Error | null } = {}) {
    let made = 0
    URL.createObjectURL = vi.fn(() => `blob:clip-${++made}`)
    URL.revokeObjectURL = vi.fn()
    const log: string[] = []
    const elements: FakeAudio[] = []
    class FakeAudio extends EventTarget {
      src = ''
      preload = ''
      preservesPitch = false
      playbackRate = 1
      paused = true
      ended = false
      currentTime = 0
      duration = 10
      onended: ((event: Event) => void) | null = null
      onerror: ((event: Event) => void) | null = null
      onpause: ((event: Event) => void) | null = null
      onplay: ((event: Event) => void) | null = null
      private pending: Array<(error: Error) => void> = []
      constructor() { super(); elements.push(this) }
      play(): Promise<void> {
        log.push(`${this.src}@${this.currentTime}`)
        const refused = options.reject?.(this) ?? null
        return new Promise<void>((resolve, reject) => {
          const fail = (error: Error) => reject(error)
          this.pending.push(fail)
          setTimeout(() => {
            if (!this.pending.includes(fail)) return
            this.pending = this.pending.filter((entry) => entry !== fail)
            if (refused) return reject(refused)
            this.paused = false
            resolve()
          }, 0)
        })
      }
      pause(): void {
        this.paused = true
        const pending = this.pending.splice(0)
        setTimeout(() => { for (const fail of pending) fail(new DOMException('interrupted by pause()', 'AbortError')) }, 0)
      }
      removeAttribute(name: string): void { if (name === 'src') this.src = '' }
      /** The clip plays to its end. */
      finish(): void {
        this.currentTime = this.duration
        this.paused = true
        this.ended = true
        this.onended?.(new Event('ended'))
      }
    }
    vi.stubGlobal('Audio', FakeAudio)
    vi.useFakeTimers()
    const playing = () => elements.find((audio) => audio.src && !audio.paused)
    // A play() started by a timer or a rejection settles a task later, which fake timers put 1 ms on: let those run.
    const tick = async (ms = 0) => { await vi.advanceTimersByTimeAsync(ms); for (let step = 0; step < 4; step++) await vi.advanceTimersByTimeAsync(1) }
    return { log, elements, playing, tick }
  }
  type FakeAudio = ReturnType<typeof fakeAudio>['elements'][number]
  const events = () => ({ playing: vi.fn(), done: vi.fn(), failed: vi.fn() })

  it('goes on with the same clip where it was paused, and every clip plays once, in order', async () => {
    const { log, playing, tick } = fakeAudio()
    const heard = events()
    const player = new ClipPlayer(heard)
    player.push(clip(0))
    player.push(clip(1))
    player.end()
    await tick()
    expect(heard.playing).toHaveBeenCalledTimes(1)
    const first = playing()!
    first.currentTime = 3
    player.pause()
    await tick(15_000)
    expect(playing()).toBeUndefined()
    expect(heard.done).not.toHaveBeenCalled()
    player.resume()
    await tick()
    expect(playing()).toBe(first)
    expect(heard.playing).toHaveBeenCalledTimes(2)
    first.finish()
    await tick()
    playing()!.finish()
    await tick()
    expect(log).toEqual(['blob:clip-1@0', 'blob:clip-1@3', 'blob:clip-2@0'])
    expect(heard.done).toHaveBeenCalledTimes(1)
    expect(heard.failed).not.toHaveBeenCalled()
  })

  it('paused in the pause between two pieces, plays the next piece once on resume', async () => {
    const { log, playing, tick } = fakeAudio()
    const heard = events()
    const player = new ClipPlayer(heard)
    player.push(clip(0))
    player.push(clip(1), 450)
    player.push(clip(2))
    player.end()
    await tick()
    playing()!.finish()
    await tick(100)
    player.pause()
    await tick(20_000)
    expect(log).toEqual(['blob:clip-1@0'])
    player.resume()
    await tick()
    expect(log).toEqual(['blob:clip-1@0', 'blob:clip-2@0'])
    playing()!.finish()
    await tick()
    playing()!.finish()
    await tick()
    expect(log).toEqual(['blob:clip-1@0', 'blob:clip-2@0', 'blob:clip-3@0'])
    expect(heard.done).toHaveBeenCalledTimes(1)
  })

  it('paused before its first clip (the opening words and the next piece came meanwhile), plays each once on resume', async () => {
    const { log, playing, tick } = fakeAudio()
    const heard = events()
    const player = new ClipPlayer(heard)
    player.pause()
    player.push(clip(0))
    player.push(clip(1), 200)
    player.end()
    await tick(12_000)
    expect(log).toEqual([])
    expect(heard.playing).not.toHaveBeenCalled()
    expect(heard.done).not.toHaveBeenCalled()
    player.resume()
    await tick()
    expect(heard.playing).toHaveBeenCalledTimes(1)
    playing()!.finish()
    await tick(200)
    playing()!.finish()
    await tick()
    expect(log).toEqual(['blob:clip-1@0', 'blob:clip-2@0'])
    expect(heard.done).toHaveBeenCalledTimes(1)
  })

  it('ended while paused with nothing left, says done only once resumed', async () => {
    const { playing, tick } = fakeAudio()
    const heard = events()
    const player = new ClipPlayer(heard)
    player.push(clip(0))
    await tick()
    playing()!.finish()
    await tick()
    player.pause()
    player.end()
    expect(heard.done).not.toHaveBeenCalled()
    player.resume()
    expect(heard.done).toHaveBeenCalledTimes(1)
  })

  it('stopped while paused, plays nothing more: not on resume, not a clip that comes late', async () => {
    const { log, playing, tick } = fakeAudio()
    const heard = events()
    const player = new ClipPlayer(heard)
    player.push(clip(0))
    player.push(clip(1))
    await tick()
    player.pause()
    player.stop()
    player.resume()
    player.push(clip(2))
    player.end()
    await tick(15_000)
    expect(log).toEqual(['blob:clip-1@0'])
    expect(playing()).toBeUndefined()
    expect(heard.playing).toHaveBeenCalledTimes(1)
    expect(heard.done).not.toHaveBeenCalled()
    expect(heard.failed).not.toHaveBeenCalled()
  })

  it('stopped while its resumed clip’s play() settles, says nothing of it', async () => {
    const { tick } = fakeAudio()
    const heard = events()
    const player = new ClipPlayer(heard)
    player.push(clip(0))
    await tick()
    player.pause()
    await tick(10_000)
    player.resume()
    player.stop()
    await tick()
    expect(heard.playing).toHaveBeenCalledTimes(1)
    expect(heard.failed).not.toHaveBeenCalled()
    expect(heard.done).not.toHaveBeenCalled()
  })

  it('whose play() the phone refuses on resume, ends with failed (voice chat listens again) rather than hanging', async () => {
    let refuse = false
    const { tick } = fakeAudio({ reject: () => (refuse ? new DOMException('audio focus lost', 'NotAllowedError') : null) })
    const heard = events()
    const player = new ClipPlayer(heard)
    player.push(clip(0))
    player.push(clip(1))
    await tick()
    player.pause()
    await tick(15_000)
    refuse = true
    player.resume()
    await tick()
    expect(heard.failed).toHaveBeenCalledTimes(1)
    expect(heard.done).not.toHaveBeenCalled()
  })

  it('without a failed handler, skips a clip whose play() is refused on resume and still ends', async () => {
    let refuse = false
    const { log, playing, tick } = fakeAudio({ reject: () => (refuse ? new DOMException('audio focus lost', 'NotAllowedError') : null) })
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const heard = { playing: vi.fn(), done: vi.fn() }
    const player = new ClipPlayer(heard)
    player.push(clip(0))
    player.push(clip(1))
    player.end()
    await tick()
    player.pause()
    await tick(15_000)
    refuse = true
    player.resume()
    refuse = false
    await tick()
    playing()!.finish()
    await tick()
    expect(log).toEqual(['blob:clip-1@0', 'blob:clip-1@0', 'blob:clip-2@0'])
    expect(heard.done).toHaveBeenCalledTimes(1)
  })
})

describe('a clip that stands still although it plays', () => {
  const clip = (): SpeechClip => ({ bytes: new Uint8Array(4), mimeType: 'audio/mpeg', rate: 1 }) as SpeechClip
  let playing: HTMLMediaElement[]
  let at: number

  beforeEach(() => {
    vi.useFakeTimers()
    playing = []
    at = 0
    URL.createObjectURL = vi.fn(() => 'blob:clip')
    URL.revokeObjectURL = vi.fn()
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async function (this: HTMLMediaElement) { playing.push(this); this.dispatchEvent(new Event('play')) })
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (this: HTMLMediaElement) { this.dispatchEvent(new Event('pause')) })
    vi.spyOn(HTMLMediaElement.prototype, 'currentTime', 'get').mockImplementation(() => at)
  })

  it('ends a voice chat reply, which would otherwise show as speaking for good', async () => {
    const events = { playing: vi.fn(), done: vi.fn(), failed: vi.fn() }
    const player = new ClipPlayer(events)
    player.push(clip())
    player.end()
    for (at = 1; at <= 10; at++) await vi.advanceTimersByTimeAsync(2_000)
    expect(events.failed).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(events.failed).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('is skipped when a message is read aloud, and the next one plays', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const player = new ClipPlayer({ playing: vi.fn(), done: vi.fn() })
    player.push(clip())
    player.push(clip())
    await vi.advanceTimersByTimeAsync(9_000)
    expect(playing).toHaveLength(2)
    expect(playing[1]).not.toBe(playing[0])
    player.stop()
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each([
    ['the person', (player: ClipPlayer) => player.pause(), (player: ClipPlayer) => player.resume()],
    ['the phone', () => playing[0]!.pause(), () => void playing[0]!.play()],
  ])('is not looked at while %s has paused it, and again once it plays on', async (_who, pause, goOn) => {
    const events = { playing: vi.fn(), done: vi.fn(), failed: vi.fn(), held: vi.fn() }
    const player = new ClipPlayer(events)
    player.push(clip())
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.getTimerCount()).toBe(1)
    pause(player)
    expect(vi.getTimerCount()).toBe(0)
    goOn(player)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(events.failed).toHaveBeenCalledOnce()
  })
})
