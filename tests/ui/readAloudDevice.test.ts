import { afterEach, describe, expect, it, vi } from 'vitest'
import { ClipPlayer, DevicePlayer, paragraphs, readAloud } from '../../src/ui/speech/readAloud'
import { dictationPath } from '../../src/ui/speech/useDictation'
import { SILENCE_LIMIT_MS, STOP_GRACE_MS, nativeError, startNative, webSpeechError } from '../../src/ui/speech/deviceDictation'
import type { ComputerSpeech, SpeechClip } from '../../src/connection/speech'

class Utterance {
  onstart: (() => void) | null = null
  onend: (() => void) | null = null
  onerror: ((event: { error: string }) => void) | null = null
  constructor(readonly text: string) {}
}

function installSynth() {
  const spoken: Utterance[] = []
  const synth = {
    speak: vi.fn((utterance: Utterance) => { spoken.push(utterance); utterance.onstart?.() }),
    cancel: vi.fn(() => { spoken.at(-1)?.onerror?.({ error: 'interrupted' }) }),
  }
  vi.stubGlobal('speechSynthesis', synth)
  vi.stubGlobal('SpeechSynthesisUtterance', Utterance)
  return { spoken, synth }
}

afterEach(() => {
  readAloud.setBlocked(false)
  readAloud.stop()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('the phone voice', () => {
  it('splits a reply into plain paragraphs and skips code', () => {
    expect(paragraphs('# Title\n\nSee [the docs](https://x).\n\n```ts\nconst a = 1\n```\n\n**Done**')).toEqual(['Title', 'See the docs.', 'Done'])
  })

  it('reads paragraph by paragraph and restarts the paragraph it paused in', () => {
    const { spoken } = installSynth()
    const events = { playing: vi.fn(), done: vi.fn(), failed: vi.fn() }
    const player = new DevicePlayer(['One.', 'Two.', 'Three.'], events)
    player.play()
    spoken.at(-1)!.onend?.()
    expect(spoken.at(-1)!.text).toBe('Two.')
    player.pause()
    // A late end from the cancelled paragraph does not move on.
    spoken.at(-1)!.onend?.()
    player.resume()
    expect(spoken.at(-1)!.text).toBe('Two.')
    spoken.at(-1)!.onend?.()
    spoken.at(-1)!.onend?.()
    expect(events.done).toHaveBeenCalledTimes(1)
    expect(events.failed).not.toHaveBeenCalled()
  })

  it('reports a voice that fails', () => {
    const { spoken } = installSynth()
    const events = { playing: vi.fn(), done: vi.fn(), failed: vi.fn() }
    new DevicePlayer(['One.'], events).play()
    spoken.at(-1)!.onerror?.({ error: 'synthesis-failed' })
    expect(events.failed).toHaveBeenCalled()
  })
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
    const { spoken } = installSynth()
    readAloud.toggle(undefined, 'a', 'Hello.')
    expect(readAloud.get().activeKey).toBe('a')
    readAloud.setBlocked(true)
    expect(readAloud.get().activeKey).toBeNull()
    readAloud.toggle(undefined, 'b', 'Hi.')
    expect(readAloud.get().activeKey).toBeNull()
    expect(spoken).toHaveLength(1)
    readAloud.setBlocked(false)
    readAloud.toggle(undefined, 'b', 'Hi.')
    expect(readAloud.get().activeKey).toBe('b')
  })
})

/** A MousseSpeech plugin whose callbacks the test fires in the order the OS sends them. */
function fakePlugin() {
  type Event = 'partial' | 'listening' | 'level'
  const listeners = new Map<Event, (data: { text?: string; level?: number }) => void>()
  let settle!: { resolve(value: { text: string; cancelled?: boolean }): void; reject(error: unknown): void }
  const plugin = {
    available: vi.fn(),
    start: vi.fn(() => new Promise<{ text: string; cancelled?: boolean }>((resolve, reject) => { settle = { resolve, reject } })),
    // Like a bridge whose stop() never answers.
    stop: vi.fn(() => new Promise<void>(() => undefined)),
    cancel: vi.fn(() => Promise.resolve()),
    addListener: vi.fn(async (event: Event, listener: (data: { text?: string; level?: number }) => void) => {
      listeners.set(event, listener)
      return { remove: vi.fn(async () => { listeners.delete(event) }) }
    }),
  }
  return {
    plugin,
    partial: (text: string) => listeners.get('partial')?.({ text }),
    listening: () => listeners.get('listening')?.({}),
    level: (level: number) => listeners.get('level')?.({ level }),
    get settle() { return settle },
  }
}

