import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as audioLevels from '../../src/ui/speech/audioLevels'
import { openVoiceMic } from '../../src/ui/speech/voiceMic'
import { CHANGED_HANDS, type ComputerSpeech, type SpeechRecording } from '../../src/connection/speech'

/** MediaRecorder that hands over a piece at once, as a take starts, and one more when it stops. */
class FakeRecorder {
  static instances: FakeRecorder[] = []
  /** The first piece comes only later, not as the take starts. */
  static quietStart = false
  state = 'inactive'
  mimeType = 'audio/webm'
  ondataavailable: ((event: { data: Blob }) => void) | null = null
  onstop: (() => void) | null = null
  onerror: ((event: unknown) => void) | null = null
  constructor() { FakeRecorder.instances.push(this) }
  start() {
    this.state = 'recording'
    if (!FakeRecorder.quietStart) this.ondataavailable?.({ data: new Blob([new Uint8Array(100)], { type: this.mimeType }) })
  }
  stop() {
    this.state = 'inactive'
    this.ondataavailable?.({ data: new Blob([new Uint8Array(50)], { type: this.mimeType }) })
    this.onstop?.()
  }
}

beforeEach(() => {
  FakeRecorder.instances = []
  FakeRecorder.quietStart = false
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop: vi.fn(), enabled: true }] })) },
  })
  vi.stubGlobal('MediaRecorder', FakeRecorder)
  vi.spyOn(audioLevels, 'meterStream').mockReturnValue({ levels: () => [0, 0, 0, 0], loudness: () => 0, ready: async () => true, stop: vi.fn() })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function computer(key: () => string | undefined) {
  const added: number[] = []
  const startRecording = vi.fn((): SpeechRecording => ({
    add: (bytes) => { added.push(bytes.length) },
    get bytes() { return added.reduce((sum, n) => sum + n, 0) },
    finish: async () => 'Heard.',
    cancel: () => undefined,
  }))
  const speech = { handoverKey: key, startRecording } as unknown as ComputerSpeech
  return { speech, startRecording, added }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('voice chat’s microphone when the phone changes hands', () => {
  it('sends nothing held on the phone from before a handover, and says why', async () => {
    let key = '0:me:full'
    const { speech, startRecording } = computer(() => key)
    const mic = await openVoiceMic(speech)
    mic.record()
    await settle()
    // Given to somebody else while the words were still held here, before voice chat sent them.
    key = '1:other:full'
    mic.commit()
    const utterance = await mic.finish()
    expect(startRecording).not.toHaveBeenCalled()
    await expect(utterance!.finish()).rejects.toMatchObject({ message: CHANGED_HANDS, stopped: true })
    // The next take is the new person's own, and goes.
    mic.record()
    await settle()
    mic.commit()
    expect(startRecording).toHaveBeenCalledTimes(1)
    mic.close()
  })

  it('says why even when the handover came before the first piece was recorded', async () => {
    FakeRecorder.quietStart = true
    let key = '0:me:full'
    const { speech, startRecording } = computer(() => key)
    const mic = await openVoiceMic(speech)
    mic.record()
    key = '1:other:full'
    mic.commit()
    const utterance = await mic.finish()
    expect(startRecording).not.toHaveBeenCalled()
    expect(utterance).not.toBeNull()
    await expect(utterance!.finish()).rejects.toMatchObject({ message: CHANGED_HANDS, stopped: true })
    mic.close()
  })

  it('sends a held take when a computer not known as it began becomes known, with nobody else holding the phone', async () => {
    let key = '|0:me:full'
    const { speech, startRecording } = computer(() => key)
    const mic = await openVoiceMic(speech)
    mic.record()
    await settle()
    key = '0:me:full|0:me:full'
    mic.commit()
    expect(startRecording).toHaveBeenCalledTimes(1)
    mic.close()
  })

  it('sends a held take as before when whose the phone is did not change, or is not known', async () => {
    for (const key of ['0:me:full', undefined]) {
      const { speech, startRecording, added } = computer(() => key)
      const mic = await openVoiceMic(speech)
      mic.record()
      await settle()
      mic.commit()
      expect(startRecording).toHaveBeenCalledTimes(1)
      expect(added.reduce((sum, n) => sum + n, 0)).toBe(100)
      mic.close()
    }
  })
})
