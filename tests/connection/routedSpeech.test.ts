import { describe, expect, it, vi } from 'vitest'
import { NetError } from '../../src/net/errors'
import { RoutedSpeech, resetSpeechRouting, routeSpeech } from '../../src/connection/routedSpeech'
import { setSpeechComputer } from '../../src/ui/lib/voicePrefs'
import { LeafComputerSpeech, SpeechError, type ComputerSpeech, type SentWords, type SpeechRecording, type RecordingOptions } from '../../src/connection/speech'
import { speechComputerIn } from '../../src/ui/hooks/connection'
import { LinkDownError, type Computer } from '../../src/connection/types'

function fakeSpeech(name: string, fail?: () => unknown) {
  const uploads: Uint8Array[][] = []
  const speech = {
    options: vi.fn(async (kind) => {
      if (fail) throw fail()
      return { kind, selection: null, voice: name, providers: [], local: [] }
    }),
    choose: vi.fn(async () => ({ source: 'local' as const, modelId: name, label: name })),
    download: vi.fn(async () => ({ status: 'downloaded' as const })),
    speak: vi.fn(async (_text: string, options: { onClip: (clip: { index: number; bytes: Uint8Array; mimeType: string; rate: number }) => void }) => {
      if (fail) throw fail()
      options.onClip({ index: 0, bytes: new Uint8Array([1]), mimeType: name, rate: 1 })
    }),
    startRecording: vi.fn((_mimeType: string, _onWords: (words: SentWords) => void, _options?: RecordingOptions): SpeechRecording => {
      const parts: Uint8Array[] = []
      uploads.push(parts)
      return {
        add: (bytes) => { parts.push(bytes) },
        get bytes() { return parts.reduce((sum, part) => sum + part.length, 0) },
        finish: async () => {
          if (fail) throw fail()
          return `${name}:${parts.reduce((sum, part) => sum + part.length, 0)}`
        },
        cancel: vi.fn(),
      }
    }),
    warm: vi.fn(),
    recheck: vi.fn(async () => undefined),
  } satisfies ComputerSpeech
  return Object.assign(speech, { uploads })
}

