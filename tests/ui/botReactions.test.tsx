import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installMatchMedia } from './helpers'
import { fakeFollow, refreshChats } from '../../src/ui/dev/fakeFollow'
import { LONG_PRESS_MS } from '../../src/ui/components/MessageSelection'
import { BotReactionUncertainError, parseBotMessage, SessionBots, type BotChatMessage, type ComputerBots, type ListBot } from '../../src/connection/bots'
import { BotCards } from '../../src/ui/bots/BotCards'
import { BotChat } from '../../src/ui/bots/BotChat'
import { ToastHost } from '../../src/ui/toast/ToastHost'
import {
  announcementText,
  nextAnnouncement,
  MAX_PENDING_PER_BOT,
  MAX_SAVED_BYTES,
  PENDING_LIFETIME_MS,
  ReactionJournal,
  reactionJournal,
  STORAGE_KEY,
  toggled,
  utf8Bytes,
} from '../../src/ui/bots/reactionJournal'

function memoryStorage(): Storage {
  const entries = new Map<string, string>()
  return {
    get length() { return entries.size },
    key: (index) => [...entries.keys()][index] ?? null,
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => void entries.set(key, String(value)),
    removeItem: (key) => void entries.delete(key),
    clear: () => entries.clear(),
  }
}

const bot = (id: string): ListBot => ({
  id, name: 'Pip', description: '', look: { colour: 'amber', accessory: 'none' }, state: 'idle', stateText: '', unread: 0, createdAt: '2026-11-01T00:00:00.000Z',
})

const message = (overrides: Partial<BotChatMessage> = {}): BotChatMessage => ({
  seq: 1, id: 'm1', at: '2026-11-12T10:00:00.000Z', author: 'bot', kind: 'text', text: 'Hello', chips: [], ...overrides,
})

function stubBots(overrides: Partial<ComputerBots>): ComputerBots {
  const none = vi.fn(async () => { throw new Error('unused') })
  return {
    ...fakeFollow, chat: vi.fn(async () => ({ messages: [] })), send: none, stop: none, stopWork: none, markRead: vi.fn(async () => undefined), answer: none,
    get: vi.fn(async () => { throw new Error('offline') }), pause: none, resume: none, create: none, cancelReminder: none, memory: none,
    forgetMemory: none, attachment: none, removeSchedule: none, revokePermission: none,
    ...overrides,
  } as ComputerBots
}

const liveRegion = () => document.querySelector('[role="status"][aria-live="polite"]')!

beforeEach(() => installMatchMedia())

