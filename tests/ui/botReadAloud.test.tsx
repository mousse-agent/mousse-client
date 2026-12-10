import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installMatchMedia } from './helpers'
import { LONG_PRESS_MS } from '../../src/ui/components/MessageSelection'
import type { BotChatMessage, ComputerBots, ListBot } from '../../src/connection/bots'
import { SpeechError, type ComputerSpeech } from '../../src/connection/speech'
import { BotChat } from '../../src/ui/bots/BotChat'
import { readAloud } from '../../src/ui/speech/readAloud'

const bot = (id: string): ListBot => ({
  id, name: 'Pip', description: '', look: { colour: 'amber', accessory: 'none' }, state: 'idle', stateText: '', unread: 0, createdAt: '2026-11-01T00:00:00.000Z',
})

const message = (overrides: Partial<BotChatMessage> = {}): BotChatMessage => ({
  seq: 1, id: 'm1', at: '2026-11-12T10:00:00.000Z', author: 'bot', kind: 'text', text: 'Hello there', chips: [], ...overrides,
})

function stubBots(messages: BotChatMessage[]): ComputerBots {
  const none = vi.fn(async () => { throw new Error('unused') })
  return {
    chat: vi.fn(async () => ({ messages })), send: none, stop: none, stopWork: none, markRead: vi.fn(async () => undefined), answer: none,
    get: vi.fn(async () => { throw new Error('offline') }), pause: none, resume: none, create: none, cancelReminder: none, memory: none,
    forgetMemory: none, attachment: none, removeSchedule: none, revokePermission: none,
  } as ComputerBots
}

/** The computer's voice, which never sends a clip: the read stays loading until stopped. */
function fakeSpeech() {
  const reads: { text: string; signal?: AbortSignal }[] = []
  const unused = vi.fn(async () => { throw new Error('unused') })
  const speech = {
    options: unused, choose: unused, download: unused, startRecording: vi.fn(),
    speak: vi.fn((text: string, options: { signal?: AbortSignal }) => {
      reads.push({ text, signal: options.signal })
      return new Promise<void>(() => undefined)
    }),
  } as unknown as ComputerSpeech
  return { speech, reads }
}

/** The phone's own voice. */
const spoken: string[] = []
class Utterance { onend?: () => void; onerror?: () => void; onstart?: () => void; constructor(public text: string) {} }

const chat = [
  message(),
  message({ seq: 2, id: 'o1', author: 'owner', text: 'Thanks' }),
]
const article = (id: string) => document.querySelector<HTMLElement>(`[data-message-id="${id}"]`)!
const tools = (id: string) => article(id).querySelector<HTMLElement>('.bot-msg__tools')!

function longPress(target: Element) {
  vi.useFakeTimers()
  fireEvent.touchStart(target, { touches: [{ identifier: 0, clientX: 80, clientY: 80 }] })
  act(() => { vi.advanceTimersByTime(LONG_PRESS_MS + 10) })
  fireEvent.touchEnd(target, { touches: [], changedTouches: [{ identifier: 0 }] })
  fireEvent.click(target, { detail: 1 })
  vi.useRealTimers()
}