describe('speech on the computer picked in Settings', () => {
  it('uses the thread\'s computer when none is picked or the picked one is the thread\'s', () => {
    const a = fakeSpeech('A')
    const open = vi.fn()
    expect(routeSpeech(a, 'node-a', null, open)).toBe(a)
    expect(routeSpeech(a, 'node-a', 'node-a', open)).toBe(a)
    expect(open).not.toHaveBeenCalled()
  })

  it('sends dictation, read aloud and options to the picked computer while a thread on another is open', async () => {
    const a = fakeSpeech('A')
    const b = fakeSpeech('B')
    const open = vi.fn(async () => b)
    const speech = routeSpeech(a, 'node-a', 'node-b', open)!
    // Screens of one thread share it, so the model chooser recognises it.
    expect(routeSpeech(a, 'node-a', 'node-b', open)).toBe(speech)

    expect((await speech.options('dictation')).voice).toBe('B')
    const clips: string[] = []
    await speech.speak('hi', { onClip: (clip) => clips.push(clip.mimeType) })
    expect(clips).toEqual(['B'])
    const upload = speech.startRecording('audio/webm', () => undefined)
    upload.add(new Uint8Array(3))
    expect(await upload.finish()).toBe('B:3')
    expect(open).toHaveBeenCalledWith('node-b')
    expect(a.options).not.toHaveBeenCalled()
    expect(a.speak).not.toHaveBeenCalled()
    expect(a.startRecording).not.toHaveBeenCalled()
  })

  describe('voice chat\'s waiting sound', () => {
    const withCues = (speech: ReturnType<typeof fakeSpeech>, processingCues: boolean | undefined | Error) => {
      const options = speech.options.getMockImplementation()!
      speech.options.mockImplementation(async (kind) => {
        const value = await options(kind)
        if (kind !== 'readAloud') return value
        if (processingCues instanceof Error) throw processingCues
        return processingCues === undefined ? value : { ...value, processingCues }
      })
      return speech
    }

    it('is asked of the thread\'s computer apart, and the options stay the speaking computer\'s own', async () => {
      const thread = withCues(fakeSpeech('A'), false)
      const picked = withCues(fakeSpeech('B'), true)
      const speech = new RoutedSpeech({ preferred: async () => picked, fallback: thread })
      expect(await speech.options('readAloud')).toMatchObject({ voice: 'B', processingCues: true })
      expect(thread.options).not.toHaveBeenCalled()
      expect(await speech.threadProcessingCues()).toBe(false)
      expect(thread.options).toHaveBeenCalledTimes(1)
    })

    it('is unsaid when the thread\'s computer does not say or cannot be asked, and there is none to ask without it', async () => {
      for (const said of [undefined, new NetError('peer_offline')]) {
        const thread = withCues(fakeSpeech('A'), said)
        expect(await new RoutedSpeech({ preferred: async () => fakeSpeech('B'), fallback: thread }).threadProcessingCues()).toBeUndefined()
      }
      expect(new RoutedSpeech({ preferred: async () => fakeSpeech('B') }).threadProcessingCues()).toBeUndefined()
    })

    it('asks the thread\'s computer once when speech falls back to it, so both agree whether its answer came or failed', async () => {
      const offline = () => Promise.reject(new NetError('peer_offline'))
      // Its answer: the switch for both.
      const thread = withCues(fakeSpeech('A'), false)
      const speech = new RoutedSpeech({ preferred: offline, fallback: thread })
      const cues = speech.threadProcessingCues()
      expect(await speech.options('readAloud')).toMatchObject({ voice: 'A', processingCues: false })
      expect(await cues).toBe(false)
      expect(thread.options).toHaveBeenCalledTimes(1)
      // Its failure: for both, and the next ask goes to it anew.
      const failing = withCues(fakeSpeech('A'), new NetError('disconnected'))
      const failed = new RoutedSpeech({ preferred: offline, fallback: failing })
      const unsaid = failed.threadProcessingCues()
      await expect(failed.options('readAloud')).rejects.toThrow()
      expect(await unsaid).toBeUndefined()
      expect(failing.options).toHaveBeenCalledTimes(1)
      failing.options.mockImplementation(async (kind) => ({ kind, selection: null, voice: 'A', providers: [], local: [], processingCues: false }))
      expect(await failed.options('readAloud')).toMatchObject({ processingCues: false })
      expect(failing.options).toHaveBeenCalledTimes(2)
    })

    it('shares no answer older than the wait for the picked computer, nor one already used', async () => {
      let now = 0
      const thread = withCues(fakeSpeech('A'), false)
      const speech = new RoutedSpeech({ preferred: () => Promise.reject(new NetError('peer_offline')), fallback: thread, connectMs: 1000, skipMs: 0, now: () => now })
      await speech.threadProcessingCues()
      now = 3001
      await speech.options('readAloud')
      expect(thread.options).toHaveBeenCalledTimes(2)
      await speech.threadProcessingCues()
      await speech.options('readAloud')
      await speech.options('readAloud')
      expect(thread.options).toHaveBeenCalledTimes(4)
    })

    it('holds up no options while the thread\'s computer is slow to say', async () => {
      const thread = fakeSpeech('A')
      thread.options.mockImplementation(() => new Promise(() => undefined))
      const speech = new RoutedSpeech({ preferred: async () => withCues(fakeSpeech('B'), true), fallback: thread })
      void speech.threadProcessingCues()
      expect(await speech.options('readAloud')).toMatchObject({ voice: 'B' })
    })
  })

  it('warms the computer that serves speech now: the picked one, or the thread\'s when the picked one is offline', async () => {
    const a = fakeSpeech('A')
    const b = fakeSpeech('B')
    new RoutedSpeech({ preferred: async () => b, fallback: a }).warm()
    await vi.waitFor(() => expect(b.warm).toHaveBeenCalledTimes(1))
    expect(a.warm).not.toHaveBeenCalled()

    new RoutedSpeech({ preferred: () => Promise.reject(new NetError('peer_offline')), fallback: a }).warm()
    await vi.waitFor(() => expect(a.warm).toHaveBeenCalledTimes(1))
    // With no computer to reach at all, it does nothing and nothing throws.
    new RoutedSpeech({ preferred: () => Promise.reject(new NetError('peer_offline')) }).warm()
  })

  it('warms dictation only on the computer whose dictation options were read, never on one it falls back to', async () => {
    const a = fakeSpeech('A')
    const b = fakeSpeech('B')
    let picked: Promise<ComputerSpeech> = Promise.resolve(a)
    const speech = new RoutedSpeech({ preferred: () => picked, fallback: b })
    // Before any options, no computer has said anything.
    speech.warm()
    await vi.waitFor(() => expect(a.warm).toHaveBeenCalledTimes(1))
    expect(a.warm).toHaveBeenLastCalledWith({ dictation: false })
    await speech.options('dictation')
    speech.warm()
    await vi.waitFor(() => expect(a.warm).toHaveBeenCalledTimes(2))
    expect(a.warm).toHaveBeenLastCalledWith({ dictation: true })
    // A cannot be reached by the time it warms: B serves, and B said nothing about warming safely.
    picked = Promise.reject(new NetError('peer_offline'))
    speech.warm()
    await vi.waitFor(() => expect(b.warm).toHaveBeenCalledTimes(1))
    expect(b.warm).toHaveBeenLastCalledWith({ dictation: false })
  })

  it('sends no warm-up when the one who asked is gone by the time the computer is found', async () => {
    const a = fakeSpeech('A')
    let found!: (speech: ComputerSpeech) => void
    const speech = new RoutedSpeech({ preferred: () => new Promise((resolve) => { found = resolve }), fallback: a })
    let open = true
    speech.warm({ current: () => open })
    open = false
    found(a)
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(a.warm).not.toHaveBeenCalled()
  })

  it('rechecks the computer that serves speech now without moving the chooser to it', async () => {
    const a = fakeSpeech('A')
    const b = fakeSpeech('B')
    let picked: Promise<ComputerSpeech> = Promise.resolve(a)
    const speech = new RoutedSpeech({ preferred: () => picked, fallback: b })
    // The chooser shows A's models.
    await speech.options('dictation')
    // A goes away, and voice chat rechecks after a reconnect: B serves, yet a choice made now still goes to A.
    picked = Promise.reject(new NetError('peer_offline'))
    await speech.recheck()
    expect(b.recheck).toHaveBeenCalledTimes(1)
    expect(b.options).not.toHaveBeenCalled()
    await speech.choose('dictation', { source: 'local', modelId: 'm' })
    expect(a.choose).toHaveBeenCalledTimes(1)
    expect(b.choose).not.toHaveBeenCalled()
  })

  it('falls back to the thread\'s computer when the picked one is offline', async () => {
    const a = fakeSpeech('A')
    const speech = new RoutedSpeech({ preferred: () => Promise.reject(new NetError('peer_offline')), fallback: a })
    expect((await speech.options('readAloud')).voice).toBe('A')
    const words: SentWords[] = []
    const upload = speech.startRecording('audio/webm', (heard) => words.push(heard))
    upload.add(new Uint8Array(5))
    // At once, not only when the recording ends: the words come while the person speaks.
    await vi.waitFor(() => expect(a.uploads).toHaveLength(1))
    a.startRecording.mock.calls[0]![1]({ settled: 'Hello', open: '' })
    expect(words).toEqual([{ settled: 'Hello', open: '' }])
    expect(await upload.finish()).toBe('A:5')
  })

  it('falls back when the picked computer does not answer in time', async () => {
    vi.useFakeTimers()
    try {
      const a = fakeSpeech('A')
      const speech = new RoutedSpeech({ preferred: () => new Promise(() => undefined), fallback: a, connectMs: 1000 })
      const options = speech.options('dictation')
      await vi.advanceTimersByTimeAsync(1000)
      expect((await options).voice).toBe('A')
    } finally {
      vi.useRealTimers()
    }
  })

  it('falls back when speech is off on the picked computer, sending the whole recording again', async () => {
    const a = fakeSpeech('A')
    const b = fakeSpeech('B', () => new SpeechError('unavailable', 'Speech is off.'))
    const speech = new RoutedSpeech({ preferred: async () => b, fallback: a })
    const upload = speech.startRecording('audio/webm', () => undefined)
    upload.add(new Uint8Array(2))
    await Promise.resolve()
    upload.add(new Uint8Array(4))
    expect(await upload.finish()).toBe('A:6')
    expect(b.uploads[0]!.length).toBe(2)
    const clips: string[] = []
    await speech.speak('hi', { onClip: (clip) => clips.push(clip.mimeType) })
    expect(clips).toEqual(['A'])
  })

  it('asks each computer a voice chat recording goes to to mark it, leaving each to decide by its own options', async () => {
    const a = fakeSpeech('A')
    const b = fakeSpeech('B', () => new SpeechError('unavailable', 'Speech is off.'))
    const speech = new RoutedSpeech({ preferred: async () => b, fallback: a })
    const voice = speech.startRecording('audio/webm', () => undefined, { voice: true })
    voice.add(new Uint8Array(2))
    expect(await voice.finish()).toBe('A:2')
    expect(b.startRecording.mock.calls[0]![2]).toEqual({ voice: true })
    expect(a.startRecording.mock.calls[0]![2]).toEqual({ voice: true })
    // A dictation recording asks for nothing, on either.
    const dictation = speech.startRecording('audio/webm', () => undefined)
    dictation.add(new Uint8Array(2))
    await dictation.finish()
    expect(a.startRecording.mock.calls.at(-1)![2]).toEqual({})
  })

  it('marks a recording on the computer that takes it, and not when it falls back to an older one', async () => {
    const leaf = (takesVoice: boolean, listen: () => unknown) => {
      const listens: Array<Record<string, unknown>> = []
      const speech = new LeafComputerSpeech(async (method, params) => {
        if (method === 'speech.options') return { ok: true, selection: null, providers: [], local: [], ...(takesVoice ? { takesVoice } : {}) }
        if (method === 'speech.upload') return { ok: true, bytes: 2 }
        listens.push(params as Record<string, unknown>)
        return listen()
      }, () => 'link')
      return Object.assign(speech, { listens })
    }
    const newer = leaf(true, () => ({ ok: false, code: 'unavailable', error: 'Speech is off.' }))
    const older = leaf(false, () => ({ ok: true, text: 'Heard.' }))
    // Both computers' dictation options were read: the newer says it takes the mark, the older does not.
    await newer.options('dictation')
    await older.options('dictation')
    const speech = new RoutedSpeech({ preferred: async () => newer, fallback: older })
    const recording = speech.startRecording('audio/webm', () => undefined, { voice: true })
    recording.add(new Uint8Array(2))
    expect(await recording.finish()).toBe('Heard.')
    expect(newer.listens.map((params) => params.voice)).toEqual([true])
    expect(older.listens.map((params) => params.voice)).toEqual([undefined])
  })

  it('sends nothing to the thread’s computer after a final no from the picked one, also on Retry', async () => {
    const a = fakeSpeech('A')
    // Even with a code that would otherwise send it to the thread's computer.
    const b = fakeSpeech('B', () => new SpeechError('unavailable', 'This recording was stopped, because whose device this is has changed. Say it again.', true))
    const speech = new RoutedSpeech({ preferred: async () => b, fallback: a })
    const recording = speech.startRecording('audio/webm', () => undefined)
    recording.add(new Uint8Array(2))
    await expect(recording.finish()).rejects.toMatchObject({ stopped: true })
    await expect(recording.finish()).rejects.toMatchObject({ stopped: true })
    expect(a.startRecording).not.toHaveBeenCalled()
    expect(b.startRecording).toHaveBeenCalledTimes(1)
  })

  it('still falls back when the picked computer refused this phone from the first call', async () => {
    const a = fakeSpeech('A')
    const b = fakeSpeech('B', () => new NetError('forbidden', undefined, { reason: 'read_only' }))
    const speech = new RoutedSpeech({ preferred: async () => b, fallback: a })
    const recording = speech.startRecording('audio/webm', () => undefined)
    recording.add(new Uint8Array(2))
    expect(await recording.finish()).toBe('A:2')
  })

  it('sends nothing to the thread’s computer when the picked one took sound and then shut this phone out, also on Retry', async () => {
    let denied = false
    const sentTo: string[] = []
    const picked = new LeafComputerSpeech(async (method, params) => {
      sentTo.push(`picked:${method}`)
      if (denied) throw new NetError('forbidden')
      if (method === 'speech.upload') return { ok: true, bytes: (params as { at: number }).at + 1 }
      return new Promise(() => undefined)
    })
    const thread = fakeSpeech('A')
    const speech = new RoutedSpeech({ preferred: async () => picked, fallback: thread })
    const recording = speech.startRecording('audio/webm', () => undefined)
    recording.add(new Uint8Array(1))
    await vi.waitFor(() => expect(sentTo).toContain('picked:speech.upload'))
    denied = true
    recording.add(new Uint8Array(1))
    await expect(recording.finish()).rejects.toMatchObject({ stopped: true })
    await expect(recording.finish()).rejects.toMatchObject({ stopped: true })
    expect(thread.startRecording).not.toHaveBeenCalled()
  })

  it('sends nothing to the thread’s computer when sound went to the picked one, its answer was lost, and then it shut the phone out', async () => {
    let step = 0
    const picked = new LeafComputerSpeech(async (method, params) => {
      const data = (params as { data?: string }).data
      if (method === 'speech.upload' && data) {
        step++
        if (step === 1) throw new LinkDownError()
        throw new NetError('access_denied')
      }
      if (method === 'speech.upload') return { ok: true, bytes: 0 }
      return new Promise(() => undefined)
    })
    const thread = fakeSpeech('A')
    const speech = new RoutedSpeech({ preferred: async () => picked, fallback: thread })
    const recording = speech.startRecording('audio/webm', () => undefined)
    recording.add(new Uint8Array(1))
    await expect(recording.finish()).rejects.toMatchObject({ stopped: true })
    expect(thread.startRecording).not.toHaveBeenCalled()
  })

  it('goes by whose the phone was on the thread’s computer as the person began, when it falls back there', async () => {
    const OWNER = { level: 'full' as const, isMe: true }
    let access: { level: 'full'; isMe: boolean } = OWNER
    const sent: string[] = []
    const thread = new LeafComputerSpeech(async (method, params) => {
      if (method === 'speech.upload' && (params as { data?: string }).data) sent.push(method)
      return method === 'speech.upload' ? { ok: true, bytes: 1 } : { ok: true, text: 'never' }
    }, undefined, () => access)
    const picked = fakeSpeech('B', () => new SpeechError('unavailable', 'Speech is off.'))
    const speech = new RoutedSpeech({ preferred: async () => picked, fallback: thread })
    const recording = speech.startRecording('audio/webm', () => undefined)
    // Given to somebody else on the thread's computer before the recording falls back there.
    access = { level: 'full', isMe: false }
    recording.add(new Uint8Array(1))
    await expect(recording.finish()).rejects.toMatchObject({ stopped: true })
    expect(sent).toEqual([])
  })

  it('stops the recording that runs on the thread’s computer once the phone is somebody else’s there, and sends no more', async () => {
    let access: { level: 'full'; isMe: boolean } = { level: 'full', isMe: true }
    const sent: string[] = []
    const thread = new LeafComputerSpeech(async (method, params) => {
      if (method === 'speech.upload' && (params as { data?: string }).data) sent.push(method)
      return method === 'speech.upload' ? { ok: true, bytes: ((params as { at: number }).at) + 1 } : new Promise(() => undefined)
    }, undefined, () => access)
    // The picked computer cannot be reached: the recording goes to the thread's computer from the start.
    const speech = new RoutedSpeech({ preferred: async () => { throw new NetError('peer_offline') }, fallback: thread })
    const recording = speech.startRecording('audio/webm', () => undefined)
    recording.add(new Uint8Array(1))
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    access = { level: 'full', isMe: false }
    recording.add(new Uint8Array(1))
    await expect(recording.finish()).rejects.toMatchObject({ stopped: true })
    expect(sent).toHaveLength(1)
  })

  it('goes by whose the phone was on the picked computer as the person began, also when that computer answers only later', async () => {
    let access: { level: 'full'; isMe: boolean } = { level: 'full', isMe: true }
    const sent: string[] = []
    let open!: (speech: ComputerSpeech) => void
    const picked = new LeafComputerSpeech(async (method, params) => {
      if (method === 'speech.upload' && (params as { data?: string }).data) sent.push(method)
      return method === 'speech.upload' ? { ok: true, bytes: 1 } : { ok: true, text: 'never' }
    }, undefined, () => access)
    const thread = fakeSpeech('A')
    const speech = new RoutedSpeech({ preferred: () => new Promise((resolve) => { open = resolve }), preferredHolder: () => access, fallback: thread, connectMs: 60_000 })
    const recording = speech.startRecording('audio/webm', () => undefined)
    recording.add(new Uint8Array(1))
    // Given to somebody else there before its session opened.
    access = { level: 'full', isMe: false }
    open(picked)
    await expect(recording.finish()).rejects.toMatchObject({ stopped: true })
    expect(sent).toEqual([])
    expect(thread.startRecording).not.toHaveBeenCalled()
  })

  it('sends a recording nowhere else when the picked computer fails to open because it was given to somebody else meanwhile (i325)', async () => {
    let access: { level: 'full'; isMe: boolean; generation?: number } = { level: 'full', isMe: true }
    let fail!: (error: unknown) => void
    const thread = fakeSpeech('A')
    const speech = new RoutedSpeech({ preferred: () => new Promise((_, reject) => { fail = reject }), preferredHolder: () => access, fallback: thread, connectMs: 60_000 })
    const recording = speech.startRecording('audio/webm', () => undefined)
    recording.add(new Uint8Array(12))
    // Its first hello says the phone is a guest's now: the new grant ends the wait for the old session.
    access = { level: 'full', isMe: false, generation: 1 }
    fail(new Error('This computer removed this phone.'))
    await expect(recording.finish()).rejects.toMatchObject({ stopped: true })
    expect(thread.startRecording).not.toHaveBeenCalled()
    // Retry gives the same no: nothing of it goes anywhere.
    await expect(recording.finish()).rejects.toMatchObject({ stopped: true })
    expect(thread.startRecording).not.toHaveBeenCalled()
  })

  it('sends a recording nowhere else when the picked computer\'s link drops mid-recording because it was given to somebody else (i325)', async () => {
    let access: { level: 'full'; isMe: boolean; generation?: number } = { level: 'full', isMe: true }
    let drop!: (error: unknown) => void
    const picked = { startRecording: () => ({ bytes: 0, add: () => undefined, cancel: () => undefined, finish: () => new Promise<string>((_, reject) => { drop = reject }) }) } as unknown as ComputerSpeech
    const thread = fakeSpeech('A')
    const speech = new RoutedSpeech({ preferred: async () => picked, preferredHolder: () => access, fallback: thread })
    const recording = speech.startRecording('audio/webm', () => undefined)
    recording.add(new Uint8Array(12))
    const finished = recording.finish()
    await vi.waitFor(() => expect(drop).toBeTypeOf('function'))
    access = { level: 'full', isMe: false, generation: 1 }
    drop(new NetError('peer_offline'))
    await expect(finished).rejects.toMatchObject({ stopped: true })
    expect(thread.startRecording).not.toHaveBeenCalled()
  })

  it('still sends a recording to the thread\'s computer when the picked one\'s link drops as the same person', async () => {
    const access = { level: 'full' as const, isMe: true }
    let drop!: (error: unknown) => void
    const picked = { startRecording: () => ({ bytes: 0, add: () => undefined, cancel: () => undefined, finish: () => new Promise<string>((_, reject) => { drop = reject }) }) } as unknown as ComputerSpeech
    const thread = fakeSpeech('A')
    const speech = new RoutedSpeech({ preferred: async () => picked, preferredHolder: () => access, fallback: thread })
    const recording = speech.startRecording('audio/webm', () => undefined)
    recording.add(new Uint8Array(12))
    const finished = recording.finish()
    await vi.waitFor(() => expect(drop).toBeTypeOf('function'))
    drop(new NetError('peer_offline'))
    await finished
    expect(thread.startRecording).toHaveBeenCalledTimes(1)
  })

  it('still sends a recording to the thread\'s computer when the picked one fails to open as the same person', async () => {
    const access = { level: 'full' as const, isMe: true }
    let fail!: (error: unknown) => void
    const thread = fakeSpeech('A')
    const speech = new RoutedSpeech({ preferred: () => new Promise((_, reject) => { fail = reject }), preferredHolder: () => access, fallback: thread, connectMs: 60_000 })
    const recording = speech.startRecording('audio/webm', () => undefined)
    recording.add(new Uint8Array(12))
    fail(new Error('The computer is not connected.'))
    await recording.finish()
    expect(thread.startRecording).toHaveBeenCalledTimes(1)
  })

  it('tries a cancelled recording again on the same computer under its name, when the person taps Retry', async () => {
    const uploads = new Set<string>()
    const picked = new LeafComputerSpeech(async (method, params) => {
      uploads.add((params as { upload: string }).upload)
      return method === 'speech.upload' ? { ok: true, bytes: ((params as { at: number }).at) + 1 } : { ok: true, text: 'Heard.' }
    })
    const speech = new RoutedSpeech({ preferred: async () => picked, fallback: fakeSpeech('A') })
    const recording = speech.startRecording('audio/webm', () => undefined)
    recording.add(new Uint8Array(1))
    await vi.waitFor(() => expect(uploads.size).toBe(1))
    recording.cancel()
    expect(await recording.finish()).toBe('Heard.')
    expect(uploads.size).toBe(1)
  })

  it('tries again on Retry after a cancel while the picked computer was still being reached', async () => {
    const picked = fakeSpeech('B')
    let first = true
    const speech = new RoutedSpeech({ preferred: () => (first ? (first = false, new Promise<ComputerSpeech>(() => undefined)) : Promise.resolve(picked)), fallback: fakeSpeech('A'), connectMs: 60_000 })
    const recording = speech.startRecording('audio/webm', () => undefined)
    recording.add(new Uint8Array(2))
    recording.cancel()
    // Retry at once: the cancelled attempt's end must not spoil this one.
    expect(await recording.finish()).toBe('B:2')
  })

  it('skips the failed computer for a while, then tries it again', async () => {
    let now = 0
    const a = fakeSpeech('A')
    const preferred = vi.fn(() => Promise.reject(new NetError('route_unreachable')))
    const speech = new RoutedSpeech({ preferred, fallback: a, skipMs: 100, now: () => now })
    await speech.options('dictation')
    await speech.options('dictation')
    expect(preferred).toHaveBeenCalledTimes(1)
    now = 200
    await speech.options('dictation')
    expect(preferred).toHaveBeenCalledTimes(2)
  })

  it('does not try twice when the picked computer is the thread\'s and it fails', async () => {
    const a = fakeSpeech('A', () => new SpeechError('unavailable', 'Speech is off.'))
    const speech = new RoutedSpeech({ preferred: async () => a, fallback: a })
    await expect(speech.options('dictation')).rejects.toThrow('Speech is off.')
    expect(a.options).toHaveBeenCalledTimes(1)
    const upload = speech.startRecording('audio/webm', () => undefined)
    upload.add(new Uint8Array(1))
    await expect(upload.finish()).rejects.toThrow('Speech is off.')
    expect(a.startRecording).toHaveBeenCalledTimes(1)
  })

  it('keeps other refusals from the picked computer, and does not repeat clips already played', async () => {
    const a = fakeSpeech('A')
    const b = fakeSpeech('B', () => new SpeechError('no_model', 'Pick a model.'))
    const speech = new RoutedSpeech({ preferred: async () => b, fallback: a })
    await expect(speech.options('dictation')).rejects.toThrow('Pick a model.')
    expect(a.options).not.toHaveBeenCalled()

    const partial = fakeSpeech('B')
    partial.speak.mockImplementation(async (_text, options) => {
      options.onClip({ index: 0, bytes: new Uint8Array([1]), mimeType: 'B', rate: 1 })
      throw new NetError('peer_offline')
    })
    const reading = new RoutedSpeech({ preferred: async () => partial, fallback: a })
    await expect(reading.speak('hi', { onClip: () => undefined })).rejects.toThrow()
    expect(a.speak).not.toHaveBeenCalled()
  })

  it('treats a removed computer as no choice', () => {
    const computers: Computer[] = [{ nodeId: 'node-a', name: 'A', kind: 'computer', online: true, enrolled: true }]
    expect(speechComputerIn('node-a', computers)).toBe('node-a')
    expect(speechComputerIn('node-b', computers)).toBeNull()
    // Before the list arrives, the choice stands; a failed open still falls back.
    expect(speechComputerIn('node-b', undefined)).toBe('node-b')
  })

  it('does not make the skip window longer while requests skip the picked computer', async () => {
    let now = 0
    const a = fakeSpeech('A')
    const preferred = vi.fn(() => Promise.reject(new NetError('peer_offline')))
    const speech = new RoutedSpeech({ preferred, fallback: a, skipMs: 100, now: () => now })
    await speech.options('dictation')
    for (const at of [50, 90, 99]) {
      now = at
      await speech.options('dictation')
    }
    expect(preferred).toHaveBeenCalledTimes(1)
    now = 100
    await speech.options('dictation')
    expect(preferred).toHaveBeenCalledTimes(2)
  })

  it('tries the picked computer again at once after the choice in Settings changes', async () => {
    const a = fakeSpeech('A')
    const preferred = vi.fn(() => Promise.reject(new NetError('peer_offline')))
    const speech = new RoutedSpeech({ preferred, fallback: a, now: () => 0 })
    await speech.options('dictation')
    await speech.options('dictation')
    expect(preferred).toHaveBeenCalledTimes(1)
    setSpeechComputer(null)
    await speech.options('dictation')
    expect(preferred).toHaveBeenCalledTimes(2)
    resetSpeechRouting()
  })

  it('sends nothing to either computer when cancelled while waiting for the picked one', async () => {
    const a = fakeSpeech('A')
    const b = fakeSpeech('B')
    let open!: (speech: ComputerSpeech) => void
    const speech = new RoutedSpeech({ preferred: () => new Promise((resolve) => { open = resolve }), fallback: a, connectMs: 8000 })

    const reading = new AbortController()
    const spoken = speech.speak('hi', { onClip: () => undefined, signal: reading.signal })
    const upload = speech.startRecording('audio/webm', () => undefined)
    upload.add(new Uint8Array(3))
    const transcribed = upload.finish()
    reading.abort()
    upload.cancel()
    await expect(spoken).rejects.toThrow('cancelled')
    await expect(transcribed).rejects.toThrow('cancelled')
    open(b)
    await new Promise((resolve) => setTimeout(resolve, 0))
    for (const fake of [a, b]) {
      expect(fake.speak).not.toHaveBeenCalled()
      expect(fake.startRecording).not.toHaveBeenCalled()
    }
  })

  it('sends nothing for a request cancelled before it starts', async () => {
    const a = fakeSpeech('A')
    const b = fakeSpeech('B')
    const speech = new RoutedSpeech({ preferred: async () => b, fallback: a })
    const signal = AbortSignal.abort()
    await expect(speech.speak('hi', { onClip: () => undefined, signal })).rejects.toThrow()
    await expect(speech.download('dictation', 'm', { signal })).rejects.toThrow()
    expect(a.speak).not.toHaveBeenCalled()
    expect(b.speak).not.toHaveBeenCalled()
    expect(a.download).not.toHaveBeenCalled()
    expect(b.download).not.toHaveBeenCalled()
  })

  it('keeps the model chooser on the computer that listed the models', async () => {
    const a = fakeSpeech('A')
    const b = fakeSpeech('B')
    const speech = new RoutedSpeech({ preferred: async () => b, fallback: a })
    expect((await speech.options('dictation')).voice).toBe('B')
    // B drops after listing: its model ids go to B, never to A.
    b.choose.mockRejectedValueOnce(new NetError('peer_offline'))
    await expect(speech.choose('dictation', { source: 'local', modelId: 'b-model' })).rejects.toThrow()
    expect(a.choose).not.toHaveBeenCalled()
    await speech.download('dictation', 'b-model')
    expect(b.download).toHaveBeenCalled()
    expect(a.download).not.toHaveBeenCalled()
  })

  it('keeps the chooser and the retried recording on the computer the recording waits on', async () => {
    const a = fakeSpeech('A')
    const b = fakeSpeech('B', () => new SpeechError('unavailable', 'Speech is off.'))
    let needsModel = true
    const plain = a.startRecording.getMockImplementation()!
    a.startRecording.mockImplementation((...args) => {
      const inner = plain(...args)
      return { add: inner.add, get bytes() { return inner.bytes }, cancel: inner.cancel, finish: async () => {
        if (needsModel) throw new SpeechError('no_model', 'Pick a model.')
        return inner.finish()
      } }
    })
    let now = 0
    const speech = new RoutedSpeech({ preferred: async () => b, fallback: a, skipMs: 10, now: () => now })
    const recording = speech.startRecording('audio/webm', () => undefined)
    recording.add(new Uint8Array(2))
    await expect(recording.finish()).rejects.toThrow('Pick a model.')
    // B would be tried again now, but the chooser stays on A, where the recording waits.
    now = 100
    b.options.mockClear()
    expect((await speech.options('dictation')).voice).toBe('A')
    await speech.choose('dictation', { source: 'local', modelId: 'a-model' })
    expect(b.options).not.toHaveBeenCalled()
    expect(b.choose).not.toHaveBeenCalled()
    needsModel = false
    expect(await recording.finish()).toBe('A:2')
  })

  it('keeps each speech kind\'s model list on the computer that sent it', async () => {
    const a = fakeSpeech('A')
    const b = fakeSpeech('B')
    b.options.mockImplementation(async (kind) => {
      if (kind === 'readAloud') throw new SpeechError('unavailable', 'Off.')
      return { kind, selection: null, voice: 'B', providers: [], local: [] }
    })
    const speech = new RoutedSpeech({ preferred: async () => b, fallback: a, skipMs: 0 })
    await Promise.all([speech.options('dictation'), speech.options('readAloud')])
    await speech.choose('dictation', { source: 'local', modelId: 'b-model' })
    await speech.choose('readAloud', { source: 'local', modelId: 'a-voice' })
    expect(b.choose).toHaveBeenCalledWith('dictation', expect.anything())
    expect(a.choose).toHaveBeenCalledWith('readAloud', expect.anything())
  })

  it('skips a computer that failed after playing clips, without reading again elsewhere', async () => {
    const a = fakeSpeech('A')
    const b = fakeSpeech('B')
    b.speak.mockImplementation(async (_text, options) => {
      options.onClip({ index: 0, bytes: new Uint8Array([1]), mimeType: 'B', rate: 1 })
      throw new NetError('peer_offline')
    })
    const preferred = vi.fn(async () => b)
    const speech = new RoutedSpeech({ preferred, fallback: a, now: () => 0 })
    await expect(speech.speak('hi', { onClip: () => undefined })).rejects.toThrow()
    expect(a.speak).not.toHaveBeenCalled()
    await speech.options('dictation')
    expect(preferred).toHaveBeenCalledTimes(1)
    expect(a.options).toHaveBeenCalled()
  })

  it('releases the chooser from a recording\'s computer that can no longer be reached', async () => {
    const a = fakeSpeech('A')
    const b = fakeSpeech('B')
    const speech = new RoutedSpeech({ preferred: async () => b, fallback: a })
    speech.pinned = a
    a.options.mockRejectedValueOnce(new NetError('peer_offline'))
    expect((await speech.options('dictation')).voice).toBe('B')
    expect(speech.pinned).toBeUndefined()
  })

  it('skips the picked computer after the chooser pinned to it fails', async () => {
    const a = fakeSpeech('A')
    const b = fakeSpeech('B')
    const preferred = vi.fn(async () => b)
    const speech = new RoutedSpeech({ preferred, fallback: a, now: () => 0 })
    speech.pinned = b
    b.options.mockRejectedValueOnce(new SpeechError('unavailable', 'Off.'))
    expect((await speech.options('dictation')).voice).toBe('A')
    expect(preferred).not.toHaveBeenCalled()
    expect(b.options).toHaveBeenCalledTimes(1)
  })

  it('keeps the skip window from a pinned failure after the choice in Settings changed', async () => {
    const a = fakeSpeech('A')
    const b = fakeSpeech('B')
    const preferred = vi.fn(async () => b)
    const speech = new RoutedSpeech({ preferred, fallback: a, now: () => 0 })
    speech.pinned = b
    resetSpeechRouting()
    b.options.mockRejectedValueOnce(new SpeechError('unavailable', 'Off.'))
    expect((await speech.options('dictation')).voice).toBe('A')
    expect(preferred).not.toHaveBeenCalled()
  })

  it('does not skip the picked computer for a failure that started before the choice in Settings changed', async () => {
    const a = fakeSpeech('A')
    const b = fakeSpeech('B')
    let fail!: (error: unknown) => void
    b.options.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject }))
    const preferred = vi.fn(async () => b)
    const speech = new RoutedSpeech({ preferred, fallback: a, now: () => 0 })
    const listing = speech.options('dictation')
    await vi.waitFor(() => expect(b.options).toHaveBeenCalledTimes(1))
    resetSpeechRouting()
    fail(new NetError('peer_offline'))
    expect((await listing).voice).toBe('A')
    expect((await speech.options('dictation')).voice).toBe('B')
  })
})
