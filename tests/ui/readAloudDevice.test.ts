import { afterEach, describe, expect, it, vi } from 'vitest'
import { DevicePlayer, paragraphs } from '../../src/ui/speech/readAloud'
import { prefersDevice } from '../../src/ui/speech/useDictation'
import { webSpeechError } from '../../src/ui/speech/deviceDictation'
import type { ComputerSpeech } from '../../src/connection/speech'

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

afterEach(() => vi.unstubAllGlobals())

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

describe('which recognizer dictation uses', () => {
  const speech = {} as ComputerSpeech
  it('prefers the phone unless only an online browser recognizer competes with the computer', () => {
    expect(prefersDevice({ kind: 'native', start: vi.fn() }, speech)).toBe(true)
    expect(prefersDevice({ kind: 'onDevice', start: vi.fn() }, speech)).toBe(true)
    expect(prefersDevice({ kind: 'online', start: vi.fn() }, speech)).toBe(false)
    expect(prefersDevice({ kind: 'online', start: vi.fn() }, undefined)).toBe(true)
    expect(prefersDevice(null, speech)).toBe(false)
  })

  it('maps recognizer errors', () => {
    expect(webSpeechError('not-allowed').code).toBe('denied')
    expect(webSpeechError('no-speech').code).toBe('no_speech')
    expect(webSpeechError('network').code).toBe('unavailable')
    expect(webSpeechError('weird').code).toBe('failed')
  })
})
