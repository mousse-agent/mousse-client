// A bot chat and the computer's outbox (docs/connection.md): messages still waiting show in the outbox's order with
// their files' names, and one that failed while the chat was closed comes back to the composer with why.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { installMatchMedia } from './helpers'
import type { BotChatMessage, ComputerBots, ListBot } from '../../src/connection/bots'
import { isTakenBack, Outbox } from '../../src/connection/outbox'
import { LinkDownError } from '../../src/connection/types'
import { fakeFollow, refreshChats } from '../../src/ui/dev/fakeFollow'
import { BotChat } from '../../src/ui/bots/BotChat'
import { handOverComposers } from '../../src/ui/lib/composerPrefs'

beforeEach(() => installMatchMedia())

const bot: ListBot = { id: 'bot-1', name: 'Pip', description: '', look: { colour: 'amber', accessory: 'none' }, state: 'idle', stateText: '', unread: 0, createdAt: '2026-11-01T00:00:00.000Z' }

function stubBots(): ComputerBots {
  const none = vi.fn(async () => { throw new Error('unused') })
  const messages: BotChatMessage[] = [{ seq: 1, id: 'm1', at: '2026-11-12T10:00:00.000Z', author: 'bot', kind: 'text', text: 'Hello there', chips: [] }]
  return {
    ...fakeFollow, chat: vi.fn(async () => ({ messages })), send: none, stop: none, retry: none, stopWork: none, markRead: vi.fn(async () => undefined), answer: none,
    get: none, pause: none, resume: none, create: none, cancelReminder: none, memory: none, forgetMemory: none, attachment: none, removeSchedule: none, setSchedulePaused: none, restoreReminder: none, revokePermission: none,
  } as ComputerBots
}

describe('bot chat and the outbox', () => {
  it('shows the queued upload without a loading screen while the chat read is waiting', () => {
    const outbox = new Outbox({ whenOpen: () => new Promise(() => undefined) })
    void outbox.enqueue('bot.send', 'k1', { botId: 'bot-1', text: '', attachments: [{ name: 'clip.mp4', mime: 'video/mp4' }] }, async () => undefined)
    const bots = { ...stubBots(), chat: () => new Promise<never>(() => {}) }
    render(<BotChat bot={bot} bots={bots} outbox={outbox} live={false} />)
    expect(document.querySelector('.bot-file-card__name')).toHaveTextContent('clip.mp4')
    expect(screen.queryByText('Loading messages…')).not.toBeInTheDocument()
  })

  it('shows waiting messages in the outbox’s order, with their files’ names', async () => {
    const outbox = new Outbox({ whenOpen: () => new Promise(() => undefined) })
    void outbox.enqueue('bot.send', 'k1', { botId: 'bot-1', text: 'first' }, async () => undefined)
    void outbox.enqueue('bot.send', 'k2', { botId: 'bot-1', text: '', attachments: [{ name: 'plan.pdf', mime: 'application/pdf' }] }, async () => undefined)
    void outbox.enqueue('bot.send', 'k3', { botId: 'bot-2', text: 'to another bot' }, async () => undefined)
    render(<BotChat bot={bot} bots={stubBots()} outbox={outbox} live={false} />)
    await screen.findByText('Hello there')
    const rows = [...document.querySelectorAll('[data-message-id^="pending:"]')].map((row) => row.getAttribute('data-message-id'))
    expect(rows).toEqual(['pending:k1', 'pending:k2'])
    expect(document.querySelector('.bot-file-card__name')).toHaveTextContent('plan.pdf')
    expect(screen.queryByText('to another bot')).not.toBeInTheDocument()
    expect(screen.getByRole('img', { name: 'Waiting to send' })).toBeInTheDocument()
  })

  it('keeps a message that failed while the chat was closed in the chat, with why', async () => {
    const outbox = new Outbox({ whenOpen: () => Promise.reject(new LinkDownError('Couldn’t reach Studio.')) })
    await outbox.enqueue('bot.send', 'k1', { botId: 'bot-1', text: 'Book the table' }, async () => undefined).catch(() => undefined)
    expect(outbox.items()[0]!.state).toBe('failed')
    render(<BotChat bot={bot} bots={stubBots()} outbox={outbox} />)
    expect(await screen.findByText('Not sent')).toBeInTheDocument()
    expect(document.querySelector('[data-message-id="pending:k1"]')).toHaveTextContent('Book the table')
  })
})

