// The typing bubble of a bot chat, as the desktop draws it: it shows while the chat's turn runs, says what the bot says
// it is doing (one line, "Working…" when it says nothing), joins the bot's group above it, and still shows (and ends)
// while the lists are saved ones the computer has not replaced yet.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { installMatchMedia } from './helpers'
import { BotGoneError, parseBot, parseChatPage, type BotChatMessage, type BotChatPage, type ComputerBots, type ListBot } from '../../src/connection/bots'
import { BotChat, TURN_RECHECK_MS } from '../../src/ui/bots/BotChat'
import { withoutLiveStatus } from '../../src/connection/computerStore'
import { Outbox } from '../../src/connection/outbox'
import type { ComputerLists } from '../../src/connection/types'

beforeEach(() => installMatchMedia())

const answer: BotChatMessage = { seq: 1, id: 'm1', at: '2026-12-13T12:13:22.000Z', author: 'bot', kind: 'text', text: 'Check the compressor clutch.', chips: [] }
const asked: BotChatMessage = { seq: 2, id: 'm2', at: '2026-12-13T12:13:40.000Z', author: 'owner', kind: 'text', text: 'It worked on and off', chips: [] }
const reply: BotChatMessage = { seq: 3, id: 'm3', at: '2026-12-13T12:13:49.000Z', author: 'bot', kind: 'text', text: 'That points to the relay.', chips: [] }

const idle: ListBot = { id: 'b', name: 'Chat', description: '', look: { colour: 'amber', accessory: 'none' }, state: 'idle', stateText: '', unread: 0, createdAt: '2026-11-01T00:00:00.000Z', work: [], threads: [] }
const turning = (extra: Partial<ListBot> = {}): ListBot => ({ ...idle, state: 'working', stateText: 'Working…', chat: { activationId: 'a1' }, ...extra })

function botsReading(...pages: BotChatPage[]): ComputerBots & { chat: ReturnType<typeof vi.fn> } {
  let read = 0
  return {
    chat: vi.fn(async () => pages[Math.min(read++, pages.length - 1)]),
    markRead: vi.fn(async () => undefined),
  } as unknown as ComputerBots & { chat: ReturnType<typeof vi.fn> }
}

const bubble = () => document.querySelector('.bot-typing-msg')

