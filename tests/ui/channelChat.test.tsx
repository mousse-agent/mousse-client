import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ChannelChat, forgetUnconfirmedSends } from '../../src/ui/groups/ChannelChat'
import type { Request } from '../../src/ui/groups/contract'
import { atlas, design } from './atlas'

afterEach(() => { cleanup(); forgetUnconfirmedSends() })

const page = (messages: { messageId: string; sequence: string; memberId: string; text: string }[], head = '2') =>
  ({ groupId: 'atlas', channelId: 'd', head, messages })

function open(request: ReturnType<typeof vi.fn>, writable = true, adminsOnly = false, role: 'owner' | 'member' = 'owner') {
  const group = { ...atlas(), role }
  render(<ChannelChat group={group} channel={{ ...design(group), adminsOnly }} request={request as unknown as Request} writable={writable} />)
}

it('shows the history with member names', async () => {
  const request = vi.fn().mockResolvedValueOnce(page([
    { messageId: 'm1', sequence: '1', memberId: 'jo', text: 'Hi' },
    { messageId: 'm2', sequence: '2', memberId: 'mina', text: 'Hello' },
  ]))
  open(request)
  expect(await screen.findByText('Hi')).toBeInTheDocument()
  expect(screen.getByText('Jo')).toBeInTheDocument()
  expect(request).toHaveBeenCalledWith('groups.open', { groupId: 'atlas', channelId: 'd' })
})

