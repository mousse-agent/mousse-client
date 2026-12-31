// What a bot's chat turn writes shows in its chat as it is written: as the message it will be, in the place that message
// takes, so nothing moves, goes or comes back when it is posted. And Retry, where the bot's computer offers it.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { dragConversation, installMatchMedia } from './helpers'
import type { BotChatMessage, ComputerBots, ListBot } from '../../src/connection/bots'
import { FollowedBot } from '../../src/connection/followedBot'
import type { LiveChange } from '../../src/net/live'
import { BotChat } from '../../src/ui/bots/BotChat'
import { SETTLE_MS } from '../../src/ui/bots/botWriting'

beforeEach(() => { installMatchMedia(); vi.useFakeTimers() })
afterEach(() => vi.useRealTimers())

const at = (second: number) => new Date(Date.parse('2026-12-31T09:00:00.000Z') + second * 1_000).toISOString()
const said = (seq: number, author: 'owner' | 'bot', text: string, extra: Partial<BotChatMessage> = {}): BotChatMessage =>
  ({ seq, id: `m${seq}`, at: at(seq * 10), author, kind: 'text', text, chips: [], ...extra })
const hello = said(1, 'bot', 'Hello.')
const asked = said(2, 'owner', 'Plan the trip')
const idle: ListBot = { id: 'b', name: 'Pip', description: '', look: { colour: 'amber', accessory: 'none' }, state: 'idle', stateText: '', unread: 0, createdAt: at(0), work: [], threads: [], last: { text: 'Hello.', at: at(10), author: 'bot' } }
const turning: ListBot = { ...idle, state: 'working', chat: { activationId: 'a1' } }

/** The bot's chat, open and live, with `bot`'s row. */
function open(messages: BotChatMessage[] = [hello, asked], bot: ListBot = turning) {
  const model = new FollowedBot('b')
  const place = { run: 'run-1', seq: 1 }
  const retry = vi.fn(async () => undefined)
  const bots = {
    follow: (_botId: string, onChat: Parameters<ComputerBots['follow']>[1]) => ({ loadOlder: async () => false, put: (more: BotChatMessage[]) => model.put(more), retry: () => undefined, release: model.add(onChat) }),
    markRead: async () => undefined, retry,
  } as unknown as ComputerBots
  const view = render(<BotChat bot={bot} bots={bots} />)
  act(() => model.apply({ at: place, full: { bot, page: { messages }, replies: [] } }))
  const send = (...changes: LiveChange[]) => act(() => model.apply({ at: place, changes }))
  return {
    retry, send,
    writes: (messageId: string, text: string, second: number, extra: object = {}) => send({ type: 'bots.reply', data: { botId: 'b', messageId, role: 'assistant', text, timestamp: at(second), answers: 'm2', added: false, ...extra } }),
    step: () => send({ type: 'bots.reply', data: { botId: 'b', messageId: 'call', role: 'system', kind: 'tool_call', added: true } }),
    posts: (message: BotChatMessage) => send({ type: 'bots.message', data: { botId: 'b', message } }),
    row: (row: ListBot) => {
      send({ type: 'bots.changed', data: { botId: 'b', bot: row } })
      view.rerender(<BotChat bot={row} bots={bots} />)
    },
  }
}
const rows = () => [...document.querySelectorAll<HTMLElement>('.bot-msg[data-message-id]')].map((row) => row.querySelector('.bot-msg__text, .bot-you-bubble')?.textContent)
const typing = () => document.querySelector('.bot-typing-msg')