describe('a send that fails through the outbox', () => {
  /**
   * An outbox whose link the test opens and fails by hand, and bots whose send goes through it as `ComputerStore.bots`
   * does. `delivered` lists each send that reached the computer, with its key, reply and files.
   */
  function setup() {
    let fail: (error: Error) => void = () => undefined
    let open = false
    const opened: Array<() => void> = []
    const outbox = new Outbox({
      whenOpen: () => (open ? Promise.resolve() : new Promise<void>((resolve, reject) => { fail = reject; opened.push(resolve) })),
    })
    const delivered: Array<{ text: string; key: string; replyTo?: string; files?: string[] }> = []
    const bots = stubBots()
    bots.send = (botId, text, replyTo, key, files, options) => outbox.enqueue('bot.send', key!, {
      botId, text, after: options?.after, ...(replyTo ? { replyTo } : {}), ...(files?.length ? { files, attachments: files.map((file) => ({ name: file.name })) } : {}),
    }, async (id) => {
      delivered.push({ text, key: id, ...(replyTo ? { replyTo } : {}), ...(files?.length ? { files: files.map((file) => file.name) } : {}) })
      return { seq: 50 + delivered.length, id: `sent-${delivered.length}`, at: '2026-11-12T10:05:00.000Z', author: 'owner', kind: 'text', text, chips: [], clientRequestId: id } as BotChatMessage
    })
    return {
      outbox, bots, delivered,
      fail: () => act(async () => { fail(new LinkDownError('Couldn’t reach Studio.')) }),
      open: () => act(async () => { open = true; for (const resolve of opened.splice(0)) resolve() }),
    }
  }
  const send = async (text: string) => {
    const input = await screen.findByPlaceholderText('Message Pip')
    fireEvent.change(input, { target: { value: text } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByRole('img', { name: 'Waiting to send' })
  }

  it('stays in the chat after it fails, also after the chat closes, and Retry sends it once with the same key', async () => {
    const { outbox, bots, delivered, fail, open } = setup()
    const first = render(<BotChat bot={bot} bots={bots} outbox={outbox} live={false} />)
    await send('Book the table')
    const key = outbox.items()[0]!.key
    first.unmount()
    await fail()
    expect(outbox.items().map((item) => item.state)).toEqual(['failed'])
    render(<BotChat bot={bot} bots={bots} outbox={outbox} live={false} />)
    expect(await screen.findByText('Not sent')).toBeInTheDocument()
    await open()
    // The read after the send fails too: the sent message still shows, from Retry's own answer.
    bots.chat = vi.fn(async () => { throw new Error('The computer stopped answering.') })
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(delivered).toEqual([{ text: 'Book the table', key }]))
    expect(outbox.items()).toEqual([])
    await waitFor(() => expect(document.querySelector('[data-message-id="sent-1"]')).toHaveTextContent('Book the table'))
    expect(screen.queryByText(/Not sent/)).not.toBeInTheDocument()
  })

  it('stays where it was sent as the chat goes on, also after the chat closes, and goes to the end once Retry sends it', async () => {
    const { outbox, bots, fail, open } = setup()
    const first = render(<BotChat bot={bot} bots={bots} outbox={outbox} live={false} />)
    await screen.findByText('Hello there')
    await send('Book the table')
    await fail()
    const pending = `pending:${outbox.items()[0]!.key}`
    const order = () => [...document.querySelectorAll('[data-message-id]')].map((row) => row.getAttribute('data-message-id'))
    bots.chat = vi.fn(async () => ({ messages: [1, 2].map((seq): BotChatMessage => ({ seq, id: `m${seq}`, at: '2026-11-12T10:00:00.000Z', author: 'bot', kind: 'text', text: `Hello ${seq}`, chips: [] })) }))
    await act(refreshChats)
    expect(order()).toEqual(['m1', pending, 'm2'])
    first.unmount()
    render(<BotChat bot={bot} bots={bots} outbox={outbox} live={false} />)
    await screen.findByText('Hello 2')
    expect(order()).toEqual(['m1', pending, 'm2'])
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(order()).toEqual(['m1', 'm2', 'sent-1']))
  })

  it('keeps the words on the phone while the message waits, for an app that is closed meanwhile', async () => {
    const { outbox, bots, open } = setup()
    render(<BotChat bot={bot} bots={bots} outbox={outbox} live={false} nodeId="node-studio" />)
    await send('Book the table')
    const kept = () => localStorage.getItem('mousse.composer.unsent.bot:bot-1') ?? ''
    expect(kept()).toContain('Book the table')
    // With their computer: they go when the phone changes hands (`handOverComposers`).
    expect(localStorage.getItem('mousse.composer.origin.bot:bot-1')).toBe('["node-studio"]')
    await open()
    await waitFor(() => expect(kept()).not.toContain('Book the table'))
  })

  it('a send that went while its chat was closed shows in the reopened chat, even if the read after it fails', async () => {
    const { outbox, bots, delivered, open } = setup()
    const first = render(<BotChat bot={bot} bots={bots} outbox={outbox} live={false} />)
    await send('Book the table')
    first.unmount()
    render(<BotChat bot={bot} bots={bots} outbox={outbox} live={false} />)
    await screen.findByRole('img', { name: 'Waiting to send' })
    bots.chat = vi.fn(async () => { throw new Error('The computer stopped answering.') })
    await open()
    await waitFor(() => expect(delivered.map((entry) => entry.text)).toEqual(['Book the table']))
    await waitFor(() => expect(document.querySelector('[data-message-id="sent-1"]')).toHaveTextContent('Book the table'))
    expect(screen.queryByRole('img', { name: 'Waiting to send' })).not.toBeInTheDocument()
  })

  it('a send the outbox drops as its access ends comes back to the draft, unless the phone changed hands meanwhile', async () => {
    const { outbox, bots } = setup()
    render(<BotChat bot={bot} bots={bots} outbox={outbox} live={false} />)
    const input = await screen.findByPlaceholderText('Message Pip')
    // The same person: the words come back.
    await send('Book the table')
    act(() => outbox.clear(new LinkDownError('This computer removed this phone.')))
    await waitFor(() => expect(input).toHaveValue('Book the table'))
    // Given to somebody else: the last person's words don't.
    await send('Pay the bill')
    act(() => {
      handOverComposers('node-studio', ['bot-1'])
      outbox.clear(new LinkDownError('This computer removed this phone.'))
    })
    await waitFor(() => expect(screen.queryByRole('img', { name: 'Waiting to send' })).toBeNull())
    expect(input).toHaveValue('')
  })

  it('a failed send the computer shows as sent after all is not offered again', async () => {
    const { outbox, bots, fail } = setup()
    const sending = bots.send('bot-1', 'Book the table', undefined, 'k-lost').catch(() => undefined)
    await fail()
    await sending
    expect(outbox.items().map((item) => item.state)).toEqual(['failed'])
    // It reached the computer, but its answer was lost: the chat read shows it with its key.
    const landed = { seq: 7, id: 'm-landed', at: '2026-11-12T10:06:00.000Z', author: 'owner', kind: 'text', text: 'Book the table', chips: [], clientRequestId: 'k-lost' } as BotChatMessage
    bots.chat = vi.fn(async () => ({ messages: [landed] }))
    render(<BotChat bot={bot} bots={bots} outbox={outbox} live={false} />)
    await waitFor(() => expect(document.querySelector('[data-message-id="m-landed"]')).toBeInTheDocument())
    expect(document.querySelector('[data-message-id="pending:k-lost"]')).toBeNull()
    expect(screen.queryByText(/Not sent/)).not.toBeInTheDocument()
    await waitFor(() => expect(outbox.items()).toEqual([]))
  })

  it('leaves the draft alone: a newer message being written is not replaced', async () => {
    const { outbox, bots, fail } = setup()
    render(<BotChat bot={bot} bots={bots} outbox={outbox} live={false} />)
    await send('Book the table')
    const input = screen.getByPlaceholderText('Message Pip')
    fireEvent.change(input, { target: { value: 'And a taxi' } })
    await fail()
    expect(await screen.findByText('Not sent')).toBeInTheDocument()
    expect(input).toHaveValue('And a taxi')
  })

  it('keeps its reply and files for Retry, and Delete gives it up', async () => {
    const { outbox, bots, delivered, fail, open } = setup()
    const file = new File(['x'], 'plan.pdf', { type: 'application/pdf' })
    const failedSend = (key: string, text: string, replyTo?: string) =>
      bots.send('bot-1', text, replyTo, key, [file]).catch(() => undefined)
    const first = failedSend('k1', 'With the plan', 'm1')
    const second = failedSend('k2', 'Never mind')
    await fail()
    await Promise.all([first, second])
    render(<BotChat bot={bot} bots={bots} outbox={outbox} live={false} />)
    // The bot's message, and its quote on the failed reply.
    await waitFor(() => expect(screen.getAllByText('Hello there')).toHaveLength(2))
    const rows = document.querySelectorAll('.bot-failed-send')
    expect(rows).toHaveLength(2)
    // The reply's quote and the file's name show on the failed message.
    expect(document.querySelector('[data-message-id="pending:k1"]')).toHaveTextContent('plan.pdf')
    fireEvent.click(within(rows[1] as HTMLElement).getByRole('button', { name: 'Delete' }))
    await open()
    fireEvent.click(within(document.querySelector('.bot-failed-send') as HTMLElement).getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(delivered).toEqual([{ text: 'With the plan', key: 'k1', replyTo: 'm1', files: ['plan.pdf'] }]))
    expect(outbox.items()).toEqual([])
  })
})

