import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { FakeComputerSpeech } from '../../src/ui/dev/fakeSpeech'
import * as audioLevels from '../../src/ui/speech/audioLevels'
import { MAX_RECORDING_TAIL_MS, RECORDING_TAIL_MS, TIMESLICE_MS, useDictation } from '../../src/ui/speech/useDictation'

class FakeRecorder {
  static instances: FakeRecorder[] = []
  static isTypeSupported = (type: string) => type.startsWith('audio/webm')
  state: 'inactive' | 'recording' = 'inactive'
  mimeType: string
  timeslice?: number
  stopCalls = 0
  ondataavailable: ((event: { data: Blob }) => void) | null = null
  onstop: (() => void) | null = null
  onerror: (() => void) | null = null
  constructor(readonly stream: MediaStream, options: { mimeType?: string } = {}) {
    this.mimeType = options.mimeType ?? 'audio/webm'
    FakeRecorder.instances.push(this)
  }
  start(timeslice?: number) {
    this.state = 'recording'
    this.timeslice = timeslice
    this.ondataavailable?.({ data: new Blob([new Uint8Array(100)], { type: this.mimeType }) })
  }
  stop() {
    this.stopCalls += 1
    this.state = 'inactive'
    this.ondataavailable?.({ data: new Blob([new Uint8Array(50)], { type: this.mimeType }) })
    this.onstop?.()
  }
}

let level = 0
const trackStop = vi.fn()
const meterStop = vi.fn()