describe('reaction journal', () => {
  it('toggles, overlays, settles, and never resends a lost pick', () => {
    expect(toggled('👍', '👍')).toBeNull()
    expect(toggled('👍', '❤️')).toBe('❤️')
    const journal = new ReactionJournal(memoryStorage())
    const row = { id: 'm1', reaction: '😂' }
    expect(journal.shown('b', row)).toBe('😂')
    expect(journal.begin('b', 'm1', '👍')).toBe(true)
    expect(journal.shown('b', row)).toBe('👍')
    // One on its way blocks another for the same message.
    expect(journal.begin('b', 'm1', '❤️')).toBe(false)
    // The chat settles only a pick whose answer was lost, in its own chat.
    journal.settleLost('b')
    expect(journal.get('b', 'm1')?.phase).toBe('sending')
    journal.lose('b', 'm1')
    expect(journal.get('b', 'm1')?.phase).toBe('lost')
    expect(journal.shown('b', row)).toBe('👍')
    expect([journal.lost('b'), journal.lost('other')]).toEqual([true, false])
    journal.settleLost('other')
    expect(journal.get('b', 'm1')).toBeDefined()
    journal.settleLost('b')
    expect(journal.get('b', 'm1')).toBeUndefined()
    journal.begin('b', 'm1', null)
    expect(journal.shown('b', row)).toBeUndefined()
    journal.settle('b', 'm1')
    expect(journal.shown('b', row)).toBe('😂')
  })

  it('expires picks no chat settles, so stuck ones never block new reactions', () => {
    const journal = new ReactionJournal(memoryStorage(), 0)
    for (let index = 0; index < MAX_PENDING_PER_BOT; index += 1) {
      journal.begin('b', `gone${index}`, '👍', 0)
      journal.lose('b', `gone${index}`, 0)
    }
    expect(journal.begin('b', 'new', '👍', 1)).toBe(false)
    expect(journal.begin('b', 'new', '👍', PENDING_LIFETIME_MS)).toBe(true)
    expect(journal.get('b', 'gone0')).toBeUndefined()
  })

  it('caps pending picks per bot and keeps them, as lost, across a restart', () => {
    const storage = memoryStorage()
    const journal = new ReactionJournal(storage)
    for (let index = 0; index < MAX_PENDING_PER_BOT; index += 1) expect(journal.begin('b', `m${index}`, '👍')).toBe(true)
    expect(journal.begin('b', 'extra', '👍')).toBe(false)
    expect(journal.begin('other', 'm1', '👍')).toBe(true)
    const again = new ReactionJournal(storage)
    expect(again.get('b', 'm0')).toMatchObject({ emoji: '👍', phase: 'lost' })
    again.settleLost('b')
    expect(again.get('b', 'm0')).toBeUndefined()
    expect(again.get('other', 'm1')).toBeDefined()
    storage.setItem(STORAGE_KEY, '{broken')
    expect(new ReactionJournal(storage).get('b', 'm1')).toBeUndefined()
  })

  it('restores at most the per-bot limit, newest kept, and saves within the byte cap in UTF-8', () => {
    const storage = memoryStorage()
    storage.setItem(STORAGE_KEY, JSON.stringify(Array.from({ length: 40 }, (_, index) => ({ botId: 'b', messageId: `m${index}`, emoji: '👍' }))))
    const restored = new ReactionJournal(storage)
    expect(restored.get('b', 'm39')).toBeDefined()
    expect(restored.get('b', 'm8')).toBeDefined()
    expect(restored.get('b', 'm7')).toBeUndefined()
    const wide = memoryStorage()
    const journal = new ReactionJournal(wide)
    // Emoji take more UTF-8 bytes than UTF-16 characters.
    for (let index = 0; index < 60; index += 1) journal.begin(`bot${index % 2}`, `${'🙂'.repeat(40)}${index}`, '🎉')
    const saved = wide.getItem(STORAGE_KEY)!
    expect(utf8Bytes(saved)).toBeLessThanOrEqual(MAX_SAVED_BYTES)
    expect(utf8Bytes(saved)).toBeGreaterThan(saved.length)
  })
})

describe('bots.chat.react over a session', () => {
  it('reads the bot method versions in net.info and tells a refusal from a lost answer', async () => {
    const rpc = vi.fn(async (method: string, params: Record<string, unknown>) => {
      // As the desktop answers: `remote` lists other methods, `bots` versions each bot method.
      if (method === 'net.info') return { remote: ['threads.rename'], bots: { 'bots.chat.list': 1, 'bots.chat.react': 1 }, access: 1 }
      if (params.messageId === 'gone') throw Object.assign(new Error('x'), { code: 'stream_unknown' })
      if (params.messageId === 'lost') throw Object.assign(new Error('x'), { code: 'deadline_exceeded' })
      return { message: { seq: 1, id: params.messageId, author: 'bot', text: 'Hi', reaction: params.emoji } }
    })
    const bots = new SessionBots(rpc)
    expect(await bots.canReact()).toBe(true)
    expect((await bots.react('b', 'm1', '👍')).reaction).toBe('👍')
    expect(rpc).toHaveBeenCalledWith('bots.chat.react', { botId: 'b', messageId: 'm1', emoji: '👍' }, expect.objectContaining({ idem: expect.any(String) }))
    await expect(bots.react('b', 'gone', null)).rejects.toThrow('This message is gone.')
    await expect(bots.react('b', 'lost', '👍')).rejects.toBeInstanceOf(BotReactionUncertainError)
    expect(await new SessionBots(async () => ({ remote: ['bots.chat.react'] })).canReact()).toBe(false)
    expect(await new SessionBots(async () => ({ bots: { 'bots.chat.react': 0 } })).canReact()).toBe(false)
  })

  it('asks again after a probe that failed', async () => {
    let fail = true
    const rpc = vi.fn(async () => {
      if (fail) throw Object.assign(new Error('x'), { code: 'peer_offline' })
      return { bots: { 'bots.chat.react': 1 } }
    })
    const bots = new SessionBots(rpc)
    expect(await bots.canReact()).toBe(false)
    fail = false
    expect(await bots.canReact()).toBe(true)
    expect(await bots.canReact()).toBe(true)
    expect(rpc).toHaveBeenCalledTimes(2)
  })
})