describe('the typing bubble', () => {
  it('says what the bot says it is doing, and "Working…" while it says nothing', async () => {
    const bots = botsReading({ messages: [answer, asked] })
    const { rerender } = render(<BotChat bot={turning({ status: 'Looking up AC compressor faults' })} bots={bots} />)
    await screen.findByText('It worked on and off')
    expect(bubble()?.querySelector('.bot-typing-status')).toHaveTextContent('Looking up AC compressor faults')
    expect(bubble()).toHaveAttribute('aria-label', 'Chat: Looking up AC compressor faults')
    // A moment with nothing to say inside the same turn keeps the last words.
    rerender(<BotChat bot={turning()} bots={bots} />)
    expect(bubble()).toHaveTextContent('Looking up AC compressor faults')
    // A new turn that says nothing yet is "Working…".
    rerender(<BotChat bot={turning({ chat: { activationId: 'a2' } })} bots={bots} />)
    expect(bubble()).toHaveTextContent('Working…')
  })

  it('starts its own group under the owner\'s message, and joins the bot\'s group under the bot\'s', async () => {
    const owner = render(<BotChat bot={turning()} bots={botsReading({ messages: [answer, asked] })} />)
    await screen.findByText('It worked on and off')
    expect(bubble()).toHaveClass('is-group-start')
    owner.unmount()
    render(<BotChat bot={turning()} bots={botsReading({ messages: [asked, reply] })} />)
    await screen.findByText('That points to the relay.')
    expect(bubble()).not.toHaveClass('is-group-start')
  })

  it('stays under a message sent while the bot works, which shows at once, before the computer has it', async () => {
    const bots = botsReading({ messages: [answer, asked] })
    const outbox = new Outbox({ whenOpen: () => Promise.resolve() })
    bots.send = (botId, text, replyTo, key) => outbox.enqueue('bot.send', key!, { botId, text }, () => new Promise<BotChatMessage>(() => undefined))
    render(<BotChat bot={turning()} bots={bots} outbox={outbox} live listsCurrent />)
    await screen.findByText('It worked on and off')
    fireEvent.change(await screen.findByPlaceholderText('Message Chat'), { target: { value: 'And the fuse?' } })
    fireEvent.click(screen.getByRole('button', { name: 'Queue message' }))
    const row = document.querySelector('[data-message-id^="pending:"]')!
    expect(row).toHaveTextContent('And the fuse?')
    expect(row.compareDocumentPosition(bubble()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('shows nothing while the computer is out of reach', async () => {
    render(<BotChat bot={turning()} bots={botsReading({ messages: [answer, asked] })} live={false} />)
    await screen.findByText('It worked on and off')
    expect(bubble()).toBeNull()
  })

  it('shows from the chat page while the lists are saved ones, and goes with the reply once the turn ends', async () => {
    // Saved lists from before the send: the bot was idle then. The computer's chat page says the turn runs.
    const bots = botsReading(
      { messages: [answer, asked], live: { activationId: 'a1', status: 'Reading the AC manual' } },
      { messages: [answer, asked, reply] },
    )
    render(<BotChat bot={idle} bots={bots} listsCurrent={false} />)
    await waitFor(() => expect(bubble()).toHaveTextContent('Reading the AC manual'))
    await screen.findByText('That points to the relay.', {}, { timeout: TURN_RECHECK_MS + 2_000 })
    expect(bubble()).toBeNull()
  }, 10_000)

  it('ignores a stale turn in saved lists', async () => {
    render(<BotChat bot={turning()} bots={botsReading({ messages: [answer, asked, reply] })} listsCurrent={false} />)
    await screen.findByText('That points to the relay.')
    expect(bubble()).toBeNull()
  })
})

describe('the bot\'s status words', () => {
  it('are read from the lists and from the chat page as one line', () => {
    expect(parseBot({ id: 'b', name: 'Chat', status: '  Checking\n the  relay ' })?.status).toBe('Checking the relay')
    expect(parseBot({ id: 'b', name: 'Chat', status: '   ' })).not.toHaveProperty('status')
    expect(parseBot({ id: 'b', name: 'Chat', status: 7 })).not.toHaveProperty('status')
    expect(parseChatPage({ messages: [], live: { activationId: 'a1', status: 'Reading' } })?.live).toEqual({ activationId: 'a1', status: 'Reading' })
  })
})

describe('reading a running turn again', () => {
  const runningPage: BotChatPage = { messages: [answer, asked], live: { activationId: 'a1' } }
  const setHidden = (hidden: boolean) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') })
    document.dispatchEvent(new Event('visibilitychange'))
  }

  it('stops while the app is in the background and goes on when it is back', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const bots = botsReading(runningPage)
      render(<BotChat bot={idle} bots={bots} listsCurrent={false} />)
      await waitFor(() => expect(bubble()).not.toBeNull())
      const reads = bots.chat.mock.calls.length
      act(() => setHidden(true))
      await act(async () => { await vi.advanceTimersByTimeAsync(TURN_RECHECK_MS * 3) })
      expect(bots.chat.mock.calls.length).toBe(reads)
      act(() => setHidden(false))
      await act(async () => { await vi.advanceTimersByTimeAsync(TURN_RECHECK_MS + 100) })
      expect(bots.chat.mock.calls.length).toBeGreaterThan(reads)
    } finally {
      setHidden(false)
      vi.useRealTimers()
    }
  })

  it('stops once the chat closes', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const bots = botsReading(runningPage)
      const view = render(<BotChat bot={idle} bots={bots} listsCurrent={false} />)
      await waitFor(() => expect(bubble()).not.toBeNull())
      view.unmount()
      const reads = bots.chat.mock.calls.length
      await act(async () => { await vi.advanceTimersByTimeAsync(TURN_RECHECK_MS * 3) })
      expect(bots.chat.mock.calls.length).toBe(reads)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('the bubble from the chat page', () => {
  const running: BotChatPage = { messages: [answer, asked], live: { activationId: 'a1', status: 'Reading the AC manual' } }

  it('goes when the chat is refused', async () => {
    let read = 0
    const bots = {
      chat: vi.fn(async () => { if (read++ === 0) return running; throw new BotGoneError() }),
      markRead: vi.fn(async () => undefined),
    } as unknown as ComputerBots
    render(<BotChat bot={idle} bots={bots} listsCurrent={false} />)
    await waitFor(() => expect(bubble()).not.toBeNull())
    await waitFor(() => expect(bubble()).toBeNull(), { timeout: TURN_RECHECK_MS + 2_000 })
  }, 10_000)

  it('is not marked waiting for internet by saved lists', async () => {
    render(<BotChat bot={turning({ chat: { activationId: 'old', offline: true } })} bots={botsReading(running)} listsCurrent={false} />)
    await waitFor(() => expect(bubble()).toHaveTextContent('Reading the AC manual'))
    expect(bubble()).not.toHaveTextContent('Waiting for internet')
  })

  it('never brings back the page\'s older words over newer ones from the lists', async () => {
    const bots = botsReading(running)
    const { rerender } = render(<BotChat bot={turning({ chat: { activationId: 'a1' } })} bots={bots} />)
    await waitFor(() => expect(bubble()).toHaveTextContent('Reading the AC manual'))
    rerender(<BotChat bot={turning({ chat: { activationId: 'a1' }, status: 'Checking the relay' })} bots={bots} />)
    expect(bubble()).toHaveTextContent('Checking the relay')
    rerender(<BotChat bot={turning({ chat: { activationId: 'a1' } })} bots={bots} />)
    expect(bubble()).toHaveTextContent('Checking the relay')
  })

  it('keeps reading after a read that failed, until the reply comes', async () => {
    let read = 0
    const bots = {
      chat: vi.fn(async () => {
        read++
        if (read === 1) return running
        if (read === 2) throw new Error('The computer could not answer.')
        return { messages: [answer, asked, reply] }
      }),
      markRead: vi.fn(async () => undefined),
    } as unknown as ComputerBots
    render(<BotChat bot={idle} bots={bots} listsCurrent={false} />)
    await screen.findByText('That points to the relay.', {}, { timeout: 2 * TURN_RECHECK_MS + 2_000 })
    expect(bubble()).toBeNull()
  }, 15_000)
})

describe('after the link drops', () => {
  it('waits for a fresh read before the page\'s turn shows again', async () => {
    const running: BotChatPage = { messages: [answer, asked], live: { activationId: 'a1' } }
    let read = 0
    const bots = {
      chat: vi.fn(() => (read++ === 0 ? Promise.resolve(running) : new Promise<BotChatPage>(() => undefined))),
      markRead: vi.fn(async () => undefined),
    } as unknown as ComputerBots
    const { rerender } = render(<BotChat bot={idle} bots={bots} listsCurrent={false} />)
    await waitFor(() => expect(bubble()).not.toBeNull())
    rerender(<BotChat bot={idle} bots={bots} listsCurrent={false} live={false} />)
    expect(bubble()).toBeNull()
    // Back on the link: the read made then is still on its way, so nothing says a turn runs yet.
    rerender(<BotChat bot={idle} bots={bots} listsCurrent={false} />)
    expect(bubble()).toBeNull()
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull()
  })
})

describe('the lists the phone keeps', () => {
  it('never hold a bot\'s live status words', () => {
    const lists = { projects: [], threads: [], chats: [], status: {}, bots: [turning({ status: 'Reading the private notes' }), idle] } as unknown as ComputerLists
    const kept = withoutLiveStatus(lists)
    expect(kept.bots[0]).not.toHaveProperty('status')
    expect(kept.bots[0]).toMatchObject({ id: 'b', chat: { activationId: 'a1' } })
    expect(withoutLiveStatus({ ...lists, bots: [idle] } as ComputerLists).bots[0]).toBe(idle)
  })
})

describe('back on the link', () => {
  it('keeps reading after the first read fails, and shows the turn only once a read succeeds', async () => {
    const running: BotChatPage = { messages: [answer, asked], live: { activationId: 'a1', status: 'Reading the AC manual' } }
    let read = 0
    let fail = false
    const bots = {
      chat: vi.fn(async () => {
        read++
        if (fail) { fail = false; throw new Error('The computer could not answer.') }
        return read < 4 ? running : { messages: [answer, asked, reply] }
      }),
      markRead: vi.fn(async () => undefined),
    } as unknown as ComputerBots
    const { rerender } = render(<BotChat bot={idle} bots={bots} listsCurrent={false} />)
    await waitFor(() => expect(bubble()).not.toBeNull())
    rerender(<BotChat bot={idle} bots={bots} listsCurrent={false} live={false} />)
    fail = true
    rerender(<BotChat bot={idle} bots={bots} listsCurrent={false} />)
    await waitFor(() => expect(bots.chat).toHaveBeenCalledTimes(2))
    expect(bubble()).toBeNull()
    await screen.findByText('That points to the relay.', {}, { timeout: 3 * TURN_RECHECK_MS + 2_000 })
  }, 20_000)
})
