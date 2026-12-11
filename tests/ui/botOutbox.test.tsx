// A bot chat and the computer's outbox (docs/connection.md): messages still waiting show in the outbox's order with
// their files' names, and one that failed while the chat was closed comes back to the composer with why.
import { render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { installMatchMedia } from './helpers'
import type { BotChatMessage, ComputerBots, ListBot } from '../../src/connection/bots'
import { Outbox } from '../../src/connection/outbox'
import { LinkDownError } from '../../src/connection/types'
import { BotChat } from '../../src/ui/bots/BotChat'

beforeEach(() => installMatchMedia())

const bot: ListBot = { id: 'bot-1', name: 'Pip', description: '', look: { colour: 'amber', accessory: 'none' }, state: 'idle', stateText: '', unread: 0, createdAt: '2026-11-01T00:00:00.000Z' }

function stubBots(): ComputerBots {
  const none = vi.fn(async () => { throw new Error('unused') })
  const messages: BotChatMessage[] = [{ seq: 1, id: 'm1', at: '2026-11-12T10:00:00.000Z', author: 'bot', kind: 'text', text: 'Hello there', chips: [] }]
  return {
    chat: vi.fn(async () => ({ messages })), send: none, stop: none, stopWork: none, markRead: vi.fn(async () => undefined), answer: none,
    get: none, pause: none, resume: none, create: none, cancelReminder: none, memory: none, forgetMemory: none, attachment: none, removeSchedule: none, revokePermission: none,
  } as ComputerBots
}

describe('bot chat and the outbox', () => {
  it('shows waiting messages in the outbox’s order, with their files’ names', async () => {
    const outbox = new Outbox({ whenOpen: () => new Promise(() => undefined) })
    void outbox.enqueue('bot.send', 'k1', { botId: 'bot-1', text: 'first' }, async () => undefined)
    void outbox.enqueue('bot.send', 'k2', { botId: 'bot-1', text: '', attachments: [{ name: 'plan.pdf', mime: 'application/pdf' }] }, async () => undefined)
    void outbox.enqueue('bot.send', 'k3', { botId: 'bot-2', text: 'to another bot' }, async () => undefined)
    render(<BotChat bot={bot} bots={stubBots()} outbox={outbox} live={false} />)
    await screen.findByText('Hello there')
    const rows = [...document.querySelectorAll('[data-message-id^="pending:"]')].map((row) => row.getAttribute('data-message-id'))
    expect(rows).toEqual(['pending:k1', 'pending:k2'])
    expect(screen.getByText(/plan\.pdf/)).toBeInTheDocument()
    expect(screen.queryByText('to another bot')).not.toBeInTheDocument()
    expect(screen.getByText('Waiting to send…')).toBeInTheDocument()
  })

  it('puts a message that failed while the chat was closed back in the composer, with why', async () => {
    const outbox = new Outbox({ whenOpen: () => Promise.reject(new LinkDownError('Couldn’t reach Studio.')) })
    await outbox.enqueue('bot.send', 'k1', { botId: 'bot-1', text: 'Book the table' }, async () => undefined).catch(() => undefined)
    expect(outbox.items()[0]!.state).toBe('failed')
    render(<BotChat bot={bot} bots={stubBots()} outbox={outbox} />)
    await waitFor(() => expect(screen.getByPlaceholderText('Message Pip')).toHaveValue('Book the table'))
    expect(screen.getByText(/This message was not sent: Couldn’t reach Studio\./)).toBeInTheDocument()
    // The chat owns it now: it is not offered twice.
    expect(outbox.items()).toEqual([])
  })
})