describe('what a message on its way shows', () => {
  const sendText = async (text: string) => {
    const input = await screen.findByPlaceholderText('Message Pip')
    fireEvent.change(input, { target: { value: text } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  }

  it('shows its time with a small clock beside it, never "Sending…", and the clock goes once it is sent', async () => {
    let answer: (message: BotChatMessage) => void = () => undefined
    const outbox = new Outbox({ whenOpen: () => Promise.resolve() })
    const bots = stubBots()
    bots.send = (botId, text, replyTo, key) => outbox.enqueue('bot.send', key!, { botId, text }, (id) => new Promise<BotChatMessage>((resolve) => {
      answer = resolve
      void id
    }))
    render(<BotChat bot={bot} bots={bots} outbox={outbox} live />)
    await screen.findByText('Hello there')
    await sendText('Book the table')
    const row = await waitFor(() => document.querySelector<HTMLElement>('[data-message-id^="pending:"]')!)
    const key = row.getAttribute('data-message-id')!.slice('pending:'.length)
    const clock = await screen.findByRole('img', { name: 'Sending' })
    expect(clock).toHaveAttribute('width', '10')
    expect(clock.closest('.bot-group-time')?.querySelector('time')).toBeTruthy()
    expect(screen.queryByText('Sending…')).toBeNull()
    expect(screen.queryByText('Waiting to send…')).toBeNull()
    await act(async () => answer({ seq: 2, id: 'sent-1', at: '2026-11-12T10:05:00.000Z', author: 'owner', kind: 'text', text: 'Book the table', chips: [], clientRequestId: key } as BotChatMessage))
    await waitFor(() => expect(document.querySelector('[data-message-id="sent-1"]')).toHaveTextContent('Book the table'))
    expect(screen.queryByRole('img', { name: 'Sending' })).toBeNull()
  })

  it('shows the same clock while it waits for the link, named for screen readers', async () => {
    const outbox = new Outbox({ whenOpen: () => new Promise(() => undefined) })
    void outbox.enqueue('bot.send', 'k1', { botId: 'bot-1', text: 'first' }, async () => undefined)
    render(<BotChat bot={bot} bots={stubBots()} outbox={outbox} live={false} />)
    expect(await screen.findByRole('img', { name: 'Waiting to send' })).toBeInTheDocument()
    expect(screen.queryByText('Waiting to send…')).toBeNull()
  })

  it('takes a waiting message back with Delete once the link has been down for a moment', async () => {
    const outbox = new Outbox({ whenOpen: () => new Promise(() => undefined) })
    const settled = outbox.enqueue('bot.send', 'k1', { botId: 'bot-1', text: 'first' }, async () => undefined).catch((error: unknown) => error)
    render(<BotChat bot={bot} bots={stubBots()} outbox={outbox} live={false} />)
    await screen.findByText('first')
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull()
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }, { timeout: 5_000 }))
    expect(isTakenBack(await settled)).toBe(true)
    await waitFor(() => expect(screen.queryByText('first')).toBeNull())
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('keeps the bubble at full strength while it is on its way', () => {
    const css = readFileSync(resolve(__dirname, '../../src/ui/bots/bots.css'), 'utf8')
    expect(css).not.toMatch(/\.bot-you\.is-pending\s*\{[^}]*opacity/)
  })

  it('keeps the clock on a newer message on its way next to an older one that was not sent', async () => {
    let down = true
    const outbox = new Outbox({ whenOpen: () => (down ? Promise.reject(new LinkDownError('Couldn’t reach Studio.')) : new Promise(() => undefined)) })
    await outbox.enqueue('bot.send', 'k-old', { botId: 'bot-1', text: 'Book the table' }, async () => undefined).catch(() => undefined)
    down = false
    void outbox.enqueue('bot.send', 'k-new', { botId: 'bot-1', text: 'And a taxi' }, async () => undefined)
    render(<BotChat bot={bot} bots={stubBots()} outbox={outbox} live={false} />)
    await screen.findByText('And a taxi')
    // Two of the owner's messages a moment apart, one not sent and one waiting: each says how it stands under itself.
    const clock = await screen.findByRole('img', { name: 'Waiting to send' })
    const newer = document.querySelector('[data-message-id="pending:k-new"]')!
    const older = document.querySelector('[data-message-id="pending:k-old"]')!
    expect(older.compareDocumentPosition(newer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(newer.compareDocumentPosition(clock) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(document.querySelector('.bot-failed-send')).toHaveTextContent('Not sent · Retry · Delete')
  })

  it('says "Not sent · Retry · Delete" when it could not get through, and why only for a refusal', async () => {
    const down = new Outbox({ whenOpen: () => Promise.reject(new LinkDownError('Couldn’t reach Studio.')) })
    await down.enqueue('bot.send', 'k1', { botId: 'bot-1', text: 'Book the table' }, async () => undefined).catch(() => undefined)
    const view = render(<BotChat bot={bot} bots={stubBots()} outbox={down} />)
    await waitFor(() => expect(document.querySelector('.bot-failed-send')).toHaveTextContent(/^Not sent · Retry · Delete$/))
    view.unmount()
    const open = new Outbox({ whenOpen: () => Promise.resolve() })
    await open.enqueue('bot.send', 'k2', { botId: 'bot-1', text: 'Book the table' }, async () => { throw new Error('This bot is moving to another computer.') }).catch(() => undefined)
    render(<BotChat bot={bot} bots={stubBots()} outbox={open} />)
    await waitFor(() => expect(document.querySelector('.bot-failed-send')).toHaveTextContent(/^Not sent: This bot is moving to another computer · Retry · Delete$/))
  })
})

describe('a send whose answer never comes back', () => {
  const sendText = async (text: string) => {
    const input = await screen.findByPlaceholderText('Message Pip')
    fireEvent.change(input, { target: { value: text } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  }

  it('shows as sent once the chat shows it, and the message behind it goes', async () => {
    const outbox = new Outbox({ whenOpen: () => Promise.resolve() })
    const delivered: string[] = []
    const saved: BotChatMessage[] = [{ seq: 1, id: 'm1', at: '2026-11-12T10:00:00.000Z', author: 'bot', kind: 'text', text: 'Hello there', chips: [] }]
    const bots = stubBots()
    bots.chat = vi.fn(async () => ({ messages: [...saved] }))
    bots.send = (botId, text, replyTo, key) => outbox.enqueue('bot.send', key!, { botId, text }, (id) => {
      delivered.push(text)
      const message = { seq: 10 + delivered.length, id: `sent-${delivered.length}`, at: '2026-11-12T10:05:00.000Z', author: 'owner', kind: 'text', text, chips: [], clientRequestId: id } as BotChatMessage
      saved.push(message)
      // The computer keeps the first message, but its answer is lost on the way back.
      return delivered.length === 1 ? new Promise<BotChatMessage>(() => undefined) : Promise.resolve(message)
    })
    render(<BotChat bot={bot} bots={bots} outbox={outbox} live />)
    await screen.findByText('Hello there')
    await sendText('Book the table')
    await screen.findByRole('img', { name: 'Sending' })
    await sendText('And a taxi')
    await waitFor(() => expect(delivered).toEqual(['Book the table']))
    // The computer saved the message, so the chat's live view brings it.
    await act(refreshChats)
    await waitFor(() => expect(delivered).toEqual(['Book the table', 'And a taxi']))
    await waitFor(() => expect(screen.queryByRole('img', { name: 'Sending' })).not.toBeInTheDocument())
    expect(document.querySelector('[data-message-id="sent-1"]')).toHaveTextContent('Book the table')
    expect(document.querySelector('[data-message-id="sent-2"]')).toHaveTextContent('And a taxi')
    expect(document.querySelectorAll('[data-message-id^="pending:"]')).toHaveLength(0)
    expect(outbox.items()).toEqual([])
  })

  it('shows as sent when it failed but reached the computer', async () => {
    const outbox = new Outbox({ whenOpen: () => Promise.resolve() }, { giveUpAfterMs: 100 })
    const saved: BotChatMessage[] = [{ seq: 1, id: 'm1', at: '2026-11-12T10:00:00.000Z', author: 'bot', kind: 'text', text: 'Hello there', chips: [] }]
    const bots = stubBots()
    bots.chat = vi.fn(async () => ({ messages: [...saved] }))
    bots.send = (botId, text, replyTo, key) => outbox.enqueue('bot.send', key!, { botId, text }, async (id) => {
      // Kept by the computer, but the call ran out of time before its answer came back.
      saved.push({ seq: 11, id: 'sent-1', at: '2026-11-12T10:05:00.000Z', author: 'owner', kind: 'text', text, chips: [], clientRequestId: id } as BotChatMessage)
      throw Object.assign(new Error('The computer didn’t answer.'), { code: 'deadline_exceeded' })
    })
    render(<BotChat bot={bot} bots={bots} outbox={outbox} live />)
    await screen.findByText('Hello there')
    await sendText('Book the table')
    await screen.findByText(/Not sent/)
    await act(refreshChats)
    expect(document.querySelector('[data-message-id="sent-1"]')).toHaveTextContent('Book the table')
    expect(screen.queryByText(/Not sent/)).not.toBeInTheDocument()
    expect(screen.queryByRole('img', { name: 'Sending' })).not.toBeInTheDocument()
    await waitFor(() => expect(outbox.items()).toEqual([]))
  })
})
