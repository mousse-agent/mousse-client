// A bot chat and the computer's outbox (docs/connection.md): messages still waiting show in the outbox's order with
// their files' names, and one that failed while the chat was closed comes back to the composer with why.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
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

describe('a send that fails through the outbox', () => {
  /** An outbox whose link the test fails by hand, and bots whose send goes through it as `ComputerStore.bots` does. */
  function setup() {
    let fail: (error: Error) => void = () => undefined
    const outbox = new Outbox({ whenOpen: () => new Promise((_resolve, reject) => { fail = reject }) })
    const bots = stubBots()
    bots.send = (botId, text, _replyTo, key) => outbox.enqueue('bot.send', key!, { botId, text }, async () => { throw new Error('unused') })
    return { outbox, bots, fail: () => act(async () => { fail(new LinkDownError('Couldn’t reach Studio.')) }) }
  }
  const send = async (text: string) => {
    const input = await screen.findByPlaceholderText('Message Pip')
    fireEvent.change(input, { target: { value: text } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByText('Waiting to send…')
  }

  it('after the chat closed: the outbox keeps it, and the chat opened next puts it back', async () => {
    const { outbox, bots, fail } = setup()
    const first = render(<BotChat bot={bot} bots={bots} outbox={outbox} live={false} />)
    await send('Book the table')
    first.unmount()
    await fail()
    expect(outbox.items().map((item) => [item.key.length > 0, item.state])).toEqual([[true, 'failed']])
    render(<BotChat bot={bot} bots={bots} outbox={outbox} live={false} />)
    await waitFor(() => expect(screen.getByPlaceholderText('Message Pip')).toHaveValue('Book the table'))
    expect(screen.getByText(/This message was not sent: Couldn’t reach Studio\./)).toBeInTheDocument()
    expect(outbox.items()).toEqual([])
  })

  it('while the chat is open: it shows the failure itself, and a chat opened later does not bring it back again', async () => {
    const { outbox, bots, fail } = setup()
    const first = render(<BotChat bot={bot} bots={bots} outbox={outbox} live={false} />)
    await send('Book the table')
    await fail()
    await waitFor(() => expect(screen.getByPlaceholderText('Message Pip')).toHaveValue('Book the table'))
    expect(screen.getByText('Couldn’t reach Studio.')).toBeInTheDocument()
    expect(outbox.items()).toEqual([])
    first.unmount()
    render(<BotChat bot={bot} bots={bots} outbox={outbox} live={false} />)
    await screen.findByText('Hello there')
    // The words may still be in the composer's own saved draft; the outbox offers nothing a second time.
    expect(screen.queryByText(/was not sent/)).not.toBeInTheDocument()
    expect(outbox.items()).toEqual([])
  })
})
