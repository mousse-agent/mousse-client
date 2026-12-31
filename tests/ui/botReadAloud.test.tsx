import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installMatchMedia } from './helpers'
import { fakeFollow } from '../../src/ui/dev/fakeFollow'
import { LONG_PRESS_MS } from '../../src/ui/components/MessageSelection'
import type { BotChatMessage, ComputerBots, ListBot } from '../../src/connection/bots'
import { SpeechError, type ComputerSpeech } from '../../src/connection/speech'
import { BotChat } from '../../src/ui/bots/BotChat'
import { NO_COMPUTER_READ_MESSAGE, readAloud } from '../../src/ui/speech/readAloud'

const bot = (id: string): ListBot => ({
  id, name: 'Pip', description: '', look: { colour: 'amber', accessory: 'none' }, state: 'idle', stateText: '', unread: 0, createdAt: '2026-11-01T00:00:00.000Z',
})

const message = (overrides: Partial<BotChatMessage> = {}): BotChatMessage => ({
  seq: 1, id: 'm1', at: '2026-11-12T10:00:00.000Z', author: 'bot', kind: 'text', text: 'Hello there', chips: [], ...overrides,
})

function stubBots(messages: BotChatMessage[]): ComputerBots {
  const none = vi.fn(async () => { throw new Error('unused') })
  return {
    ...fakeFollow, chat: vi.fn(async () => ({ messages })), send: none, stop: none, retry: none, stopWork: none, markRead: vi.fn(async () => undefined), answer: none,
    get: vi.fn(async () => { throw new Error('offline') }), pause: none, resume: none, create: none, cancelReminder: none, memory: none,
    forgetMemory: none, attachment: none, removeSchedule: none, setSchedulePaused: none, restoreReminder: none, revokePermission: none,
  } as ComputerBots
}

