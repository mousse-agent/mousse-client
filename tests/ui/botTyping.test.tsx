// The typing bubble of a bot chat, as the desktop draws it: it shows while the chat's turn runs, says what the bot says
// it is doing (one line, "Working…" when it says nothing), joins the bot's group above it, and still shows (and ends)
// while the lists are saved ones the computer has not replaced yet.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installMatchMedia } from './helpers'
import { parseBot, parseChatPage, type BotChatMessage, type BotChatPage, type ComputerBots, type ListBot } from '../../src/connection/bots'
import { FollowedBot } from '../../src/connection/followedBot'
import type { LiveChange } from '../../src/net/live'
import { NetError } from '../../src/net/errors'
import { BotChat } from '../../src/ui/bots/BotChat'
import { fakeFollow } from '../../src/ui/dev/fakeFollow'
import { withoutLiveStatus } from '../../src/connection/computerStore'
import { Outbox } from '../../src/connection/outbox'
import type { ComputerLists } from '../../src/connection/types'

beforeEach(() => installMatchMedia())

const answer: BotChatMessage = { seq: 1, id: 'm1', at: '2026-12-13T12:13:22.000Z', author: 'bot', kind: 'text', text: 'Check the compressor clutch.', chips: [] }
const asked: BotChatMessage = { seq: 2, id: 'm2', at: '2026-12-13T12:13:40.000Z', author: 'owner', kind: 'text', text: 'It worked on and off', chips: [] }
const reply: BotChatMessage = { seq: 3, id: 'm3', at: '2026-12-13T12:13:49.000Z', author: 'bot', kind: 'text', text: 'That points to the relay.', chips: [] }

const idle: ListBot = { id: 'b', name: 'Chat', description: '', look: { colour: 'amber', accessory: 'none' }, state: 'idle', stateText: '', unread: 0, createdAt: '2026-11-01T00:00:00.000Z', work: [], threads: [], last: { text: answer.text, at: answer.at, author: 'bot' } }
const turning = (extra: Partial<ListBot> = {}): ListBot => ({ ...idle, state: 'working', stateText: 'Working…', chat: { activationId: 'a1' }, ...extra })

/** Bots whose chats say nothing of a turn: the lists alone do. */
const botsReading = (page: BotChatPage): ComputerBots =>
  ({ ...fakeFollow, chat: async () => page, markRead: async () => undefined }) as unknown as ComputerBots

