import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { beforeVoiceChat, offerSpeech, resetBackgroundVoice, type BackgroundAction, type BackgroundSink, type BackgroundSpeech, type PillAccess, type SpeechSource } from '../../src/ui/speech/backgroundVoice'
import { VoicePillSheet } from '../../src/ui/speech/VoicePillSheet'
import { resetVoicePrefs, setVoicePill, voicePill, voicePillChosen } from '../../src/ui/lib/voicePrefs'
import { installMatchMedia } from './helpers'

/** The phone: keeps what it was told, and answers as the test says. */
function phone(answers: { shows?: boolean; access?: PillAccess; allows?: boolean; allowsFromInfo?: boolean[] } = {}) {
  const log: Array<string | (BackgroundSpeech & { pill: boolean })> = []
  let act: (action: BackgroundAction | 'refused') => void = () => undefined
  const access = answers.access ?? { supported: true, allowed: true, restricted: false }
  const fromInfo = [...answers.allowsFromInfo ?? []]
  const sink: BackgroundSink = {
    prepare: async () => { log.push('prepare') },
    show: async (speech) => { log.push(speech); return answers.shows ?? true },
    hide: () => { log.push('hide') },
    pillAccess: async () => access,
    allowPill: async () => { log.push('allowPill'); return { ...access, allowed: answers.allows ?? true } },
    openAppInfo: async () => { log.push('openAppInfo'); return { ...access, allowed: fromInfo.shift() ?? true } },
    onAction: (listener) => { act = listener },
  }
  return { log, sink, press: (action: BackgroundAction | 'refused') => act(action) }
}

/** Something that speaks, moved by the test. */
function speaker(kind: BackgroundSpeech['kind']) {
  let now: BackgroundSpeech | null = null
  const listeners = new Set<() => void>()
  const source = {
    subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener) },
    get: () => now,
    act: vi.fn(),
    leave: vi.fn(),
  } satisfies SpeechSource
  return { source, say(status: string | null) { now = status === null ? null : { kind, status, label: status }; for (const listener of listeners) listener() } }
}

function see(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: state })
  document.dispatchEvent(new Event('visibilitychange'))
}
const settle = () => act(async () => { await Promise.resolve(); await Promise.resolve() })

const releases: Array<() => void> = []
const offer = (source: SpeechSource) => { const release = offerSpeech(source); releases.push(release); return release }

beforeEach(() => {
  localStorage.clear()
  resetVoicePrefs()
})
afterEach(() => {
  for (const release of releases.splice(0)) release()
  see('visible')
  resetBackgroundVoice()
  localStorage.clear()
  resetVoicePrefs()
})