it('retries a failed send with the same client message ID and text', async () => {
  const request = vi.fn()
    .mockResolvedValueOnce(page([]))
    .mockRejectedValueOnce({ code: 'timeout' })
    .mockImplementationOnce(async (_: string, input: { clientMessageId: string }) => ({ groupId: 'atlas', channelId: 'd', clientMessageId: input.clientMessageId, messageId: 'm3', sequence: '3' }))
    .mockResolvedValueOnce(page([{ messageId: 'm3', sequence: '3', memberId: 'mina', text: 'Ship it' }], '3'))
  open(request)
  const box = await screen.findByRole('textbox', { name: 'Message' })
  fireEvent.change(box, { target: { value: 'Ship it' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  const retry = await screen.findByRole('button', { name: 'Try again' })
  const first = request.mock.calls[1]
  expect(first[0]).toBe('groups.send')
  expect(first[1]).toEqual({ groupId: 'atlas', channelId: 'd', clientMessageId: expect.stringMatching(/^[0-9a-f]{32}$/), text: 'Ship it', mentions: [] })
  fireEvent.click(retry)
  await waitFor(() => expect(request.mock.calls[2]).toEqual(first))
  expect(await screen.findByText('Ship it', { selector: 'p' })).toBeInTheDocument()
  expect(request).toHaveBeenLastCalledWith('groups.open', { groupId: 'atlas', channelId: 'd' })
})

it('does not let members post in an admins-only channel or anyone post while offline', async () => {
  const request = vi.fn().mockResolvedValue(page([]))
  open(request, true, true, 'member')
  expect(await screen.findByText('Only admins can post in this channel.')).toBeInTheDocument()
  expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull()
  cleanup()
  open(request, false)
  expect(await screen.findByRole('button', { name: 'Send' })).toBeDisabled()
})

it('keeps the draft for a retry when the receipt names another message', async () => {
  const request = vi.fn().mockResolvedValueOnce(page([]))
    .mockResolvedValueOnce({ groupId: 'atlas', channelId: 'd', clientMessageId: 'other', messageId: 'm3', sequence: '3' })
  open(request)
  fireEvent.change(await screen.findByRole('textbox', { name: 'Message' }), { target: { value: 'Hi' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  expect(await screen.findByRole('button', { name: 'Try again' })).toBeInTheDocument()
})

it('keeps the client message ID across a remount and clears the text on Discard', async () => {
  const request = vi.fn().mockResolvedValueOnce(page([])).mockRejectedValueOnce({ code: 'timeout' })
  open(request)
  fireEvent.change(await screen.findByRole('textbox', { name: 'Message' }), { target: { value: 'Once' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await screen.findByRole('button', { name: 'Try again' })
  const first = request.mock.calls[1][1]
  cleanup()
  request.mockResolvedValueOnce(page([])).mockRejectedValueOnce({ code: 'timeout' })
  open(request)
  fireEvent.click(await screen.findByRole('button', { name: 'Try again' }))
  await waitFor(() => expect(request.mock.calls[3][1]).toEqual(first))
  fireEvent.click(await screen.findByRole('button', { name: 'Discard' }))
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('')
})

it('treats a receipt without messageId or sequence as unconfirmed', async () => {
  const request = vi.fn().mockResolvedValueOnce(page([]))
    .mockImplementationOnce(async (_: string, input: { clientMessageId: string }) => ({ groupId: 'atlas', channelId: 'd', clientMessageId: input.clientMessageId }))
  open(request)
  fireEvent.change(await screen.findByRole('textbox', { name: 'Message' }), { target: { value: 'Hi' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  expect(await screen.findByRole('button', { name: 'Try again' })).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
})

// `design` holds only Notes; Build is in the Group but not in this channel.
it.each([
  ['a bot of this channel', '@notes, sum this up', ['notes']],
  ['a bot tagged twice, in any case', '(@NOTES) and @Notes', ['notes']],
  ['a bot that is not in this channel', '@Build go', []],
  ['part of a longer word', 'me@notes and @Notes2', []],
  ['a longer name before a shorter one in it', '@Notes Two please', ['two']],
  ['a bot that is inactive', '@Old hi', []],
] as const)('names %s to the server, as bots answer only that', async (_name, text, mentions) => {
  const request = vi.fn().mockResolvedValueOnce(page([])).mockRejectedValue({ code: 'timeout' })
  const group = atlas()
  const bot = { ownerMemberId: 'mina', online: true }
  group.bots.push({ ...bot, botId: 'two', name: 'Notes Two' }, { ...bot, botId: 'old', name: 'Old', online: false, inactive: true })
  render(<ChannelChat group={group} channel={{ ...design(group), botIds: ['notes', 'two', 'old'] }} request={request as unknown as Request} writable />)
  fireEvent.change(await screen.findByRole('textbox', { name: 'Message' }), { target: { value: text } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await screen.findByRole('button', { name: 'Try again' })
  expect(request.mock.calls[1]).toEqual(['groups.send', expect.objectContaining({ text, mentions })])
})

it('keeps an unsent draft when the chat is closed and opened again, and when posting becomes admins only', async () => {
  const request = vi.fn().mockResolvedValue(page([]))
  open(request)
  fireEvent.change(await screen.findByRole('textbox', { name: 'Message' }), { target: { value: 'half done' } })
  cleanup()
  open(request, true, true, 'member')
  expect(await screen.findByText('Only admins can post in this channel.')).toBeInTheDocument()
  expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull()
  cleanup()
  open(request)
  expect(await screen.findByRole('textbox', { name: 'Message' })).toHaveValue('half done')
})

it('forgets drafts on sign-out', async () => {
  const request = vi.fn().mockResolvedValue(page([]))
  open(request)
  fireEvent.change(await screen.findByRole('textbox', { name: 'Message' }), { target: { value: 'secret' } })
  cleanup()
  forgetUnconfirmedSends()
  open(request)
  expect(await screen.findByRole('textbox', { name: 'Message' })).toHaveValue('')
})

it('drops the draft and an unconfirmed send when the channel is refused, so neither comes back', async () => {
  const request = vi.fn().mockResolvedValueOnce(page([]))
  open(request)
  fireEvent.change(await screen.findByRole('textbox', { name: 'Message' }), { target: { value: 'private' } })
  cleanup()
  request.mockRejectedValueOnce({ code: 'access_denied' })
  open(request)
  expect(await screen.findByText('Could not load messages.')).toBeInTheDocument()
  expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull()
  cleanup()
  request.mockResolvedValue(page([]))
  open(request)
  expect(await screen.findByRole('textbox', { name: 'Message' })).toHaveValue('')
})

it('keeps a send that ends after the channel was refused from bringing its text back', async () => {
  let heard!: () => void
  let fail!: (reason: unknown) => void
  const request = vi.fn((method: string) => method === 'groups.send'
    ? new Promise((_, reject) => { fail = reject })
    : request.mock.calls.filter(([m]) => m === 'groups.open').length > 1 ? Promise.reject({ code: 'access_denied' }) : Promise.resolve(page([])))
  const group = atlas()
  render(<ChannelChat group={group} channel={design(group)} request={request as unknown as Request} writable
    hear={(_g, _c, on) => { heard = on; return () => {} }} />)
  fireEvent.change(await screen.findByRole('textbox', { name: 'Message' }), { target: { value: 'private' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  heard()
  expect(await screen.findByText('Could not load messages.')).toBeInTheDocument()
  await act(async () => fail({ code: 'timeout' }))
  expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull()
  expect(screen.queryByText('Not sent yet.')).toBeNull()
  expect(screen.getByText('You can’t post here right now.')).toBeInTheDocument()
  // Nothing of it waits for when the channel can be read again.
  cleanup()
  render(<ChannelChat group={group} channel={design(group)} request={vi.fn().mockResolvedValue(page([])) as unknown as Request} writable />)
  expect(await screen.findByRole('textbox', { name: 'Message' })).toHaveValue('')
  expect(screen.queryByText('Not sent yet.')).toBeNull()
})

it('scrolls its own timeline to the newest message, so the composer below never covers it', async () => {
  const height = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight')
  Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get: () => 900 })
  try {
    open(vi.fn().mockResolvedValue(page([{ messageId: 'm1', sequence: '1', memberId: 'jo', text: 'Latest' }])))
    const list = await screen.findByRole('list', { name: 'Messages' })
    const box = list.parentElement!
    expect(box).toHaveClass('mg-chat__timeline')
    expect(box.scrollTop).toBe(900)
    // The composer is outside what scrolls.
    expect(box.contains(screen.getByRole('textbox', { name: 'Message' }))).toBe(false)
  } finally {
    if (height) Object.defineProperty(HTMLElement.prototype, 'scrollHeight', height)
    else delete (HTMLElement.prototype as { scrollHeight?: number }).scrollHeight
  }
})
