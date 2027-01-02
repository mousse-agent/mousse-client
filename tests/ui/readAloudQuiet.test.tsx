import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SpeechError, splitSpeakParts, type ComputerSpeech, type SpeechClip } from '../../src/connection/speech'
import { ClipPlayer, readAloud } from '../../src/ui/speech/readAloud'
import { ToastHost } from '../../src/ui/toast/ToastHost'

/**
 * Audio that records which clip it plays; a clip ends when the test says so, or at once with `autoEnd`. `all` holds the
 * elements played, in order (the player also makes the next one ahead of time, to load it).
 */
class FakeAudio extends EventTarget {
  static all: FakeAudio[] = []
  static autoEnd = true
  static failing = new Set<string>()
  onended: (() => void) | null = null
  onerror: (() => void) | null = null
  preservesPitch = true
  playbackRate = 1
  playing = false
  preload = ''
  src = ''
  constructor(src?: string) { super(); if (src) this.src = src }
  play(): Promise<void> {
    if (!FakeAudio.all.includes(this)) FakeAudio.all.push(this)
    if (FakeAudio.failing.has(this.label)) return Promise.reject(new Error('cannot decode'))
    this.playing = true
    if (FakeAudio.autoEnd) queueMicrotask(() => this.end())
    return Promise.resolve()
  }
  pause(): void { this.playing = false }
  removeAttribute(): void {}
  end(): void { this.playing = false; this.onended?.() }
  get label(): string { return this.src.replace('blob:', '') }
}

const played = () => FakeAudio.all.filter((audio) => !FakeAudio.failing.has(audio.label)).map((audio) => audio.label)
const clip = (label: string): SpeechClip => ({ index: 0, bytes: new Uint8Array(2), mimeType: label, rate: 1 })
/** A paragraph long enough to be read as a part of its own. */
const paragraph = (name: string) => `${name}. ${'word '.repeat(200).trim()}`

type Handler = (text: string, call: number, onClip: (clip: SpeechClip) => void, signal: AbortSignal) => Promise<void>

function fakeSpeech(handler: Handler) {
  const calls: { text: string; signal: AbortSignal }[] = []
  const speak = vi.fn((text: string, options: { onClip: (clip: SpeechClip) => void; signal?: AbortSignal }) => {
    const call = calls.filter((entry) => entry.text === text).length
    calls.push({ text, signal: options.signal! })
    return handler(text, call, options.onClip, options.signal!)
  })
  return { speech: { speak } as unknown as ComputerSpeech, calls, speak }
}

/** Lets microtasks and timers run, past every retry wait. */
const settle = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

let warn: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  vi.useFakeTimers()
  FakeAudio.all = []
  FakeAudio.autoEnd = true
  FakeAudio.failing = new Set()
  vi.stubGlobal('Audio', FakeAudio)
  URL.createObjectURL = vi.fn((blob: Blob) => `blob:${blob.type}`)
  URL.revokeObjectURL = vi.fn()
  warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})