/** The computer's voice, which never sends a clip: the read stays loading until stopped. */
function fakeSpeech() {
  const reads: { text: string; signal?: AbortSignal }[] = []
  const unused = () => vi.fn(async () => { throw new Error('unused') })
  const speech = {
    options: unused(), choose: unused(), download: unused(), startRecording: vi.fn(),
    speak: vi.fn((text: string, options: { signal?: AbortSignal }) => {
      reads.push({ text, signal: options.signal })
      return new Promise<void>(() => undefined)
    }),
  } as unknown as ComputerSpeech
  return { speech, reads }
}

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
  // The phone never speaks with its own voice: a test fails if anything reaches for it.
  vi.stubGlobal('speechSynthesis', { speak: () => { throw new Error('the phone voice was used') }, cancel: vi.fn(), pause: vi.fn(), resume: vi.fn(), getVoices: () => [] })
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

    fireEvent.click(stop)
    expect(reads[0]!.signal?.aborted).toBe(true)
    expect(within(tools('m1')).getByRole('button', { name: 'Read aloud' })).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Read aloud' })).toBeNull()
  })

  it('without a computer voice it says no computer can read it, and the phone reads nothing', async () => {
    render(<BotChat bot={bot('bot-read-2')} bots={stubBots(chat)} />)
    await screen.findByText('Hello there')
    fireEvent.click(within(tools('m1')).getByRole('button', { name: 'Read aloud' }))
    expect(readAloud.get().hint?.message).toBe(NO_COMPUTER_READ_MESSAGE)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(within(tools('m1')).getByRole('button', { name: 'Read aloud' }).getAttribute('data-read-aloud')).toBe('idle')
    expect(screen.queryByRole('region', { name: 'Read aloud' })).toBeNull()
  })

  it('a long press on a bot reply offers Read aloud by the thumb, not on the owner’s messages', async () => {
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
    // With its name under it, as the bar's other actions, in the message box's place.
    expect(read.className).toBe('m-message-dock__action')
    expect(read).toHaveTextContent('Read aloud')
    expect(bar.closest('.m-thread__composer')).not.toBeNull()
    fireEvent.click(read)
    expect(reads.map((entry) => entry.text)).toEqual(['Hello there'])
    // The tap ends the selection; the bar over the message box shows the read and stops it.
    expect(screen.queryByRole('toolbar', { name: 'Selected messages' })).toBeNull()
    expect(within(screen.getByRole('region', { name: 'Read aloud' })).getByRole('button', { name: 'Stop reading' })).toBeTruthy()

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

  it('the reply’s tools and the selection bar read the same words, without the cards’ plain fallback', async () => {
    const { speech, reads } = fakeSpeech()
    const watcher = { type: 'watcher' as const, watcherId: 'w1', title: 'Wait for deploy', command: 'gh run watch' }
    const reply = message({ id: 'b1', text: 'Watching it now.\n\nBackground: Wait for deploy · gh run watch', plainFrom: 16, cards: [watcher] })
    render(<BotChat bot={bot('bot-read-6')} bots={stubBots([reply])} speech={speech} />)
    await screen.findByText('Watching it now.')
    fireEvent.click(within(tools('b1')).getByRole('button', { name: 'Read aloud' }))
    fireEvent.click(within(tools('b1')).getByRole('button', { name: 'Stop reading' }))
    longPress(within(article('b1')).getByText('Watching it now.'))
    fireEvent.click(within(screen.getByRole('toolbar', { name: 'Selected messages' })).getByRole('button', { name: 'Read aloud' }))
    expect(reads.map((read) => read.text)).toEqual(['Watching it now.', 'Watching it now.'])
  })

  it('a voice chosen after its chooser was cancelled does not read the next message that asks for one', async () => {
    const { speech, reads } = fakeSpeech()
    const noModel = async (text: string) => {
      reads.push({ text })
      throw new SpeechError('no_model', 'Choose a voice')
    }
    vi.mocked(speech.speak).mockImplementationOnce(noModel).mockImplementationOnce(noModel)
    const model = { providerId: 'openai', providerLabel: 'OpenAI', modelId: 'tts-1', label: 'TTS 1' }
    vi.spyOn(speech, 'options').mockResolvedValue({ kind: 'readAloud', selection: null, providers: [model], local: [] })
    // The first choice is still saving on the computer when its chooser is cancelled.
    let saved!: () => void
    vi.spyOn(speech, 'choose').mockImplementationOnce(() => new Promise((resolve) => {
      saved = () => resolve({ source: 'provider', providerId: 'openai', modelId: 'tts-1', label: 'TTS 1' })
    }))
    const two = [message(), message({ seq: 2, id: 'm2', text: 'Second reply' })]
    render(<BotChat bot={bot('bot-read-7')} bots={stubBots(two)} speech={speech} />)
    await screen.findByText('Second reply')

    fireEvent.click(within(tools('m1')).getByRole('button', { name: 'Read aloud' }))
    await waitFor(() => expect(readAloud.get().chooser?.key).toBe('bot:m1'))
    // A tap on a ready voice saves it and goes on at once.
    fireEvent.click(await screen.findByRole('radio', { name: /TTS 1/ }))
    await waitFor(() => expect(speech.choose).toHaveBeenCalledTimes(1))
    act(() => readAloud.closeChooser())

    // Another reply asks for a voice; then the first choice lands.
    fireEvent.click(within(tools('m2')).getByRole('button', { name: 'Read aloud' }))
    await waitFor(() => expect(readAloud.get().chooser?.key).toBe('bot:m2'))
    await act(async () => { saved(); await Promise.resolve() })
    // The second reply still waits in its own chooser, and nothing more was read.
    expect(readAloud.get().chooser?.key).toBe('bot:m2')
    expect(reads.map((read) => read.text)).toEqual(['Hello there', 'Second reply'])
  })

  it('nothing covers a reply while it is read: the bar over the message box is all that shows, and its words go to the reply', async () => {
    const { speech } = fakeSpeech()
    const scrolled = vi.fn()
    const before = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = function (this: Element, options) { scrolled(this.getAttribute('data-message-id'), options) }
    try {
      render(<BotChat bot={bot('bot-read-8')} bots={stubBots(chat)} speech={speech} />)
      await screen.findByText('Hello there')
      longPress(within(article('m1')).getByText('Hello there'))
      fireEvent.click(within(screen.getByRole('toolbar', { name: 'Selected messages' })).getByRole('button', { name: 'Read aloud' }))
      // Its tools stay out of sight, as every message's do for a finger.
      const css = readFileSync(resolve(process.cwd(), 'src/ui/bots/bots.css'), 'utf8')
      expect(css).not.toMatch(/\.bot-msg__tools:has\(/)
      expect(tools('m1').matches('.bot-msg__tools:not(:focus-within)')).toBe(true)

      const bar = screen.getByRole('region', { name: 'Read aloud' })
      expect(within(bar).getByRole('status')).toHaveTextContent('Loading voice')
      fireEvent.click(within(bar).getByRole('button', { name: 'Go to the message being read: Hello there' }))
      await waitFor(() => expect(scrolled).toHaveBeenCalledWith('m1', { block: 'center' }))
      expect(article('m1')).toHaveAttribute('data-quote-shown')

      // Selected words read aloud belong to no message: their bar only says what is read.
      act(() => { readAloud.stop(); readAloud.toggle(speech, 'selection', 'there') })
      expect(within(screen.getByRole('region', { name: 'Read aloud' })).queryByRole('button', { name: /^Go to/ })).toBeNull()
    } finally {
      Element.prototype.scrollIntoView = before
    }
  })
})