describe('speech in the background', () => {
  it('tells the phone what goes on, once per change, and hides it at the end', () => {
    const { log, sink } = phone()
    resetBackgroundVoice(sink)
    const read = speaker('readAloud')
    offer(read.source)
    expect(log).toEqual([])
    read.say('playing')
    read.say('playing')
    read.say('paused')
    read.say(null)
    expect(log).toEqual([
      { kind: 'readAloud', status: 'playing', label: 'playing', pill: true },
      { kind: 'readAloud', status: 'paused', label: 'paused', pill: true },
      'hide',
    ])
  })

  it('goes on when the app leaves the screen, and follows what happens there', () => {
    const { log, sink } = phone()
    resetBackgroundVoice(sink)
    const chat = speaker('voiceChat')
    offer(chat.source)
    chat.say('listening')
    see('hidden')
    chat.say('thinking')
    expect(chat.source.leave).not.toHaveBeenCalled()
    expect(log.at(-1)).toMatchObject({ status: 'thinking' })
  })

  it('stops on leaving where the phone keeps nothing going', () => {
    resetBackgroundVoice()
    const chat = speaker('voiceChat')
    offer(chat.source)
    chat.say('listening')
    see('hidden')
    expect(chat.source.leave).toHaveBeenCalledTimes(1)
  })

  it('never starts anything new off screen, where Android would refuse it', () => {
    const { log, sink } = phone()
    resetBackgroundVoice(sink)
    const read = speaker('readAloud')
    offer(read.source)
    see('hidden')
    read.say('playing')
    expect(log).toEqual([])
  })

  it('keeps going what began a moment before the app was back on screen', () => {
    const { log, sink } = phone()
    resetBackgroundVoice(sink)
    const chat = speaker('voiceChat')
    offer(chat.source)
    see('hidden')
    chat.say('listening')
    see('visible')
    expect(log.at(-1)).toMatchObject({ status: 'listening' })
  })

  it('stops what the phone refused to keep going, at once off screen and on leaving otherwise', async () => {
    const refusing = phone({ shows: false })
    resetBackgroundVoice(refusing.sink)
    const chat = speaker('voiceChat')
    offer(chat.source)
    chat.say('listening')
    await settle()
    expect(chat.source.leave).not.toHaveBeenCalled()
    see('hidden')
    expect(chat.source.leave).toHaveBeenCalledTimes(1)

    see('visible')
    const late = phone()
    resetBackgroundVoice(late.sink)
    chat.say('thinking')
    see('hidden')
    expect(chat.source.leave).toHaveBeenCalledTimes(1)
    late.press('refused')
    expect(chat.source.leave).toHaveBeenCalledTimes(2)
  })

  it('shows voice chat before a message being read, and hands the buttons to the one shown', () => {
    const { log, sink, press } = phone()
    resetBackgroundVoice(sink)
    const read = speaker('readAloud')
    const chat = speaker('voiceChat')
    offer(read.source)
    offer(chat.source)
    read.say('playing')
    press('pause')
    expect(read.source.act).toHaveBeenCalledWith('pause')
    chat.say('listening')
    expect(log.at(-1)).toMatchObject({ kind: 'voiceChat' })
    press('mute')
    expect(chat.source.act).toHaveBeenCalledWith('mute')
    expect(read.source.act).toHaveBeenCalledTimes(1)
  })

  it('shows or drops the pill as soon as the choice in Settings changes', () => {
    const { log, sink } = phone()
    resetBackgroundVoice(sink)
    const chat = speaker('voiceChat')
    offer(chat.source)
    chat.say('listening')
    setVoicePill(false)
    expect(log.at(-1)).toMatchObject({ status: 'listening', pill: false })
  })

  it('hides it when the screen that spoke is gone', () => {
    const { log, sink } = phone()
    resetBackgroundVoice(sink)
    const chat = speaker('voiceChat')
    const release = offer(chat.source)
    chat.say('listening')
    release()
    expect(log.at(-1)).toBe('hide')
  })
})