afterEach(() => {
  readAloud.stop()
  if (readAloud.get().chooser) readAloud.closeChooser()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('read aloud retries quietly', () => {
  it('a part whose stream was lost is asked again, and each clip plays once', async () => {
    const { speech, speak } = fakeSpeech(async (_text, call, onClip) => {
      onClip(clip('a1'))
      onClip(clip('a2'))
      if (call === 0) throw new Error('The connection dropped.')
      onClip(clip('a3'))
    })
    readAloud.toggle(speech, 'm', 'Hello there.')
    await settle(5000)
    expect(speak).toHaveBeenCalledTimes(2)
    expect(played()).toEqual(['a1', 'a2', 'a3'])
    expect(readAloud.get().status).toBe('idle')
    expect(readAloud.get().hint).toBeNull()
  })

  it('a part that keeps failing is skipped and the rest plays in order', async () => {
    const text = [paragraph('One'), paragraph('Two'), paragraph('Three')].join('\n\n')
    const { speech, calls } = fakeSpeech(async (part, _call, onClip) => {
      if (part.startsWith('Two')) throw new SpeechError('failed', 'The voice is busy.')
      onClip(clip(part.startsWith('One') ? 'one' : 'three'))
    })
    render(<ToastHost />)
    act(() => readAloud.toggle(speech, 'm', text))
    await settle(10_000)
    expect(calls.filter((call) => call.text.startsWith('Two'))).toHaveLength(4)
    expect(played()).toEqual(['one', 'three'])
    expect(readAloud.get().status).toBe('idle')
    expect(screen.queryByRole('region', { name: 'Notifications' })).toBeNull()
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/^\[read aloud\] part 2 of 3 failed/), 'The voice is busy.')
  })

  it('fetches the next part while the current one still plays', async () => {
    FakeAudio.autoEnd = false
    const text = [paragraph('One'), paragraph('Two')].join('\n\n')
    const { speech, calls } = fakeSpeech(async (part, _call, onClip) => { onClip(clip(part.slice(0, 3).toLowerCase())) })
    readAloud.toggle(speech, 'm', text)
    await settle()
    expect(readAloud.get().status).toBe('playing')
    expect(FakeAudio.all.map((audio) => [audio.label, audio.playing])).toEqual([['one', true]])
    expect(calls.map((call) => call.text.slice(0, 3))).toEqual(['One', 'Two'])
    act(() => FakeAudio.all[0]!.end())
    await settle()
    expect(played()).toEqual(['one', 'two'])
  })

  it('keeps at most one part waiting ahead of the one playing', async () => {
    FakeAudio.autoEnd = false
    const text = [paragraph('One'), paragraph('Two'), paragraph('Three')].join('\n\n')
    const { speech, calls } = fakeSpeech(async (part, _call, onClip) => { onClip(clip(part.slice(0, 3).toLowerCase())) })
    readAloud.toggle(speech, 'm', text)
    await settle()
    expect(calls.map((call) => call.text.slice(0, 3))).toEqual(['One', 'Two'])
    act(() => FakeAudio.all[0]!.end())
    await settle()
    expect(calls.map((call) => call.text.slice(0, 3))).toEqual(['One', 'Two', 'Thr'])
  })

  it('a player whose caller handles failures (voice chat) still ends on a clip that cannot play', async () => {
    FakeAudio.failing.add('bad')
    const events = { playing: vi.fn(), done: vi.fn(), failed: vi.fn() }
    const player = new ClipPlayer(events)
    player.push(clip('bad'))
    player.push(clip('good'))
    await settle()
    expect(events.failed).toHaveBeenCalledTimes(1)
    expect(played()).toEqual([])
  })

  it('a clip that cannot be played is skipped, not the whole read', async () => {
    FakeAudio.failing.add('bad')
    const { speech } = fakeSpeech(async (_text, _call, onClip) => {
      onClip(clip('good1'))
      onClip(clip('bad'))
      onClip(clip('good2'))
    })
    readAloud.toggle(speech, 'm', 'Hello there.')
    await settle()
    expect(played()).toEqual(['good1', 'good2'])
    expect(readAloud.get().status).toBe('idle')
  })

  it('a read whose first part fails after its retries does not start: no toast, no error text, the button is idle', async () => {
    const { speech, speak } = fakeSpeech(async () => { throw new SpeechError('busy', 'The voice is busy.') })
    render(<ToastHost />)
    act(() => readAloud.toggle(speech, 'm', 'Hello there.'))
    await settle(4000)
    expect(speak).toHaveBeenCalledTimes(4)
    expect(FakeAudio.all).toHaveLength(0)
    expect(readAloud.get()).toMatchObject({ activeKey: null, status: 'idle' })
    expect(readAloud.get().hint?.key).toBe('m')
    expect(screen.queryByRole('region', { name: 'Notifications' })).toBeNull()
    expect(screen.queryByText('The voice is busy.')).toBeNull()
    expect(warn).toHaveBeenCalled()
    // The hint goes after a few seconds.
    await settle(5000)
    expect(readAloud.get().hint).toBeNull()
  })

  it('no model chosen is not retried: the chooser opens', async () => {
    const { speech, speak } = fakeSpeech(async () => { throw new SpeechError('no_model', 'Choose a voice') })
    readAloud.toggle(speech, 'm', 'Hello there.')
    await settle(10_000)
    expect(speak).toHaveBeenCalledTimes(1)
    expect(readAloud.get().chooser?.key).toBe('m')
    expect(readAloud.get().status).toBe('idle')
  })

  it('Stop ends the read, during playback and while waiting to retry', async () => {
    FakeAudio.autoEnd = false
    const text = [paragraph('One'), paragraph('Two')].join('\n\n')
    const { speech, calls } = fakeSpeech(async (part, _call, onClip) => {
      if (part.startsWith('Two')) throw new Error('lost')
      onClip(clip('one'))
    })
    readAloud.toggle(speech, 'm', text)
    await settle()
    expect(calls.map((call) => call.text.slice(0, 3))).toEqual(['One', 'Two'])
    // Two failed once and waits to try again; One still plays.
    readAloud.stop()
    expect(calls.every((call) => call.signal.aborted)).toBe(true)
    expect(FakeAudio.all[0]!.playing).toBe(false)
    await settle(10_000)
    expect(calls).toHaveLength(2)
    expect(readAloud.get()).toMatchObject({ activeKey: null, status: 'idle', hint: null })
  })

  it('pause holds clips that arrive while loading; resume plays them', async () => {
    let send!: () => void
    const { speech } = fakeSpeech((_text, _call, onClip) => new Promise<void>((resolve) => { send = () => { onClip(clip('a')); resolve() } }))
    readAloud.toggle(speech, 'm', 'Hello there.')
    await settle()
    readAloud.pause()
    expect(readAloud.get().status).toBe('paused')
    send()
    await settle()
    expect(FakeAudio.all).toHaveLength(0)
    readAloud.resume()
    await settle()
    expect(played()).toEqual(['a'])
    expect(readAloud.get().status).toBe('idle')
  })
})