describe('offer and sandbox cards', () => {
  it('parses and draws them read-only with what to do on the computer', () => {
    const parsed = parseBotMessage({
      seq: 1, id: 'm1', author: 'bot', text: '',
      cards: [
        { type: 'offer', offerId: 'x', message: 'Look at the build.', to: 'Juno', computer: 'Studio', state: 'delivered', sentTo: 'Juno' },
        { type: 'sandbox', computer: 'Studio', text: 'Docker isn’t running.', reason: 'missing' },
        { type: 'offer' },
      ],
    })
    expect(parsed?.cards).toHaveLength(2)
    render(<BotCards cards={parsed!.cards!} bots={stubBots({})} botId="b" messageId="m1" />)
    const offer = screen.getByTestId('bot-offer-card')
    expect(within(offer).getByText('Offer for Juno')).toBeTruthy()
    expect(within(offer).getByText('Sent to Juno')).toBeTruthy()
    expect(within(offer).getByText('Send it from your computer')).toBeTruthy()
    const sandbox = screen.getByTestId('bot-sandbox-card')
    expect(within(sandbox).getByText('Command sandbox can’t start on Studio')).toBeTruthy()
    expect(within(sandbox).getByText('Fix it or turn it off on your computer')).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
  })
})

/** The emoji for the one message selected, in the message box's place. */
const strip = () => screen.queryByRole('group', { name: 'React to this message' })
const toast = () => screen.getByRole('region', { name: 'Notifications' })