describe('what the bot is writing', () => {
  it('shows as it is written, and stays the same words in the same place once posted', () => {
    const { writes, posts, row } = open()
    expect(typing()).not.toBeNull()
    writes('t1', 'Day one:', 21)
    expect(rows()).toEqual(['Hello.', 'Plan the trip', 'Day one:'])
    expect(typing()).toBeNull()
    writes('t1', 'Day one: the park.', 21)
    const drawn = [...document.querySelectorAll('.bot-msg--bot')].at(-1)!
    expect(drawn).toHaveAttribute('aria-busy', 'true')
    expect(drawn.querySelector('button')).toBeNull()
    posts(said(3, 'bot', 'Day one: the park.', { activationId: 'a1', streamedAs: 't1', replyTo: { id: 'm2', author: 'owner', text: 'Plan the trip' } }))
    row(idle)
    expect(rows()).toEqual(['Hello.', 'Plan the trip', 'Day one: the park.'])
    // The very bubble it was written in.
    expect([...document.querySelectorAll('.bot-msg--bot')].at(-1)).toBe(drawn)
    expect(drawn).not.toHaveAttribute('aria-busy')
  })

  it('stays above what the owner writes meanwhile, and says it goes on once it takes a step', () => {
    const { writes, step, posts } = open()
    writes('t1', 'Day one: the park.', 21)
    posts(said(4, 'owner', 'for four people'))
    expect(rows()).toEqual(['Hello.', 'Plan the trip', 'Day one: the park.', 'for four people'])
    expect(typing()).toBeNull()
    step()
    expect(typing()).not.toBeNull()
    writes('t2', 'Four it is.', 45)
    expect(rows()).toEqual(['Hello.', 'Plan the trip', 'Day one: the park.', 'for four people', 'Four it is.'])
    expect(typing()).toBeNull()
  })

  it('stays above an answer tapped meanwhile, where it is posted', () => {
    const { writes, posts } = open()
    const wordsFirst = () => Boolean(screen.getByText('Day one: the park.').compareDocumentPosition(screen.getByText(/Four of us/)) & Node.DOCUMENT_POSITION_FOLLOWING)
    writes('t1', 'Day one: the park.', 21)
    posts(said(4, 'owner', 'Four of us', { answers: { questionId: 'q1', tapped: true } }))
    expect(wordsFirst()).toBe(true)
    posts(said(3, 'bot', 'Day one: the park.', { activationId: 'a1', streamedAs: 't1' }))
    expect(wordsFirst()).toBe(true)
  })

  it('comes after an ask of the bot\'s answered meanwhile, where it is posted', () => {
    const { writes, posts } = open()
    const askFirst = () => Boolean(screen.getByText('You let Pip read your calendar').compareDocumentPosition(screen.getByText('Day one: the park.')) & Node.DOCUMENT_POSITION_FOLLOWING)
    writes('t1', 'Day one: the park.', 21)
    posts(said(3, 'bot', 'Pip wants to read your calendar.', { kind: 'notice', at: at(25), ask: { askId: 'k1', title: 'read your calendar', note: 'To plan around it.', status: 'allowed' } }))
    expect(askFirst()).toBe(true)
    posts(said(4, 'bot', 'Day one: the park.', { activationId: 'a1', streamedAs: 't1' }))
    expect(askFirst()).toBe(true)
  })

  it.each([
    ['who scrolled up before it began', true],
    ['who read it as it was written', false],
  ])('posted, is new to a reader %s: %s', (_, away) => {
    const { writes, posts } = open()
    const scroller = document.querySelector<HTMLElement>('.m-thread__scroll')!
    Object.defineProperties(scroller, { scrollHeight: { value: 3_000 }, clientHeight: { value: 500 } })
    scroller.scrollTop = 2_500
    fireEvent.scroll(scroller)
    if (away) dragConversation(scroller, 100)
    writes('t1', 'Day one: the park.', 21)
    if (!away) dragConversation(scroller, 100)
    expect(screen.queryByRole('button', { name: 'New message' })).toBeNull()
    posts(said(3, 'bot', 'Day one: the park.', { activationId: 'a1', streamedAs: 't1' }))
    expect(screen.queryByRole('button', { name: 'New message' }) !== null).toBe(away)
  })

  it('keeps words a Stop cut until they are posted, and lets go of ones that never are', () => {
    const { writes, posts, row } = open()
    writes('t1', 'Day one', 21)
    row(idle)
    expect(rows()).toEqual(['Hello.', 'Plan the trip', 'Day one'])
    posts(said(3, 'bot', 'Day one', { activationId: 'a1', streamedAs: 't1', cut: true }))
    expect(rows()).toEqual(['Hello.', 'Plan the trip', 'Day one'])
    row({ ...turning, chat: { activationId: 'a2' } })
    writes('t2', 'Never mind', 50)
    row(idle)
    act(() => { vi.advanceTimersByTime(SETTLE_MS) })
    expect(rows()).toEqual(['Hello.', 'Plan the trip', 'Day one'])
  })

  it('goes at once with a chat that is cleared', () => {
    const { writes, row } = open()
    writes('t1', 'Day one', 21)
    const { last: _last, ...cleared } = idle
    row(cleared)
    expect(rows()).toEqual([])
  })
})

it.each([
  ['its answer is all that is left of a message\'s', 'chat', []],
  ['work\'s stays, as what happened', 'work', ['Paused until 14:00 (your Claude usage limit)']],
])('a usage pause is said once, under the chat; when it ends, %s', (_, lane, left) => {
  // As the computer sends it.
  const line = said(3, 'bot', '', { kind: 'error', error: { text: 'Paused until 14:00 (your Claude usage limit)', lane, action: { kind: 'resume', label: 'Resume' } } as BotChatMessage['error'] })
  const { row } = open([hello, asked, line, said(4, 'owner', 'And pack')], { ...idle, state: 'paused', stateText: 'Paused until 14:00' })
  const lines = () => [...document.querySelectorAll('.bot-error')].map((each) => each.textContent)
  expect(document.querySelector('.bot-paused-line')).toHaveTextContent('Paused until 14:00 (your Claude usage limit). Resume')
  expect(lines()).toEqual([])
  row(turning)
  expect(document.querySelector('.bot-paused-line')).toBeNull()
  expect(lines()).toEqual(left)
})

describe('Retry', () => {
  it.each([
    ['on the line of a failure', said(3, 'bot', '', { kind: 'error', error: { text: 'It failed.' } }), '.bot-error'],
    ['beside the words a Stop cut off', said(3, 'bot', 'Day one', { cut: true }), '.bot-cut-mark'],
    ['under the message, stopped before a word', undefined, '.bot-failed-send']
  ] as const)('stands %s, and has the computer answer again', async (_, end, place) => {
    const { retry, posts, row } = open([hello, asked, ...(end ? [end] : [])], { ...idle, retry: end ? { messageId: 'm3' } : {} })
    expect(document.querySelector(place)).toHaveTextContent(end?.error ? 'It failed.Retry' : 'Stopped · Retry')
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(retry).toHaveBeenCalledWith('b')
    // Emptied by the computer: the answer comes in its place.
    if (end) {
      posts(said(3, 'bot', '', { cut: end.cut }))
      expect(document.querySelectorAll('.bot-msg--bot[data-message-id]')).toHaveLength(1)
      expect(document.querySelector(place)).toBeNull()
    }
    row(turning)
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
  })
})