describe('reading a long reply in parts', () => {
  it('keeps paragraphs whole, parts under the size, and a fenced code block in one piece', () => {
    const code = '```ts\nconst a = 1\n\nconst b = 2\n```'
    const parts = splitSpeakParts([paragraph('One'), paragraph('Two'), code, 'Short end.'].join('\n\n'))
    expect(parts.map((part) => part.slice(0, 3))).toEqual(['One', 'Two'])
    expect(parts[1]).toContain(code)
    expect(parts[1]).toMatch(/Short end\.$/)
    const long = splitSpeakParts(Array.from({ length: 60 }, (_, index) => `Sentence ${index} is here with some words.`).join(' '))
    expect(long.length).toBeGreaterThan(1)
    for (const part of long) expect(new TextEncoder().encode(part).length).toBeLessThanOrEqual(1536)
    expect(long.join(' ')).toContain('Sentence 59 is here')
  })

  it('closes a fence only with the same fence at least as long, keeping its blank lines', () => {
    const body = 'x'.repeat(1000)
    const tilde = `~~~\n${body}\n\n${body}\n~~~`
    expect(splitSpeakParts(`Intro.\n\n${tilde}\n\nAfter.`)).toEqual(['Intro.', tilde, 'After.'])
    const four = `\`\`\`\`md\n\`\`\`\n${body}\n\n${body}\n\`\`\`\n\`\`\`\``
    expect(splitSpeakParts(four)).toEqual([four])
    // An inline code span at the start of a line opens no fence.
    const code = `\`\`\`\n${'a'.repeat(1000)}\n\n${'b'.repeat(1000)}\n\`\`\``
    expect(splitSpeakParts(`\`\`\`inline\`\`\`\n\n${code}`)).toEqual(['```inline```', code])
  })

  it('never cuts between the two halves of an emoji', () => {
    const parts = splitSpeakParts(`${'a'.repeat(1533)}😀${'a'.repeat(100)}`)
    expect(parts.join('')).toBe(`${'a'.repeat(1533)}😀${'a'.repeat(100)}`)
    for (const part of parts) expect(part).not.toMatch(/^[\udc00-\udfff]|[\ud800-\udbff]$/)
  })
})