beforeEach(() => {
  installMatchMedia()
  spoken.length = 0
  vi.stubGlobal('SpeechSynthesisUtterance', Utterance)
  vi.stubGlobal('speechSynthesis', { speak: (utterance: Utterance) => { spoken.push(utterance.text); utterance.onstart?.() }, cancel: vi.fn(), pause: vi.fn(), resume: vi.fn(), getVoices: () => [] })
})
afterEach(() => {
  readAloud.stop()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('read aloud in a bot chat', () => {
  it('a bot reply’s tools read it with the chosen computer’s voice; a second tap stops it', async () => {
    const { speech, reads } = fakeSpeech()
    render(<BotChat bot={bot('bot-read-1')} bots={stubBots(chat)} speech={speech} />)
    await screen.findByText('Hello there')
    // The owner's own messages have no Read aloud, as on the desktop.
    expect(within(tools('o1')).queryByRole('button', { name: 'Read aloud' })).toBeNull()

    const button = within(tools('m1')).getByRole('button', { name: 'Read aloud' })
    expect(button.className).toBe('bot-reply-button')
    fireEvent.click(button)
    expect(reads.map((read) => read.text)).toEqual(['Hello there'])
    // Loading: the same button now stops, and the bar shows what is read.
    const stop = within(tools('m1')).getByRole('button', { name: 'Stop reading' })
    expect(stop.getAttribute('data-read-aloud')).toBe('loading')
    expect(screen.getByRole('region', { name: 'Read aloud' })).toBeTruthy()
    // Its tools stay in view while it reads (a finger has no hover): bots.css shows them while not idle.
    expect(tools('m1').querySelector('[data-read-aloud]:not([data-read-aloud="idle"])')).toBe(stop)

    fireEvent.click(stop)
    expect(reads[0]!.signal?.aborted).toBe(true)
    expect(within(tools('m1')).getByRole('button', { name: 'Read aloud' })).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Read aloud' })).toBeNull()
  })

  it('without a computer voice the phone reads it, showing it playing', async () => {
    render(<BotChat bot={bot('bot-read-2')} bots={stubBots(chat)} />)
    await screen.findByText('Hello there')
    fireEvent.click(within(tools('m1')).getByRole('button', { name: 'Read aloud' }))
    expect(spoken).toEqual(['Hello there'])
    expect(within(tools('m1')).getByRole('button', { name: 'Stop reading' }).getAttribute('data-read-aloud')).toBe('playing')
  })

  it('a long press on a bot reply offers Read aloud in the selection bar, not on the owner’s messages', async () => {
    const { speech, reads } = fakeSpeech()
    render(<BotChat bot={bot('bot-read-3')} bots={stubBots(chat)} speech={speech} />)
    await screen.findByText('Hello there')

    longPress(within(article('o1')).getByText('Thanks'))
    const ownerBar = screen.getByRole('toolbar', { name: 'Selected messages' })
    expect(within(ownerBar).queryByRole('button', { name: 'Read aloud' })).toBeNull()
    fireEvent.click(within(ownerBar).getByRole('button', { name: 'Cancel selection' }))

    longPress(within(article('m1')).getByText('Hello there'))
    const bar = screen.getByRole('toolbar', { name: 'Selected messages' })
    const read = within(bar).getByRole('button', { name: 'Read aloud' })
    // A full touch target, like the bar's other buttons.
    expect(read.className).toBe('m-selection-bar__button')
    fireEvent.click(read)
    expect(reads.map((entry) => entry.text)).toEqual(['Hello there'])
    // The tap ends the selection; the reply's own tools show the read and stop it.
    expect(screen.queryByRole('toolbar', { name: 'Selected messages' })).toBeNull()
    expect(within(tools('m1')).getByRole('button', { name: 'Stop reading' })).toBeTruthy()

    // Selected again while it reads, the bar offers Stop.
    longPress(within(article('m1')).getByText('Hello there'))
    fireEvent.click(within(screen.getByRole('toolbar', { name: 'Selected messages' })).getByRole('button', { name: 'Stop reading' }))
    expect(reads[0]!.signal?.aborted).toBe(true)
  })

  it('another chat opened while a voice is being chosen drops the read that asked for it', async () => {
    const { speech, reads } = fakeSpeech()
    vi.mocked(speech.speak).mockImplementationOnce(async (text) => {
      reads.push({ text })
      throw new SpeechError('no_model', 'Choose a voice')
    })
    vi.spyOn(speech, 'options').mockResolvedValue({ kind: 'readAloud', selection: null, providers: [], local: [] })
    const { rerender } = render(<BotChat bot={bot('bot-read-4')} bots={stubBots(chat)} speech={speech} />)
    await screen.findByText('Hello there')
    fireEvent.click(within(tools('m1')).getByRole('button', { name: 'Read aloud' }))
    await waitFor(() => expect(readAloud.get().chooser?.key).toBe('bot:m1'))
    // A link opens another bot's chat on the same computer, with the chooser still up.
    rerender(<BotChat bot={bot('bot-read-5')} bots={stubBots([message({ text: 'Other bot' })])} speech={speech} />)
    expect(readAloud.get().chooser).toBeNull()
    // Choosing later reads nothing from the first chat.
    readAloud.chosen()
    expect(reads).toHaveLength(1)
  })

  it('bots.css keeps a reading reply’s tools shown', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/ui/bots/bots.css'), 'utf8')
    expect(css).toMatch(/\.bot-msg__tools:has\(\[data-read-aloud\]:not\(\[data-read-aloud="idle"\]\)\) \{ clip-path: none; \}/)
  })
})
