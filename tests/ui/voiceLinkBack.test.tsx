// Voice chat hears when the link to the computer comes back, and only then (`useVoiceLinkBack`).
import { describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { useVoiceLinkBack, type VoiceChat } from '../../src/ui/speech/VoiceChat'
import type { VoiceModeController } from '../../src/ui/speech/voiceMode'

function voiceWith(linkBack: () => void): VoiceChat {
  return { available: true, open: true, state: {} as VoiceChat['state'], controller: { linkBack } as unknown as VoiceModeController, start: () => undefined }
}

describe('voice chat and the link coming back', () => {
  it('tells voice chat each time the link comes back, not when it opens up or goes', () => {
    const linkBack = vi.fn()
    const voice = voiceWith(linkBack)
    const { rerender } = renderHook(({ linked }) => useVoiceLinkBack(voice, linked), { initialProps: { linked: true } })
    expect(linkBack).not.toHaveBeenCalled()
    rerender({ linked: false })
    expect(linkBack).not.toHaveBeenCalled()
    rerender({ linked: true })
    expect(linkBack).toHaveBeenCalledTimes(1)
    rerender({ linked: true })
    expect(linkBack).toHaveBeenCalledTimes(1)
    rerender({ linked: false })
    rerender({ linked: true })
    expect(linkBack).toHaveBeenCalledTimes(2)
  })

  it('tells nothing to a screen whose link was down from the start until it comes up', () => {
    const linkBack = vi.fn()
    const { rerender } = renderHook(({ linked }) => useVoiceLinkBack(voiceWith(linkBack), linked), { initialProps: { linked: false } })
    rerender({ linked: true })
    // Down at first, then up: that is the link coming back too.
    expect(linkBack).toHaveBeenCalledTimes(1)
  })
})