/** Bots whose one chat is a live view the test drives, as a computer does. */
function liveChat() {
  const model = new FollowedBot('b')
  const retry = vi.fn()
  const at = { run: 'run-1', seq: 1 }
  const bots = {
    follow: (_botId: string, onChat: Parameters<ComputerBots['follow']>[1]) => ({ loadOlder: async () => false, put: (messages: BotChatMessage[]) => model.put(messages), retry, release: model.add(onChat) }),
    markRead: async () => undefined,
  } as unknown as ComputerBots
  return {
    bots,
    retry,
    full: (messages: BotChatMessage[], bot: Partial<ListBot> = idle, live?: BotChatPage['live']) => act(() => model.apply({ at, full: { bot, page: { messages, ...(live ? { live } : {}) }, replies: {} } })),
    send: (...changes: LiveChange[]) => act(() => model.apply({ at, changes })),
    lost: (error?: NetError) => act(() => model.changed('catching_up', error)),
    refused: () => act(() => model.changed('refused', new NetError('stream_unknown'))),
  }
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

  it('shows from the chat’s live view while the lists are saved ones, and goes with the reply once the turn ends', () => {
    // Saved lists from before the send: the bot was idle then. The chat, given now, says the turn runs.
    const { bots, full, send } = liveChat()
    render(<BotChat bot={idle} bots={bots} listsCurrent={false} />)
    full([answer, asked], turning(), { activationId: 'a1', status: 'Reading the AC manual' })
    expect(bubble()).toHaveTextContent('Reading the AC manual')
    send({ type: 'bots.message', data: { botId: 'b', message: reply } }, { type: 'bots.changed', data: { botId: 'b', bot: idle } })
    expect(screen.getByText('That points to the relay.')).toBeInTheDocument()
    expect(bubble()).toBeNull()
  })

  it('follows what the chat says from moment to moment, over what the lists say', () => {
    const { bots, full, send } = liveChat()
    render(<BotChat bot={turning({ status: 'Words from the lists' })} bots={bots} />)
    // The lists say it until the chat is here.
    expect(bubble()).toHaveTextContent('Words from the lists')
    full([answer, asked], turning(), { activationId: 'a1', status: 'Reading the AC manual' })
    expect(bubble()).toHaveTextContent('Reading the AC manual')
    send({ type: 'bots.activity', data: { botId: 'b', activationId: 'a1', chip: { icon: 'read', text: 'Reading' }, status: 'Checking the relay' } })
    expect(bubble()).toHaveTextContent('Checking the relay')
    // Its work beside the chat says what that does, not what the chat's turn does.
    send({ type: 'bots.activity', data: { botId: 'b', activationId: 'w1', chip: { icon: 'read', text: 'Reading' }, status: 'Sorting the newsletters' } })
    expect(bubble()).toHaveTextContent('Checking the relay')
    // Its row, sent again within the turn, says nothing of its words: the last ones stay.
    send({ type: 'bots.changed', data: { botId: 'b', bot: turning({ unread: 1 }) } })
    expect(bubble()).toHaveTextContent('Checking the relay')
    send({ type: 'bots.changed', data: { botId: 'b', bot: turning({ chat: { activationId: 'a2' } }) } })
    expect(bubble()).toHaveTextContent('Working…')
  })

  it('is of the turn that Stop and /stop stop, also when the lists still have another', async () => {
    const { bots, full } = liveChat()
    const stop = vi.fn(async () => undefined)
    render(<BotChat bot={turning()} bots={{ ...bots, stop }} />)
    full([answer, asked], turning({ chat: { activationId: 'a2' } }), { activationId: 'a2' })
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
    expect(stop.mock.calls).toEqual([['b', 'a2']])
    fireEvent.change(screen.getByPlaceholderText('Message Chat'), { target: { value: '/stop' } })
    fireEvent.click(screen.getByRole('button', { name: 'Queue message' }))
    expect(await screen.findByText('Stopped 1 thing.')).toBeInTheDocument()
    expect(stop.mock.calls).toEqual([['b', 'a2'], ['b', 'a2']])
  })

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

describe('a turn only the chat tells of', () => {
  const running = () => {
    const chat = liveChat()
    return { ...chat, run: () => chat.full([answer, asked], turning(), { activationId: 'a1', status: 'Reading the AC manual' }) }
  }

  it('goes when the chat is refused', () => {
    const { bots, run, refused } = running()
    render(<BotChat bot={idle} bots={bots} listsCurrent={false} />)
    run()
    expect(bubble()).not.toBeNull()
    refused()
    expect(bubble()).toBeNull()
    expect(screen.queryByText('It worked on and off')).toBeNull()
  })

  it('is not marked waiting for internet by saved lists', () => {
    const { bots, run } = running()
    render(<BotChat bot={turning({ chat: { activationId: 'old', offline: true } })} bots={bots} listsCurrent={false} />)
    run()
    expect(bubble()).toHaveTextContent('Reading the AC manual')
    expect(bubble()).not.toHaveTextContent('Waiting for internet')
  })

  it('goes with the link, and shows again only once the chat is given anew', () => {
    const { bots, run, lost, send } = running()
    const { rerender } = render(<BotChat bot={idle} bots={bots} listsCurrent={false} />)
    run()
    lost()
    rerender(<BotChat bot={idle} bots={bots} listsCurrent={false} live={false} />)
    expect(bubble()).toBeNull()
    // Back on the link, with the chat still on its way, or a first try the computer could not answer.
    rerender(<BotChat bot={idle} bots={bots} listsCurrent={false} />)
    expect(bubble()).toBeNull()
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull()
    lost(new NetError('internal'))
    expect(bubble()).toBeNull()
    expect(screen.getByText('It worked on and off')).toBeInTheDocument()
    // Nothing changed meanwhile.
    send()
    expect(bubble()).toHaveTextContent('Reading the AC manual')
    send({ type: 'bots.message', data: { botId: 'b', message: reply } }, { type: 'bots.changed', data: { botId: 'b', bot: idle } })
    expect(screen.getByText('That points to the relay.')).toBeInTheDocument()
    expect(bubble()).toBeNull()
  })
})

describe('messages older than the computer’s', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })
  const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms))

  it('says it is catching up once that takes a while on an open link, with Retry, until the chat is live', () => {
    const { bots, retry, full, lost, send } = liveChat()
    const { rerender } = render(<BotChat bot={idle} bots={bots} />)
    full([answer, asked])
    lost()
    // A moment says nothing.
    wait(2_000)
    expect(screen.queryByText('Catching up…')).toBeNull()
    wait(2_000)
    expect(screen.getByText('Catching up…')).toBeInTheDocument()
    expect(screen.getByText('It worked on and off')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(retry).toHaveBeenCalledTimes(1)
    // A link that is down has its own notice.
    rerender(<BotChat bot={idle} bots={bots} live={false} />)
    expect(screen.queryByText('Catching up…')).toBeNull()
    rerender(<BotChat bot={idle} bots={bots} />)
    wait(4_000)
    expect(screen.getByText('Catching up…')).toBeInTheDocument()
    send()
    expect(screen.queryByText('Catching up…')).toBeNull()
  })

  it('says at once that the computer could not read the chat', () => {
    const { bots, full, lost } = liveChat()
    render(<BotChat bot={idle} bots={bots} />)
    full([answer, asked])
    lost(new NetError('internal'))
    expect(screen.getByText('The computer could not read this chat.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument()
    expect(screen.getByText('It worked on and off')).toBeInTheDocument()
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