describe('reacting in a bot chat', () => {
  it('picks from all emoji, shows it at once, says sending then confirmed, and gives the focus back', async () => {
    let resolve!: (value: BotChatMessage) => void
    const react = vi.fn(() => new Promise<BotChatMessage>((done) => { resolve = done }))
    let saved = message({ reaction: '😂' })
    const bots = stubBots({ chat: vi.fn(async () => ({ messages: [saved] })), canReact: async () => true, react })
    render(<><BotChat bot={bot('bot-react-1')} bots={bots} /><ToastHost /></>)
    expect(await screen.findByRole('button', { name: 'Your reaction 😂. Remove it' })).toBeTruthy()
    const add = await screen.findByRole('button', { name: 'Add reaction' })
    add.focus()
    fireEvent.click(add)
    // Add reaction selects the message and goes to its emoji, to the one it has.
    expect(screen.getByRole('toolbar', { name: 'Selected messages' }).contains(strip())).toBe(true)
    const mine = within(strip()!).getByRole('button', { name: 'Remove your reaction 😂' })
    expect(mine.getAttribute('aria-pressed')).toBe('true')
    expect(document.activeElement).toBe(mine)
    fireEvent.click(within(strip()!).getByRole('button', { name: 'More reactions' }))
    fireEvent.click(within(screen.getByRole('dialog')).getAllByRole('button', { name: 'fire' })[0]!)
    expect(react).toHaveBeenCalledWith('bot-react-1', 'm1', '🔥')
    expect(screen.getByRole('button', { name: 'Your reaction 🔥, waiting for the computer. Remove it' })).toBeTruthy()
    expect(liveRegion().textContent).toContain('Sending reaction 🔥')
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add reaction' })))
    resolve(message({ reaction: '🔥' }))
    await waitFor(() => expect(toast()).toHaveTextContent('Reacted 🔥'))
    expect(reactionJournal.get('bot-react-1', 'm1')).toBeUndefined()
    // The computer's answer shows before the chat's live view brings the reaction, and stays once it does.
    expect(screen.getByRole('button', { name: 'Your reaction 🔥. Remove it' })).toBeTruthy()
    saved = message({ reaction: '🔥' })
    await act(refreshChats)
    expect(screen.getByRole('button', { name: 'Your reaction 🔥. Remove it' })).toBeTruthy()
  })

  it('says what was done with a way back: Undo brings back the reaction there was', async () => {
    let saved: string | undefined = '😂'
    const react = vi.fn(async (_botId: string, _messageId: string, emoji: string | null) => {
      saved = emoji ?? undefined
      return message(saved ? { reaction: saved } : {})
    })
    const bots = stubBots({ chat: vi.fn(async () => ({ messages: [message({ reaction: '😂' })] })), canReact: async () => true, react })
    render(<><BotChat bot={bot('bot-react-4')} bots={bots} /><ToastHost /></>)
    fireEvent.click(await screen.findByRole('button', { name: 'Add reaction' }))
    fireEvent.click(within(strip()!).getByRole('button', { name: 'React 👍' }))
    expect(strip()).toBeNull()
    await waitFor(() => expect(toast()).toHaveTextContent('Reacted 👍'))
    fireEvent.click(within(toast()).getByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(react).toHaveBeenLastCalledWith('bot-react-4', 'm1', '😂'))
    // Undone, it is said once, with no second Undo.
    await waitFor(() => expect(liveRegion().textContent).toContain('Reacted 😂'))
    expect(within(toast()).queryByText('Reacted 😂')).toBeNull()
    // The badge takes it away, and Undo puts it back: a slip of the thumb loses nothing.
    fireEvent.click(screen.getByRole('button', { name: 'Your reaction 😂. Remove it' }))
    await waitFor(() => expect(toast()).toHaveTextContent('Reaction removed'))
    fireEvent.click(within(toast()).getByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Your reaction 😂. Remove it' })).toBeTruthy())
    expect(react.mock.calls.map((call) => call[2])).toEqual(['👍', '😂', null, '😂'])
  })

  it('re-announces the same words, and Escape goes back to Add reaction', async () => {
    const bots = stubBots({ chat: vi.fn(async () => ({ messages: [message()] })), canReact: async () => true, react: vi.fn() })
    render(<BotChat bot={bot('bot-react-5')} bots={bots} />)
    // The same words twice in a row still change the region's text.
    const once = nextAnnouncement({ text: '', count: 0 }, 'Reaction not saved')
    const twice = nextAnnouncement(once, 'Reaction not saved')
    expect(announcementText(twice)).not.toBe(announcementText(once))
    expect(announcementText(nextAnnouncement(twice, 'Reacted 👍'))).toBe(announcementText(twice).replace('Reaction not saved', 'Reacted 👍'))
    const add = await screen.findByRole('button', { name: 'Add reaction' })
    add.focus()
    fireEvent.click(add)
    // Arrow keys move along the emoji, then the actions.
    expect(document.activeElement).toBe(within(strip()!).getByRole('button', { name: 'React 👍' }))
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' })
    expect(document.activeElement).toBe(within(strip()!).getByRole('button', { name: 'React ❤️' }))
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(strip()).toBeNull()
    expect(document.activeElement).toBe(add)
  })

  it('shows what the chat holds after a lost answer, and drops a refused pick', async () => {
    const react = vi.fn(async (_botId: string, messageId: string) => {
      if (messageId === 'm1') throw new BotReactionUncertainError()
      throw new Error('This message is gone.')
    })
    const bots = stubBots({ chat: vi.fn(async () => ({ messages: [message(), message({ seq: 2, id: 'm2', text: 'Second' })] })), canReact: async () => true, react })
    render(<><BotChat bot={bot('bot-react-2')} bots={bots} /><ToastHost /></>)
    const [first, second] = await screen.findAllByRole('button', { name: 'Add reaction' })
    fireEvent.click(first!)
    fireEvent.click(screen.getByRole('button', { name: 'React 👍' }))
    await waitFor(() => expect(liveRegion().textContent).toContain('Reaction not confirmed yet'))
    expect(screen.getByRole('button', { name: /^Your reaction 👍/ })).toBeTruthy()
    // The chat is live, so after a moment it says how the pick ended: here it never reached the computer.
    await waitFor(() => expect(reactionJournal.get('bot-react-2', 'm1')).toBeUndefined(), { timeout: 4_000 })
    expect(screen.queryByRole('button', { name: /^Your reaction 👍/ })).toBeNull()
    expect(react).toHaveBeenCalledTimes(1)
    fireEvent.click(second!)
    fireEvent.click(screen.getByRole('button', { name: 'React ❤️' }))
    await waitFor(() => expect(liveRegion().textContent).toContain('Reaction not saved'))
    expect(screen.queryByRole('button', { name: /Your reaction ❤️/ })).toBeNull()
    // A failed reaction is a toast, not a line in the chat.
    expect(within(screen.getByRole('region', { name: 'Notifications' })).getByRole('alert').textContent).toContain('This message is gone.')
  })

  it('hides reactions when the computer does not take them', async () => {
    const bots = stubBots({ chat: vi.fn(async () => ({ messages: [message({ reaction: '👍' })] })), canReact: async () => false, react: vi.fn() })
    render(<BotChat bot={bot('bot-react-3')} bots={bots} />)
    expect(await screen.findByRole('img', { name: 'Your reaction 👍' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Add reaction' })).toBeNull()
  })
})

describe('message tools and the long-press reactions', () => {
  afterEach(() => vi.useRealTimers())

  const article = (id: string) => document.querySelector<HTMLElement>(`[data-message-id="${id}"]`)!
  /** Holds a finger on a message until it is selected, then lifts it, as a phone does. */
  function longPress(target: Element) {
    vi.useFakeTimers()
    fireEvent.touchStart(target, { touches: [{ identifier: 0, clientX: 80, clientY: 80 }] })
    act(() => { vi.advanceTimersByTime(LONG_PRESS_MS + 10) })
    fireEvent.touchEnd(target, { touches: [], changedTouches: [{ identifier: 0 }] })
    fireEvent.click(target, { detail: 1 })
    vi.useRealTimers()
  }
  /** A finger's tap: unlike a keyboard's or a screen reader's click, it has a click count. */
  const tap = (target: Element) => fireEvent.click(target, { detail: 1 })

  const chat = [
    message(),
    message({ seq: 2, id: 'm2', text: 'Second' }),
    message({ seq: 3, id: 'o1', author: 'owner', text: 'Thanks' }),
  ]

  it('keeps each message’s tools out of sight and out of the layout until focused, still reached by keyboard and screen readers', async () => {
    const bots = stubBots({ chat: vi.fn(async () => ({ messages: chat })), canReact: async () => true, react: vi.fn() })
    render(<BotChat bot={bot('bot-tools-1')} bots={bots} />)
    await screen.findAllByRole('button', { name: 'Add reaction' })
    // The rules as bots.css writes them (jsdom does not load the stylesheet).
    const css = readFileSync(resolve(process.cwd(), 'src/ui/bots/bots.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    const hiding = [...css.matchAll(/([^{}]+)\{[^}]*clip-path:\s*inset\(50%\)/g)].map((rule) => rule[1]!.trim())
    expect(hiding).toEqual(['.bot-msg__tools:not(:focus-within)'])
    expect(css).toMatch(/\.bot-msg__tools \{[^}]*position: absolute/)
    // A mouse's hover shows them, as on the desktop; a finger has no hover.
    expect(css).toMatch(/@media \(hover: hover\) and \(pointer: fine\) \{\s*\.bot-msg:hover \.bot-msg__tools \{ clip-path: none; \}/)

    // Hidden, the buttons are still there with their names, and take the focus (which shows them).
    for (const id of ['m1', 'm2', 'o1']) {
      const tools = article(id).querySelector<HTMLElement>('.bot-msg__tools')!
      expect(tools.matches('.bot-msg__tools:not(:focus-within)')).toBe(true)
      const reply = within(tools).getByRole('button', { name: 'Reply' })
      expect(within(tools).getByRole('button', { name: 'Copy' })).toBeTruthy()
      expect(within(tools).getByRole('button', { name: 'Select message' })).toBeTruthy()
      reply.focus()
      expect(document.activeElement).toBe(reply)
      reply.blur()
    }
    expect(within(article('m2')).getByRole('button', { name: 'Add reaction' })).toBeTruthy()
    // With no name or label to show, a message has no row above its words.
    expect(article('m1').querySelector('.bot-msg__meta')).toBeNull()
    expect(article('m2').querySelector('.bot-msg__meta')).toBeNull()
  })

  it('a long press on one bot message brings its emoji up in the message box’s place; a pick reacts and ends the selection', async () => {
    const react = vi.fn(async (_botId: string, _messageId: string, emoji: string | null) => message(emoji ? { reaction: emoji } : {}))
    const bots = stubBots({ chat: vi.fn(async () => ({ messages: chat })), canReact: async () => true, react })
    render(<BotChat bot={bot('bot-tools-2')} bots={bots} />)
    await screen.findAllByRole('button', { name: 'Add reaction' })
    expect(strip()).toBeNull()
    longPress(within(article('m1')).getByText('Hello'))
    expect(screen.getByText('1 selected')).toBeTruthy()
    // By the thumb, however long the message is and wherever it was held; nothing is drawn in the message.
    const area = document.querySelector<HTMLElement>('.bot-chat__composer')!
    expect(area.contains(strip())).toBe(true)
    expect(area.dataset.docked).toBe('')
    expect(article('m1').contains(strip())).toBe(false)
    // The focus stays where it was: this came from a finger, not from Add reaction.
    expect(strip()!.contains(document.activeElement)).toBe(false)
    tap(within(strip()!).getByRole('button', { name: 'More reactions' }))
    expect(screen.getByText('1 selected')).toBeTruthy()
    // Closing all emoji goes back to the bar.
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }))
    expect(strip()).not.toBeNull()
    tap(within(strip()!).getByRole('button', { name: 'React ❤️' }))
    expect(react).toHaveBeenCalledWith('bot-tools-2', 'm1', '❤️')
    expect(screen.queryByText('1 selected')).toBeNull()
    expect(strip()).toBeNull()
    expect(area.dataset.docked).toBeUndefined()
    await screen.findByRole('button', { name: 'Your reaction ❤️. Remove it' })
    // Picking the same one again removes it, as from its badge.
    longPress(within(article('m1')).getByText('Hello'))
    tap(within(strip()!).getByRole('button', { name: 'Remove your reaction ❤️' }))
    expect(react).toHaveBeenLastCalledWith('bot-tools-2', 'm1', null)
    // Escape ends the selection, and the emoji with it.
    longPress(within(article('m2')).getByText('Second'))
    expect(strip()).not.toBeNull()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByText('1 selected')).toBeNull()
    expect(strip()).toBeNull()
  })

  it('the message box comes back as soon as someone goes on writing in it', async () => {
    const bots = stubBots({ chat: vi.fn(async () => ({ messages: chat })), canReact: async () => true, react: vi.fn() })
    render(<BotChat bot={bot('bot-tools-5')} bots={bots} />)
    await screen.findAllByRole('button', { name: 'Add reaction' })
    const box = document.querySelector<HTMLTextAreaElement>('.bot-chat__composer .m-composer__input')!
    box.focus()
    longPress(within(article('m1')).getByText('Hello'))
    // The keyboard that is up stays up, and typing with it goes on in the box.
    expect(document.activeElement).toBe(box)
    expect(strip()).not.toBeNull()
    fireEvent.input(box, { target: { value: 'So' } })
    expect(strip()).toBeNull()
    expect(box.value).toBe('So')
    // All emoji closed without a pick give the box its focus back, and the bar stays.
    longPress(within(article('m1')).getByText('Hello'))
    tap(within(strip()!).getByRole('button', { name: 'More reactions' }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(document.activeElement).toBe(box))
    expect(strip()).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel selection' }))
    // Going to the box does too.
    box.blur()
    longPress(within(article('m1')).getByText('Hello'))
    act(() => box.focus())
    expect(screen.queryByText('1 selected')).toBeNull()
    // So does Reply, with the box ready to write in.
    longPress(within(article('m1')).getByText('Hello'))
    box.blur()
    tap(within(screen.getByRole('toolbar', { name: 'Selected messages' })).getByRole('button', { name: 'Reply' }))
    await waitFor(() => expect(document.activeElement).toBe(box))
    expect(screen.queryByText('1 selected')).toBeNull()
  })

  it('gives a keyboard’s focus back to where it came from when the bar closes', async () => {
    const bots = stubBots({ chat: vi.fn(async () => ({ messages: chat })), canReact: async () => true, react: vi.fn() })
    render(<BotChat bot={bot('bot-tools-6')} bots={bots} />)
    await screen.findAllByRole('button', { name: 'Add reaction' })
    const select = within(article('m1')).getByRole('button', { name: 'Select message' })
    select.focus()
    fireEvent.click(select)
    // Selecting leaves the focus there, for more messages.
    expect(document.activeElement).toBe(select)
    act(() => within(strip()!).getByRole('button', { name: 'More reactions' }).focus())
    fireEvent.click(screen.getByRole('button', { name: 'Cancel selection' }))
    expect(strip()).toBeNull()
    expect(document.activeElement).toBe(select)
  })

  it('shows no strip with two messages selected, for the owner’s own message, or when reactions are off', async () => {
    const bots = stubBots({ chat: vi.fn(async () => ({ messages: chat })), canReact: async () => true, react: vi.fn() })
    const { unmount } = render(<BotChat bot={bot('bot-tools-3')} bots={bots} />)
    await screen.findAllByRole('button', { name: 'Add reaction' })
    longPress(within(article('m1')).getByText('Hello'))
    expect(strip()).not.toBeNull()
    tap(within(article('m2')).getByText('Second'))
    expect(screen.getByText('2 selected')).toBeTruthy()
    expect(strip()).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel selection' }))
    longPress(within(article('o1')).getByText('Thanks'))
    expect(screen.getByText('1 selected')).toBeTruthy()
    expect(strip()).toBeNull()
    unmount()

    const off = stubBots({ chat: vi.fn(async () => ({ messages: chat })), canReact: async () => false, react: vi.fn() })
    render(<BotChat bot={bot('bot-tools-4')} bots={off} />)
    await screen.findByText('Hello')
    longPress(within(article('m1')).getByText('Hello'))
    expect(screen.getByText('1 selected')).toBeTruthy()
    expect(strip()).toBeNull()
  })
})
