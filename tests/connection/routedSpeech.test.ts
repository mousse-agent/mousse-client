import { describe, expect, it, vi } from 'vitest'
import { NetError } from '../../src/net/errors'
import { RoutedSpeech, routeSpeech } from '../../src/connection/routedSpeech'
import { SpeechError, type ComputerSpeech, type SpeechRecordingUpload } from '../../src/connection/speech'
import { speechComputerIn } from '../../src/ui/hooks/connection'
import type { Computer } from '../../src/connection/types'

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
    startRecording: vi.fn((): SpeechRecordingUpload => {
      const parts: Uint8Array[] = []
      uploads.push(parts)
      return {
        add: (bytes) => { parts.push(bytes) },
        get bytes() { return parts.reduce((sum, part) => sum + part.length, 0) },
        transcribe: async () => {
          if (fail) throw fail()
          return `${name}:${parts.reduce((sum, part) => sum + part.length, 0)}`
        },
      }
    }),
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
    const upload = speech.startRecording()
    upload.add(new Uint8Array(3))
    expect(await upload.transcribe('audio/webm')).toBe('B:3')
    expect(open).toHaveBeenCalledWith('node-b')
    expect(a.options).not.toHaveBeenCalled()
    expect(a.speak).not.toHaveBeenCalled()
    expect(a.startRecording).not.toHaveBeenCalled()
  })

  it('falls back to the thread\'s computer when the picked one is offline', async () => {
    const a = fakeSpeech('A')
    const speech = new RoutedSpeech({ preferred: () => Promise.reject(new NetError('peer_offline')), fallback: a })
    expect((await speech.options('readAloud')).voice).toBe('A')
    const upload = speech.startRecording()
    upload.add(new Uint8Array(5))
    expect(await upload.transcribe('audio/webm')).toBe('A:5')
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
    const upload = speech.startRecording()
    upload.add(new Uint8Array(2))
    await Promise.resolve()
    upload.add(new Uint8Array(4))
    expect(await upload.transcribe('audio/webm')).toBe('A:6')
    expect(b.uploads[0]!.length).toBe(2)
    const clips: string[] = []
    await speech.speak('hi', { onClip: (clip) => clips.push(clip.mimeType) })
    expect(clips).toEqual(['A'])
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
    const upload = speech.startRecording()
    upload.add(new Uint8Array(1))
    await expect(upload.transcribe('audio/webm')).rejects.toThrow('Speech is off.')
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
})