describe('dictation through the phone recognizer plugin', () => {
  it('keeps the final text that arrives after the end of speech', async () => {
    const fake = fakePlugin()
    const onPartial = vi.fn()
    const session = await startNative(fake.plugin, { onDevice: true, onPartial })
    expect(fake.plugin.start).toHaveBeenCalledWith(expect.objectContaining({ onDevice: true }))
    fake.partial('turn on')
    session.stop()
    // The recognizer reports the end of speech, then delivers its final result.
    fake.settle.resolve({ text: 'Turn on dark mode.' })
    await expect(session.done).resolves.toBe('Turn on dark mode.')
    expect(onPartial).toHaveBeenCalledWith('turn on')
  })

  it('settles with the words heard when stop never gets an answer, and closes the microphone the recognizer may hold', async () => {
    vi.useFakeTimers()
    const fake = fakePlugin()
    const session = await startNative(fake.plugin, { onDevice: true })
    fake.partial('almost there')
    session.stop()
    expect(fake.plugin.cancel).not.toHaveBeenCalled()
    vi.advanceTimersByTime(STOP_GRACE_MS)
    await expect(session.done).resolves.toBe('almost there')
    // The recorder goes now, so no recognition may still listen: one Done caught starting late is cancelled.
    expect(fake.plugin.cancel).toHaveBeenCalledTimes(1)
  })

  it('turns an error after partial results into a failure the composer can fall back from', async () => {
    const fake = fakePlugin()
    const session = await startNative(fake.plugin, { onDevice: true })
    fake.partial('hel')
    fake.settle.reject(Object.assign(new Error('Speech recognition is unavailable'), { code: 'unavailable' }))
    await expect(session.done).rejects.toMatchObject({ code: 'unavailable' })
  })

  it('cancels at once and drops anything the recognizer sends later', async () => {
    const fake = fakePlugin()
    const session = await startNative(fake.plugin, { onDevice: true })
    fake.partial('secret')
    session.cancel()
    fake.settle.resolve({ text: 'secret words' })
    await expect(session.done).resolves.toBe('')
    expect(fake.plugin.cancel).toHaveBeenCalled()
  })

  it('says it is listening only once the microphone opens, never while the permission prompt is up or after a denial', async () => {
    const fake = fakePlugin()
    const session = await startNative(fake.plugin, { onDevice: true })
    let open = false
    void session.listening!.then(() => { open = true })
    await Promise.resolve()
    expect(open).toBe(false)
    fake.listening()
    await session.listening
    expect(open).toBe(true)

    const denied = fakePlugin()
    const refused = await startNative(denied.plugin, { onDevice: true })
    let opened = false
    void refused.listening!.then(() => { opened = true })
    denied.settle.reject(Object.assign(new Error('denied'), { code: 'denied' }))
    await expect(refused.done).rejects.toMatchObject({ code: 'denied' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(opened).toBe(false)
  })

  it('gives the microphone level for the recording wave, quiet once the recognizer stops sending it', async () => {
    vi.useFakeTimers()
    try {
      const fake = fakePlugin()
      const session = await startNative(fake.plugin, { onDevice: true })
      expect(session.levels!()).toEqual([0])
      fake.level(0.6)
      expect(session.levels!()).toEqual([0.6])
      fake.level(3)
      expect(session.levels!()).toEqual([1])
      vi.advanceTimersByTime(1000)
      expect(session.levels!()).toEqual([0])
      session.cancel()
      await session.done
      // The listener goes with the recognition.
      fake.level(0.5)
      expect(session.levels!()).toEqual([0])
    } finally {
      vi.useRealTimers()
    }
  })

  it('dictates without the level when its listener cannot be added, and leaves no listener behind when a needed one fails', async () => {
    const fake = fakePlugin()
    const add = fake.plugin.addListener.getMockImplementation()!
    fake.plugin.addListener.mockImplementation(async (event, listener) => {
      if (event === 'level') throw new Error('No such event')
      return add(event, listener)
    })
    const onPartial = vi.fn()
    const session = await startNative(fake.plugin, { onDevice: true, onPartial })
    expect(fake.plugin.start).toHaveBeenCalled()
    fake.partial('still here')
    expect(onPartial).toHaveBeenCalledWith('still here')
    expect(session.levels!()).toEqual([0])

    const broken = fakePlugin()
    const removed = vi.fn(async () => undefined)
    broken.plugin.addListener.mockImplementation(async (event) => {
      if (event === 'partial') throw new Error('Bridge gone')
      return { remove: removed }
    })
    await expect(startNative(broken.plugin, { onDevice: true })).rejects.toThrow('Bridge gone')
    expect(removed).toHaveBeenCalledTimes(1)
    expect(broken.plugin.start).not.toHaveBeenCalled()
  })

  it('listens on through a pause: the recognizer starts again and Done gives all the words', async () => {
    const fake = fakePlugin()
    const onPartial = vi.fn()
    const session = await startNative(fake.plugin, { onDevice: true, onPartial })
    fake.partial('write a note')
    // Android's recognizer ends its recognition at the pause, with that stretch's words.
    fake.settle.resolve({ text: 'Write a note' })
    await vi.waitFor(() => expect(fake.plugin.start).toHaveBeenCalledTimes(2))
    fake.partial('about the garden')
    expect(onPartial).toHaveBeenLastCalledWith('Write a note about the garden')
    // A wait with no speech ends the next one with no_speech: dictation still listens on.
    fake.settle.reject(Object.assign(new Error('No speech'), { code: 'no_speech' }))
    await vi.waitFor(() => expect(fake.plugin.start).toHaveBeenCalledTimes(3))
    let settled = false
    void session.done.then(() => { settled = true })
    await Promise.resolve()
    expect(settled).toBe(false)
    fake.partial('today')
    session.stop()
    fake.settle.resolve({ text: 'today.' })
    await expect(session.done).resolves.toBe('Write a note about the garden today.')
    expect(fake.plugin.start).toHaveBeenCalledTimes(3)
  })

  it('keeps the words of earlier stretches when a later one fails, and gives up on a recognizer that ends at once', async () => {
    const fake = fakePlugin()
    const session = await startNative(fake.plugin, { onDevice: true })
    fake.settle.resolve({ text: 'First part' })
    await vi.waitFor(() => expect(fake.plugin.start).toHaveBeenCalledTimes(2))
    fake.settle.reject(Object.assign(new Error('Speech recognition is unavailable'), { code: 'unavailable' }))
    await expect(session.done).resolves.toBe('First part')

    // Three ends in a row with nothing heard, each at once: the recognizer is not listening, so dictation settles.
    const broken = fakePlugin()
    const nothing = await startNative(broken.plugin, { onDevice: true })
    for (let tries = 1; tries <= 3; tries += 1) {
      await vi.waitFor(() => expect(broken.plugin.start).toHaveBeenCalledTimes(tries))
      broken.settle.reject(Object.assign(new Error('No speech'), { code: 'no_speech' }))
    }
    await expect(nothing.done).rejects.toMatchObject({ code: 'no_speech' })
    expect(broken.plugin.start).toHaveBeenCalledTimes(3)
  })

  it('stops listening once no new words came for minutes, however far apart the empty endings are', async () => {
    vi.useFakeTimers()
    const fake = fakePlugin()
    const session = await startNative(fake.plugin, { onDevice: true })
    let settled = false
    void session.done.then(() => { settled = true }, () => { settled = true })
    fake.partial('a note')
    fake.settle.resolve({ text: 'A note' })
    await vi.advanceTimersByTimeAsync(0)
    // Each recognition after it hears nothing and ends 10 seconds later, as Android's does.
    let endings = 0
    while (!settled && endings < 40) {
      await vi.advanceTimersByTimeAsync(10_000)
      fake.settle.reject(Object.assign(new Error('No speech'), { code: 'no_speech' }))
      await vi.advanceTimersByTimeAsync(0)
      endings += 1
    }
    expect(settled).toBe(true)
    expect(endings).toBe(SILENCE_LIMIT_MS / 10_000)
    await expect(session.done).resolves.toBe('A note')
    const starts = fake.plugin.start.mock.calls.length
    await vi.advanceTimersByTimeAsync(60_000)
    expect(fake.plugin.start).toHaveBeenCalledTimes(starts)
  })

  it('counts a final result that came without partials as words heard', async () => {
    const fake = fakePlugin()
    const onPartial = vi.fn()
    const session = await startNative(fake.plugin, { onDevice: true, onPartial })
    fake.settle.resolve({ text: 'Write a note' })
    await vi.waitFor(() => expect(fake.plugin.start).toHaveBeenCalledTimes(2))
    expect(onPartial).toHaveBeenLastCalledWith('Write a note')
    // A final that only changes how the words heard look shows too.
    fake.partial('about the garden')
    fake.settle.resolve({ text: 'about the garden.' })
    await vi.waitFor(() => expect(fake.plugin.start).toHaveBeenCalledTimes(3))
    expect(onPartial).toHaveBeenLastCalledWith('Write a note about the garden.')
    session.cancel()
  })

  it('marks each next recognition as a restart, and ends without the words when the plugin refuses one after the app paused', async () => {
    const fake = fakePlugin()
    const session = await startNative(fake.plugin, { onDevice: true })
    expect(fake.plugin.start).toHaveBeenLastCalledWith(expect.not.objectContaining({ restart: true }))
    fake.partial('first words')
    fake.settle.resolve({ text: 'First words' })
    await vi.waitFor(() => expect(fake.plugin.start).toHaveBeenCalledTimes(2))
    expect(fake.plugin.start).toHaveBeenLastCalledWith(expect.objectContaining({ restart: true }))
    // The app paused between the two: the plugin answers the restart as cancelled rather than open the microphone.
    fake.settle.resolve({ text: '', cancelled: true })
    await expect(session.done).resolves.toBe('')
    expect(fake.plugin.start).toHaveBeenCalledTimes(2)
  })

  it('ends on an error other than a pause, keeping the segments finished before it and starting nothing more', async () => {
    const fake = fakePlugin()
    const session = await startNative(fake.plugin, { onDevice: true })
    fake.partial('Book a table for two')
    fake.partial('Book a table for two at eight')
    // The network goes after a segment: the plugin rejects with that finished segment as the error's text.
    fake.settle.reject(Object.assign(new Error('unavailable'), { code: 'unavailable', data: { text: 'Book a table for two' } }))
    await expect(session.done).resolves.toBe('Book a table for two')
    expect(fake.plugin.start).toHaveBeenCalledTimes(1)
  })

  it('cancels while the permission prompt is still open', async () => {
    const fake = fakePlugin()
    const session = await startNative(fake.plugin, { onDevice: true })
    session.cancel()
    await expect(session.done).resolves.toBe('')
    // The person allows the permission later: the late start result is ignored.
    fake.settle.resolve({ text: 'late' })
    await expect(session.done).resolves.toBe('')
  })
})

describe('where dictation turns speech into text', () => {
  const speech = {} as ComputerSpeech
  const recognizer = (onDevice: boolean, online: boolean) => ({ onDevice, online, start: vi.fn() })
  it('prefers the computer model, then the phone on its own, and an online service last', () => {
    expect(dictationPath(recognizer(true, true), speech)).toBe('computer')
    expect(dictationPath(recognizer(true, true), undefined)).toBe('onDevice')
    expect(dictationPath(recognizer(false, true), speech)).toBe('computer')
    expect(dictationPath(recognizer(false, true), undefined)).toBe('online')
    expect(dictationPath(null, speech)).toBe('computer')
    expect(dictationPath(null, undefined)).toBe('none')
  })

  it('maps recognizer errors', () => {
    expect(webSpeechError('not-allowed').code).toBe('denied')
    expect(webSpeechError('no-speech').code).toBe('no_speech')
    expect(webSpeechError('network').code).toBe('unavailable')
    expect(webSpeechError('weird').code).toBe('failed')
    expect(nativeError({ code: 'denied' }).code).toBe('denied')
    expect(nativeError({ code: 'busy' }).code).toBe('unavailable')
    expect(nativeError(new Error('x')).code).toBe('failed')
  })
})