beforeEach(() => {
  vi.useFakeTimers()
  FakeRecorder.instances = []
  level = 0
  trackStop.mockClear()
  meterStop.mockClear()
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop: trackStop }] })) },
  })
  vi.stubGlobal('MediaRecorder', FakeRecorder)
  vi.spyOn(audioLevels, 'meterStream').mockReturnValue({
    levels: () => [level, level, level, level],
    loudness: () => level,
    ready: async () => true,
    stop: meterStop,
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function makeSpeech() {
  const speech = new FakeComputerSpeech(0)
  speech.selections.dictation = { source: 'provider', providerId: 'openai', modelId: 'gpt-4o-transcribe', label: 'OpenAI · GPT-4o Transcribe' }
  return speech
}

/** Advances fake timers just enough to finish FakeComputerSpeech(0)'s two setTimeout(0) waits. */
async function flushAsync() {
  for (let i = 0; i < 4; i += 1) {
    await vi.advanceTimersByTimeAsync(1)
    await Promise.resolve()
  }
}

async function startRecording(speech: FakeComputerSpeech, onTranscript = vi.fn()) {
  const rendered = renderHook(() => useDictation({ speech, disabled: false, onTranscript }))
  await act(async () => {
    rendered.result.current.start()
    await flushAsync()
  })
  expect(rendered.result.current.isRecording).toBe(true)
  expect(FakeRecorder.instances).toHaveLength(1)
  return { ...rendered, recorder: FakeRecorder.instances[0]!, onTranscript }
}

describe('dictation post-stop tail', () => {
  it('uses a 250ms timeslice and waits the quiet tail before stopping MediaRecorder', async () => {
    const speech = makeSpeech()
    const { result, recorder, onTranscript } = await startRecording(speech)
    expect(recorder.timeslice).toBe(TIMESLICE_MS)
    expect(TIMESLICE_MS).toBe(250)

    act(() => result.current.stop())
    // Immediately transitions UI state to transcribing and keeps Stop idempotent.
    expect(result.current.isRecording).toBe(false)
    expect(result.current.transcribing).toBe(true)
    expect(recorder.stopCalls).toBe(0)
    // Starting another recording or calling stop again during the tail does nothing.
    act(() => {
      result.current.stop()
      result.current.start()
    })
    expect(FakeRecorder.instances).toHaveLength(1)

    await act(async () => {
      vi.advanceTimersByTime(RECORDING_TAIL_MS - 1)
    })
    expect(recorder.stopCalls).toBe(0)

    await act(async () => {
      vi.advanceTimersByTime(1)
      await flushAsync()
    })
    expect(recorder.stopCalls).toBe(1)
    expect(meterStop).toHaveBeenCalledTimes(1)
    expect(trackStop).toHaveBeenCalledTimes(1)
    expect(speech.recordings).toEqual([150])
    expect(onTranscript).toHaveBeenCalledTimes(1)
  })

  it('stops on the next step once speech goes quiet before the cap', async () => {
    const speech = makeSpeech()
    const { result, recorder } = await startRecording(speech)
    level = 0.4

    act(() => result.current.stop())
    await act(async () => {
      vi.advanceTimersByTime(RECORDING_TAIL_MS)
    })
    expect(recorder.stopCalls).toBe(0)

    level = 0
    await act(async () => {
      vi.advanceTimersByTime(50)
      await flushAsync()
    })
    expect(recorder.stopCalls).toBe(1)
    expect(speech.recordings).toEqual([150])
  })

  it('extends the tail while speech continues and stops at the cap', async () => {
    const speech = makeSpeech()
    const { result, recorder } = await startRecording(speech)
    level = 0.4

    act(() => result.current.stop())
    await act(async () => {
      vi.advanceTimersByTime(RECORDING_TAIL_MS)
    })
    // Still speaking at 200ms, so recorder keeps running.
    expect(recorder.stopCalls).toBe(0)

    // Still speaking through 450ms.
    await act(async () => {
      vi.advanceTimersByTime(MAX_RECORDING_TAIL_MS - RECORDING_TAIL_MS - 50)
    })
    expect(recorder.stopCalls).toBe(0)

    // Hits the cap at 500ms even while speech continues.
    await act(async () => {
      vi.advanceTimersByTime(50)
      await flushAsync()
    })
    expect(recorder.stopCalls).toBe(1)
    expect(speech.recordings).toEqual([150])
  })

  it('aborts the pending tail immediately on cancel without transcribing', async () => {
    const speech = makeSpeech()
    const { result, recorder, onTranscript } = await startRecording(speech)
    level = 0.5

    act(() => result.current.stop())
    expect(recorder.stopCalls).toBe(0)

    act(() => result.current.cancel())
    expect(recorder.stopCalls).toBe(1)
    expect(result.current.transcribing).toBe(false)
    expect(meterStop).toHaveBeenCalledTimes(1)

    await act(async () => {
      vi.advanceTimersByTime(MAX_RECORDING_TAIL_MS)
      await flushAsync()
    })
    expect(recorder.stopCalls).toBe(1)
    expect(speech.recordings).toEqual([])
    expect(onTranscript).not.toHaveBeenCalled()
  })

  it('cancels the pending tail cleanly on unmount', async () => {
    const speech = makeSpeech()
    const { result, recorder, unmount } = await startRecording(speech)
    level = 0.5

    act(() => result.current.stop())
    expect(recorder.stopCalls).toBe(0)

    unmount()
    expect(recorder.stopCalls).toBe(1)
    expect(meterStop).toHaveBeenCalled()

    await act(async () => {
      vi.advanceTimersByTime(MAX_RECORDING_TAIL_MS)
    })
    expect(recorder.stopCalls).toBe(1)
    expect(speech.recordings).toEqual([])
  })
  it('ends the recording on the computer when it is thrown away while its last audio is still read', async () => {
    const speech = makeSpeech()
    const start = vi.spyOn(speech, 'startRecording')
    const { result, recorder, unmount } = await startRecording(speech)
    const cancelled = vi.spyOn(start.mock.results[0]!.value as { cancel(): void }, 'cancel')
    act(() => result.current.stop())
    act(() => { vi.advanceTimersByTime(RECORDING_TAIL_MS) })
    expect(recorder.stopCalls).toBe(1)
    unmount()
    await act(flushAsync)
    expect(cancelled).toHaveBeenCalledTimes(1)
    expect(speech.recordings).toEqual([])
  })
})
