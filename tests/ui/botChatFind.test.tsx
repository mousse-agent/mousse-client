import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installMatchMedia } from './helpers'
import type { BotChatMessage, ComputerBots, ListBot } from '../../src/connection/bots'
import { BotChat } from '../../src/ui/bots/BotChat'
import type { BotChatRow } from '../../src/ui/bots/botChatShape'
import { botFindCount, findBotMatches, findRanges, useBotChatFind } from '../../src/ui/bots/useBotChatFind'

function message(overrides: Partial<BotChatMessage>): BotChatMessage {
  return { seq: 1, id: 'm1', at: '2026-11-12T10:00:00.000Z', author: 'bot', kind: 'text', text: '', chips: [], ...overrides }
}
const rowsOf = (messages: BotChatMessage[]): BotChatRow[] => messages.map((item) => ({ kind: 'message', message: item }))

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

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage())
  installMatchMedia()
})
afterEach(() => vi.unstubAllGlobals())

describe('find in a bot chat', () => {
  it('counts every occurrence and says the count in words', () => {
    const matches = findBotMatches(rowsOf([
      message({ id: 'a', text: 'Deploy now, deploy later' }),
      message({ id: 'b', author: 'owner', text: 'No match here' }),
      message({ id: 'c', text: 'The DEPLOY failed' }),
    ]), ' deploy ')
    expect(matches.map((match) => [match.messageId, match.index, match.ordinal])).toEqual([['a', 0, 0], ['a', 1, 1], ['c', 2, 0]])
    expect(botFindCount(2, 12, 'x', false)).toBe('3 of 12')
    expect(botFindCount(2, 12, 'x', true)).toBe('3 of 12…')
    expect(botFindCount(0, 0, 'x', false)).toBe('No matches')
    expect(botFindCount(0, 0, 'x', true)).toBe('Searching…')
    expect(botFindCount(0, 0, '  ', false)).toBe('')
  })

  it('finds the ranges of a match in the words of a row, across inline elements and never in its buttons', () => {
    const article = document.createElement('article')
    article.innerHTML = '<div class="bot-msg__meta"><button>deploy</button></div><div class="bot-msg__text"><p>Run de<strong>ploy</strong> and deploy</p></div>'
    const ranges = findRanges(article, 'deploy')
    expect(ranges.map((range) => range.toString())).toEqual(['deploy', 'deploy'])
  })

  it('starts at the newest match and keeps the current one while older pages come in', () => {
    const newer = message({ seq: 5, id: 'new', text: 'invoice paid' })
    const older = message({ seq: 1, id: 'old', text: 'invoice sent' })
    const reveal = vi.fn(async () => null)
    const props = { botId: 'b', hasMore: false, loadOlder: async () => false, scroller: { current: null }, reveal }
    const { result, rerender } = renderHook((rows: BotChatRow[]) => useBotChatFind({ ...props, rows }), { initialProps: rowsOf([message({ id: 'x', text: 'hello' }), newer]) })
    act(() => result.current.openFind())
    act(() => result.current.setQuery('invoice'))
    expect(result.current.count).toBe('1 of 1')
    expect(result.current.currentMessageId).toBe('new')
    rerender(rowsOf([older, message({ id: 'x', text: 'hello' }), newer]))
    expect(result.current.currentMessageId).toBe('new')
    expect(result.current.count).toBe('2 of 2')
    act(() => result.current.prev())
    expect(result.current.currentMessageId).toBe('old')
    expect(result.current.count).toBe('1 of 2')
    act(() => result.current.prev())
    expect(result.current.count).toBe('2 of 2')
    act(() => result.current.closeFind())
    expect(result.current.open).toBe(false)
    expect(result.current.query).toBe('')
    expect(result.current.currentMessageId).toBeUndefined()
  })

  it('shows one tidy row with the count, steps and close, outlines the current message and clears it on close', async () => {
    const bot: ListBot = { id: 'b1', name: 'Pip', description: '', look: { kind: 'blob', colour: 'amber', eyes: 'round', accessory: 'none' }, state: 'idle', stateText: '', unread: 0, createdAt: '2026-11-01T00:00:00.000Z' }
    const messages = [
      message({ seq: 1, id: 'm1', text: 'The invoice is due' }),
      message({ seq: 2, id: 'm2', author: 'owner', text: 'Pay the invoice' }),
      message({ seq: 3, id: 'm3', text: 'Paid the invoice' }),
    ]
    const bots = { chat: vi.fn(async () => ({ messages })), markRead: vi.fn(async () => undefined) } as unknown as ComputerBots
    const { container, rerender } = render(<BotChat bot={bot} bots={bots} findSignal={0} />)
    await screen.findByText('Paid the invoice')
    rerender(<BotChat bot={bot} bots={bots} findSignal={1} />)
    const bar = screen.getByRole('search', { name: 'Find in chat' })
    const field = screen.getByRole('searchbox', { name: 'Find in chat' })
    fireEvent.change(field, { target: { value: 'invoice' } })
    expect(await screen.findByText('3 of 3')).toBeInTheDocument()
    await waitFor(() => expect(container.querySelector('.is-found')).toHaveAttribute('data-message-id', 'm3'))
    // Enter goes up the chat, to older matches, as the up arrow does.
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(screen.getByText('2 of 3')).toBeInTheDocument()
    expect(container.querySelector('.is-found')).toHaveAttribute('data-message-id', 'm2')
    fireEvent.click(screen.getByRole('button', { name: 'Next match' }))
    expect(screen.getByText('3 of 3')).toBeInTheDocument()
    expect(bar.querySelectorAll('button')).toHaveLength(3)

    fireEvent.change(field, { target: { value: 'nothing like it' } })
    expect(screen.getByText('No matches')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Previous match' })).toBeDisabled()
    expect(container.querySelector('.is-found')).toBeNull()

    fireEvent.change(field, { target: { value: 'invoice' } })
    fireEvent.click(screen.getByRole('button', { name: 'Close find' }))
    expect(screen.queryByRole('search', { name: 'Find in chat' })).toBeNull()
    expect(container.querySelector('.is-found')).toBeNull()
  })
})