describe('the first voice chat', () => {
  beforeEach(() => { installMatchMedia() })

  it('asks for the pill, opens Android’s page for it, then asks about notifications, and never again', async () => {
    const { log, sink } = phone({ access: { supported: true, allowed: false, restricted: false } })
    resetBackgroundVoice(sink)
    render(<VoicePillSheet />)
    const settled = beforeVoiceChat()
    fireEvent.click(await screen.findByRole('button', { name: 'Show the pill' }))
    await act(async () => { await settled })
    expect(log).toEqual(['allowPill', 'prepare'])
    expect(voicePill()).toBe(true)
    expect(beforeVoiceChat()).toBeUndefined()
  })

  it.each(['Notification only', 'Close'])('goes on with the notification alone after %s', async (name) => {
    const { log, sink } = phone({ access: { supported: true, allowed: false, restricted: false } })
    resetBackgroundVoice(sink)
    render(<VoicePillSheet />)
    const settled = beforeVoiceChat()
    fireEvent.click(await screen.findByRole('button', { name }))
    await act(async () => { await settled })
    expect(log).toEqual(['prepare'])
    expect(voicePill()).toBe(false)
    expect(beforeVoiceChat()).toBeUndefined()
  })

  it.each([
    ['this phone cannot show it', { supported: false, allowed: false, restricted: false }],
    ['Android already allows it', { supported: true, allowed: true, restricted: false }],
  ])('does not ask for the pill when %s', async (_why, access) => {
    const { log, sink } = phone({ access })
    resetBackgroundVoice(sink)
    render(<VoicePillSheet />)
    await act(async () => { await beforeVoiceChat() })
    expect(log).toEqual(['prepare'])
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('says how to unlock the pill when Android still blocks it, and opens App info until it is allowed', async () => {
    const { log, sink } = phone({ access: { supported: true, allowed: false, restricted: true }, allows: false, allowsFromInfo: [false, true] })
    resetBackgroundVoice(sink)
    render(<VoicePillSheet />)
    const settled = beforeVoiceChat()
    fireEvent.click(await screen.findByRole('button', { name: 'Show the pill' }))
    expect(await screen.findByText(/Allow restricted settings/)).toBeInTheDocument()
    expect(log).toEqual(['allowPill'])
    // Back without having found it: the steps are still there.
    fireEvent.click(screen.getByRole('button', { name: 'Open App info' }))
    await settle()
    expect(log).toEqual(['allowPill', 'openAppInfo'])
    fireEvent.click(screen.getByRole('button', { name: 'Open App info' }))
    await act(async () => { await settled })
    expect(log).toEqual(['allowPill', 'openAppInfo', 'openAppInfo', 'prepare'])
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('leaves out restricted settings where Android has not locked the switch', async () => {
    const { sink } = phone({ access: { supported: true, allowed: false, restricted: false }, allows: false })
    resetBackgroundVoice(sink)
    render(<VoicePillSheet />)
    void beforeVoiceChat()
    fireEvent.click(await screen.findByRole('button', { name: 'Show the pill' }))
    expect(await screen.findByRole('button', { name: 'Open App info' })).toBeInTheDocument()
    expect(screen.queryByText(/restricted settings/)).not.toBeInTheDocument()
  })

  it.each(['Not now', 'Close'])('goes on with the notification after %s, and does not ask again', async (name) => {
    const { log, sink } = phone({ access: { supported: true, allowed: false, restricted: true }, allows: false })
    resetBackgroundVoice(sink)
    render(<VoicePillSheet />)
    const settled = beforeVoiceChat()
    fireEvent.click(await screen.findByRole('button', { name: 'Show the pill' }))
    await screen.findByRole('button', { name: 'Open App info' })
    fireEvent.click(screen.getByRole('button', { name }))
    await act(async () => { await settled })
    expect(log).toEqual(['allowPill', 'prepare'])
    expect(beforeVoiceChat()).toBeUndefined()
  })

  it('asks once for two quick taps, and settles both', async () => {
    const { log, sink } = phone({ access: { supported: true, allowed: false, restricted: false } })
    resetBackgroundVoice(sink)
    render(<VoicePillSheet />)
    const settled = Promise.all([beforeVoiceChat(), beforeVoiceChat()])
    fireEvent.click(await screen.findByRole('button', { name: 'Show the pill' }))
    await act(async () => { await settled })
    expect(log).toEqual(['allowPill', 'prepare'])
  })

  it('waits until the app is back on screen, where the phone lets it begin', async () => {
    const { sink } = phone()
    resetBackgroundVoice(sink)
    const settled = vi.fn()
    see('hidden')
    void beforeVoiceChat()!.then(settled)
    await settle()
    await settle()
    expect(settled).not.toHaveBeenCalled()
    see('visible')
    await settle()
    expect(settled).toHaveBeenCalled()
  })

  it('does not ask again when the choice could not be stored', () => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => { throw new Error('full') } })
    expect(voicePillChosen()).toBe(false)
    setVoicePill(false)
    expect(voicePillChosen()).toBe(true)
    expect(voicePill()).toBe(false)
    vi.unstubAllGlobals()
  })

  it('has nothing to ask where the phone keeps nothing going', () => {
    resetBackgroundVoice()
    expect(beforeVoiceChat()).toBeUndefined()
  })
})
