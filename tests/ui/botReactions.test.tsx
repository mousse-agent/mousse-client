import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installMatchMedia } from './helpers'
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
    chat: vi.fn(async () => ({ messages: [] })), send: none, stop: none, stopWork: none, markRead: vi.fn(async () => undefined), answer: none,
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
    const before = journal.stamp()
    journal.lose('b', 'm1')
    expect(journal.get('b', 'm1')?.phase).toBe('lost')
    // A page read before the loss says nothing; one read after settles it.
    journal.settleFromChat('b', [{ id: 'm1' }], before)
    expect(journal.get('b', 'm1')).toBeDefined()
    journal.settleFromChat('b', [{ id: 'm1' }], journal.stamp())
    expect(journal.get('b', 'm1')).toBeUndefined()
    journal.begin('b', 'm1', null)
    expect(journal.shown('b', row)).toBeUndefined()
    journal.settle('b', 'm1')
    expect(journal.shown('b', row)).toBe('😂')
  })

  it('keeps a confirmed pick over a page that began before the confirmation', () => {
    const journal = new ReactionJournal(memoryStorage())
    journal.begin('b', 'm1', '🔥')
    const staleRead = journal.stamp()
    journal.confirm('b', 'm1', '🔥')
    const stale = [message({ reaction: '😂' })]
    // A page whose read began before the confirmation arrives after it: it neither undoes nor settles it.
    expect(journal.guard('b', stale, staleRead)[0]!.reaction).toBe('🔥')
    journal.settleFromChat('b', stale, staleRead)
    expect(journal.get('b', 'm1')?.phase).toBe('confirmed')
    // One read after it settles it and is taken as it is.
    const fresh = [message({ reaction: '🔥' })]
    const freshRead = journal.stamp()
    expect(journal.guard('b', fresh, freshRead)).toEqual(fresh)
    journal.settleFromChat('b', fresh, freshRead)
    expect(journal.get('b', 'm1')).toBeUndefined()
    // A removal confirmed later drops a stale reaction too.
    journal.begin('b', 'm1', null)
    const read = journal.stamp()
    journal.confirm('b', 'm1', null)
    expect(journal.guard('b', fresh, read)[0]!.reaction).toBeUndefined()
  })

  it('expires picks no page settles, so stuck ones never block new reactions', () => {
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
    again.settleFromChat('b', [{ id: 'm0' }], 1)
    expect(again.get('b', 'm0')).toBeUndefined()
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

describe('reacting in a bot chat', () => {
  it('picks from the grid, shows it at once, announces sending then confirmed, and gives the focus back', async () => {
    let resolve!: (value: BotChatMessage) => void
    const react = vi.fn(() => new Promise<BotChatMessage>((done) => { resolve = done }))
    const bots = stubBots({ chat: vi.fn(async () => ({ messages: [message({ reaction: '😂' })] })), canReact: async () => true, react })
    render(<BotChat bot={bot('bot-react-1')} bots={bots} />)
    expect(await screen.findByRole('button', { name: 'Your reaction 😂. Remove it' })).toBeTruthy()
    const add = await screen.findByRole('button', { name: 'Add reaction' })
    fireEvent.click(add)
    const picker = screen.getByRole('group', { name: 'React to this message' })
    expect(within(picker).getByRole('button', { name: 'Remove your reaction 😂' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(within(picker).getByRole('button', { name: 'More reactions' }))
    fireEvent.click(within(picker).getByRole('button', { name: 'React 🔥' }))
    expect(react).toHaveBeenCalledWith('bot-react-1', 'm1', '🔥')
    expect(screen.getByRole('button', { name: 'Your reaction 🔥, waiting for the computer. Remove it' })).toBeTruthy()
    expect(liveRegion().textContent).toContain('Sending reaction 🔥')
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add reaction' })))
    resolve(message({ reaction: '🔥' }))
    await waitFor(() => expect(liveRegion().textContent).toContain('Reacted 🔥'))
    expect(reactionJournal.get('bot-react-1', 'm1')?.phase).toBe('confirmed')
    expect(screen.getByRole('button', { name: 'Your reaction 🔥. Remove it' })).toBeTruthy()
  })

  it('re-announces the same words, and Escape closes the picker back to Add reaction', async () => {
    const react = vi.fn(async (_botId: string, _messageId: string, emoji: string | null) => message(emoji ? { reaction: emoji } : {}))
    const bots = stubBots({ chat: vi.fn(async () => ({ messages: [message()] })), canReact: async () => true, react })
    render(<BotChat bot={bot('bot-react-4')} bots={bots} />)
    const add = await screen.findByRole('button', { name: 'Add reaction' })
    fireEvent.click(add)
    fireEvent.click(screen.getByRole('button', { name: 'React 👍' }))
    await waitFor(() => expect(liveRegion().textContent).toContain('Reacted 👍'))
    const first = liveRegion().textContent
    fireEvent.click(screen.getByRole('button', { name: 'Your reaction 👍. Remove it' }))
    await waitFor(() => expect(liveRegion().textContent).toContain('Reaction removed'))
    fireEvent.click(screen.getByRole('button', { name: 'Add reaction' }))
    fireEvent.click(screen.getByRole('button', { name: 'React 👍' }))
    await waitFor(() => expect(liveRegion().textContent).toContain('Reacted 👍'))
    expect(first).toContain('Reacted 👍')
    // The same words twice in a row still change the region's text.
    const once = nextAnnouncement({ text: '', count: 0 }, 'Reaction not saved')
    const twice = nextAnnouncement(once, 'Reaction not saved')
    expect(announcementText(twice)).not.toBe(announcementText(once))
    expect(announcementText(nextAnnouncement(twice, 'Reacted 👍'))).toBe(announcementText(twice).replace('Reaction not saved', 'Reacted 👍'))
    fireEvent.click(screen.getByRole('button', { name: 'Add reaction' }))
    fireEvent.keyDown(screen.getByRole('group', { name: 'React to this message' }), { key: 'Escape' })
    expect(screen.queryByRole('group', { name: 'React to this message' })).toBeNull()
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add reaction' })))
  })

  it('reads the chat again after a lost answer, and drops a refused pick', async () => {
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
    // Nothing about the bot changed, yet the chat is read again, and that page says how the pick ended.
    await waitFor(() => expect(bots.chat).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(reactionJournal.get('bot-react-2', 'm1')).toBeUndefined())
    expect(react).toHaveBeenCalledTimes(1)
    fireEvent.click(second!)
    fireEvent.click(screen.getByRole('button', { name: 'React ❤️' }))
    await waitFor(() => expect(liveRegion().textContent).toContain('Reaction not saved'))
    expect(screen.queryByRole('button', { name: /Your reaction ❤️/ })).toBeNull()
    // A failed reaction is a toast, not a line in the chat.
    expect(within(screen.getByRole('region', { name: 'Notifications' })).getByRole('alert').textContent).toContain('This message is gone.')
  })

  it('keeps a confirmed reaction when an older page lands after the confirmation', async () => {
    let releaseStale!: () => void
    let reads = 0
    const chat = vi.fn(async () => {
      reads += 1
      if (reads === 2) await new Promise<void>((done) => { releaseStale = done })
      return { messages: [message({ reaction: '😂' })] }
    })
    const react = vi.fn(async () => message({ reaction: '🔥' }))
    const bots = stubBots({ chat, canReact: async () => true, react })
    const { rerender } = render(<BotChat bot={bot('bot-react-5')} bots={bots} />)
    await screen.findByRole('button', { name: 'Your reaction 😂. Remove it' })
    // A second read starts (the bot's summary changed) and is slow; the reaction is confirmed meanwhile.
    rerender(<BotChat bot={{ ...bot('bot-react-5'), unread: 1 }} bots={bots} />)
    await waitFor(() => expect(chat).toHaveBeenCalledTimes(2))
    fireEvent.click(screen.getByRole('button', { name: 'Add reaction' }))
    fireEvent.click(screen.getByRole('button', { name: 'React 👍' }))
    await screen.findByRole('button', { name: 'Your reaction 🔥. Remove it' })
    releaseStale()
    await waitFor(() => expect(reads).toBe(2))
    await new Promise((done) => setTimeout(done, 20))
    expect(screen.getByRole('button', { name: 'Your reaction 🔥. Remove it' })).toBeTruthy()
    expect(reactionJournal.get('bot-react-5', 'm1')?.phase).toBe('confirmed')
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
  const strip = () => screen.queryByRole('group', { name: 'React to this message' })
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

  it('a long press on one bot message offers the reactions; a pick reacts and ends the selection', async () => {
    const react = vi.fn(async (_botId: string, _messageId: string, emoji: string | null) => message(emoji ? { reaction: emoji } : {}))
    const bots = stubBots({ chat: vi.fn(async () => ({ messages: chat })), canReact: async () => true, react })
    render(<BotChat bot={bot('bot-tools-2')} bots={bots} />)
    await screen.findAllByRole('button', { name: 'Add reaction' })
    expect(strip()).toBeNull()
    longPress(within(article('m1')).getByText('Hello'))
    expect(screen.getByText('1 selected')).toBeTruthy()
    const picker = within(article('m1')).getByRole('group', { name: 'React to this message' })
    // The focus stays where it was: the strip came from a finger, not from Add reaction.
    expect(picker.contains(document.activeElement)).toBe(false)
    // Taps in the strip are its own, not taps that change the selection.
    const more = within(picker).getByRole('button', { name: 'More reactions' })
    fireEvent.touchStart(more, { touches: [{ identifier: 0, clientX: 80, clientY: 120 }] })
    fireEvent.touchEnd(more, { touches: [], changedTouches: [{ identifier: 0 }] })
    tap(more)
    expect(screen.getByText('1 selected')).toBeTruthy()
    tap(within(picker).getByRole('button', { name: 'React 🔥' }))
    expect(react).toHaveBeenCalledWith('bot-tools-2', 'm1', '🔥')
    expect(screen.queryByText('1 selected')).toBeNull()
    expect(strip()).toBeNull()
    await screen.findByRole('button', { name: 'Your reaction 🔥. Remove it' })
    // Picking the same one again removes it, as from Add reaction.
    longPress(within(article('m1')).getByText('Hello'))
    tap(within(article('m1')).getByRole('button', { name: 'More reactions' }))
    tap(within(article('m1')).getByRole('button', { name: 'Remove your reaction 🔥' }))
    expect(react).toHaveBeenLastCalledWith('bot-tools-2', 'm1', null)
    expect(strip()).toBeNull()
    // Escape ends the selection, and the strip with it.
    longPress(within(article('m2')).getByText('Second'))
    expect(within(article('m2')).getByRole('group', { name: 'React to this message' })).toBeTruthy()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByText('1 selected')).toBeNull()
    expect(strip()).toBeNull()
  })

  it('takes the first tap on the strip after a long press the browser sent no click for', async () => {
    const react = vi.fn(async (_botId: string, _messageId: string, emoji: string | null) => message(emoji ? { reaction: emoji } : {}))
    const bots = stubBots({ chat: vi.fn(async () => ({ messages: chat })), canReact: async () => true, react })
    render(<BotChat bot={bot('bot-tools-5')} bots={bots} />)
    await screen.findAllByRole('button', { name: 'Add reaction' })
    // Held and lifted with no click after it, as Android often does.
    const hello = within(article('m1')).getByText('Hello')
    vi.useFakeTimers()
    fireEvent.touchStart(hello, { touches: [{ identifier: 0, clientX: 80, clientY: 80 }] })
    act(() => { vi.advanceTimersByTime(LONG_PRESS_MS + 10) })
    fireEvent.touchEnd(hello, { touches: [], changedTouches: [{ identifier: 0 }] })
    vi.useRealTimers()
    const first = within(article('m1')).getAllByRole('button', { name: /^React / })[0]!
    fireEvent.touchStart(first, { touches: [{ identifier: 0, clientX: 80, clientY: 120 }] })
    fireEvent.touchEnd(first, { touches: [], changedTouches: [{ identifier: 0 }] })
    tap(first)
    expect(react).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('1 selected')).toBeNull()
  })

  it('gives a keyboard’s focus back to Add reaction when the strip closes from inside it', async () => {
    const bots = stubBots({ chat: vi.fn(async () => ({ messages: chat })), canReact: async () => true, react: vi.fn() })
    render(<BotChat bot={bot('bot-tools-6')} bots={bots} />)
    await screen.findAllByRole('button', { name: 'Add reaction' })
    fireEvent.click(within(article('m1')).getByRole('button', { name: 'Select message' }))
    const picker = within(article('m1')).getByRole('group', { name: 'React to this message' })
    fireEvent.keyDown(document.body, { key: 'Tab' })
    within(picker).getByRole('button', { name: 'More reactions' }).focus()
    fireEvent.click(within(picker).getByRole('button', { name: 'More reactions' }))
    expect(picker.contains(document.activeElement)).toBe(true)
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(strip()).toBeNull()
    await waitFor(() => expect(document.activeElement).toBe(within(article('m1')).getByRole('button', { name: 'Add reaction' })))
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
