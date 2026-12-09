import { describe, expect, it, vi } from 'vitest'
import { sendVoiceTurn } from '../../src/ui/speech/voiceTurn'

function target(steering: boolean) {
  return { steering, steer: vi.fn(async () => true), send: vi.fn(async () => true) }
}

describe('a voice chat turn in a thread', () => {
  it('is sent marked spoken, which also queues it while a reply runs in queue mode', async () => {
    const queueMode = target(false)
    expect(await sendVoiceTurn('Hello there', queueMode)).toBe(true)
    expect(queueMode.send).toHaveBeenCalledWith('Hello there', { spoken: true })
    expect(queueMode.steer).not.toHaveBeenCalled()
  })

  it('steers the running reply marked spoken in steer mode, as typed text would', async () => {
    const steerMode = target(true)
    expect(await sendVoiceTurn('Make it shorter', steerMode)).toBe(true)
    expect(steerMode.steer).toHaveBeenCalledWith('Make it shorter', { spoken: true })
    expect(steerMode.send).not.toHaveBeenCalled()
  })
})
