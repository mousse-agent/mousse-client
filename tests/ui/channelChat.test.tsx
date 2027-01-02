import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ChannelChat, forgetUnconfirmedSends } from '../../src/ui/groups/ChannelChat'
import type { Changed, Request } from '../../src/ui/groups/contract'
import { ToastHost } from '../../src/ui/toast/ToastHost'
import { resetToasts } from '../../src/ui/toast/toastStore'
import { atlas, design } from './atlas'
import { cutOff, wholePage } from './whole'

vi.mock('../../src/ui/groups/groupOutbox', () => import('./impatientOutbox'))

afterEach(() => { cleanup(); forgetUnconfirmedSends() })

const page = (messages: { messageId: string; sequence: string; memberId: string; text: string }[], head = '2') =>
  wholePage({ groupId: 'atlas', channelId: 'd', head, messages })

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

describe('a key in the box', () => {
  const KEY = `sk-${'A'.repeat(48)}`
  const hint = () => screen.queryByTestId('key-hint')
  const write = async (value: string) => fireEvent.change(await screen.findByRole('textbox', { name: 'Message' }), { target: { value } })
  afterEach(() => localStorage.clear())

  it('says who could use it, and takes it out or sends it: nothing here keeps it', async () => {
    const request = vi.fn().mockResolvedValueOnce(page([])).mockImplementation(async (method: string, input: { clientMessageId: string }) => {
      if (method === 'groups.send') return { groupId: 'atlas', channelId: 'd', clientMessageId: input.clientMessageId, messageId: 'm3', sequence: '3' }
      return page([])
    })
    open(request)
    await write(`Use ${KEY} for the printer`)
    expect(hint()).toHaveTextContent('Looks like a key. Whoever reads this message can use it.')
    expect(within(hint()!).getAllByRole('button').map(button => button.textContent)).toEqual(['Remove it', 'Send as is'])
    fireEvent.click(screen.getByRole('button', { name: 'Remove it' }))
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('Use  for the printer')
    expect(hint()).toBeNull()

    await write(KEY)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send as is' })) })
    expect(request.mock.calls.find(([method]) => method === 'groups.send')![1]).toMatchObject({ text: KEY })
    // Said once in this channel.
    await write(KEY)
    expect(hint()).toBeNull()
  })

  it('takes out only the two halves of an AWS key, never the words between them', async () => {
    open(vi.fn().mockResolvedValue(page([])))
    await write('Use AKIAIOSFODNN7EXAMPLE for the nightly copy, its secret is wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY until Friday')
    fireEvent.click(screen.getByRole('button', { name: 'Remove it' }))
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('Use  for the nightly copy, its secret is  until Friday')
    expect(hint()).toBeNull()
  })

  it('goes on warning of a key in a message too long to go', async () => {
    const request = vi.fn().mockResolvedValue(page([]))
    open(request)
    const long = `${KEY} ${'word '.repeat(4000)}`
    await write(long)
    fireEvent.click(screen.getByRole('button', { name: 'Send as is' }))
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue(long))
    expect(hint()).not.toBeNull()
    expect(request.mock.calls.filter(([method]) => method === 'groups.send')).toEqual([])
  })

  it('keeps warning while nothing can be sent', async () => {
    open(vi.fn().mockResolvedValue(page([])), false)
    await write(KEY)
    expect(screen.getByRole('button', { name: 'Send as is' })).toBeDisabled()
    expect(hint()).not.toBeNull()
  })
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
  const retry = await screen.findByRole('button', { name: 'Retry' })
  const first = request.mock.calls[1]
  expect(first[0]).toBe('groups.send')
  expect(first[1]).toEqual({ groupId: 'atlas', channelId: 'd', clientMessageId: expect.stringMatching(/^[0-9a-f]{32}$/), createdAt: expect.any(Number), text: 'Ship it', mentions: [] })
  fireEvent.click(retry)
  await waitFor(() => expect(request.mock.calls[2]).toEqual(first))
  expect(await screen.findByText('Ship it', { selector: '.mg-msg__text' })).toBeInTheDocument()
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
  expect(await screen.findByRole('button', { name: 'Retry' })).toBeInTheDocument()
})

it('keeps the client message ID across a remount, and Remove lets the message go', async () => {
  const request = vi.fn().mockResolvedValueOnce(page([])).mockRejectedValueOnce({ code: 'timeout' })
  open(request)
  fireEvent.change(await screen.findByRole('textbox', { name: 'Message' }), { target: { value: 'Once' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await screen.findByRole('button', { name: 'Retry' })
  const first = request.mock.calls[1][1]
  cleanup()
  request.mockResolvedValueOnce(page([])).mockRejectedValueOnce({ code: 'timeout' })
  open(request)
  fireEvent.click(await screen.findByRole('button', { name: 'Retry' }))
  await waitFor(() => expect(request.mock.calls[3][1]).toEqual(first))
  fireEvent.click(await screen.findByRole('button', { name: 'Remove' }))
  expect(screen.queryByText('Once')).toBeNull()
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('')
})

it('treats a receipt without messageId or sequence as unconfirmed', async () => {
  const request = vi.fn().mockResolvedValueOnce(page([]))
    .mockImplementationOnce(async (_: string, input: { clientMessageId: string }) => ({ groupId: 'atlas', channelId: 'd', clientMessageId: input.clientMessageId }))
  open(request)
  fireEvent.change(await screen.findByRole('textbox', { name: 'Message' }), { target: { value: 'Hi' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  expect(await screen.findByRole('button', { name: 'Retry' })).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
})

it.each(['@Notes, sum this up', '@Build go', '[@Notes](mousse://bot/notes) hi', '@Jo look'])('sends %s as words that name no bot, also on Retry', async text => {
  const request = vi.fn().mockResolvedValueOnce(page([])).mockRejectedValueOnce({ code: 'timeout' }).mockImplementationOnce(receipt('m3', '3')).mockResolvedValue(page([]))
  open(request)
  fireEvent.change(await screen.findByRole('textbox', { name: 'Message' }), { target: { value: text } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Retry' }))
  await waitFor(() => expect(request.mock.calls.filter(([m]) => m === 'groups.send')).toHaveLength(2))
  const [first, again] = request.mock.calls.filter(([m]) => m === 'groups.send').map(([, input]) => input)
  expect(first).toEqual({ groupId: 'atlas', channelId: 'd', clientMessageId: expect.any(String), createdAt: expect.any(Number), text, mentions: [] })
  expect(again).toEqual(first)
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

it('keeps what the person wrote when the channel is refused, read-only with Copy and Remove, and posting back once allowed', async () => {
  const request = vi.fn().mockResolvedValueOnce(page([{ messageId: 'm1', sequence: '1', memberId: 'jo', text: 'Old secret' }]))
  open(request)
  fireEvent.change(await screen.findByRole('textbox', { name: 'Message' }), { target: { value: 'my words' } })
  cleanup()
  request.mockRejectedValueOnce({ code: 'access_denied' })
  open(request)
  expect(await screen.findByText(/You can’t post here any more/)).toBeInTheDocument()
  // The history goes, the person's text stays, and nothing can be sent.
  expect(screen.queryByText('Old secret')).toBeNull()
  expect(screen.getByRole('textbox', { name: 'What you wrote' })).toHaveValue('my words')
  expect(screen.getByRole('textbox', { name: 'What you wrote' })).toHaveAttribute('readonly')
  expect(screen.queryByRole('button', { name: 'Send' })).toBeNull()
  const write = vi.fn().mockResolvedValue(undefined)
  Object.assign(navigator, { clipboard: { writeText: write } })
  fireEvent.click(screen.getByRole('button', { name: 'Copy' }))
  expect(write).toHaveBeenCalledWith('my words')
  expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument()
  // Allowed again: a later read brings posting back, with the text.
  cleanup()
  request.mockResolvedValue(page([]))
  open(request)
  expect(await screen.findByRole('textbox', { name: 'Message' })).toHaveValue('my words')
  expect(screen.queryByText(/You can’t post here any more/)).toBeNull()
})

it('removes the kept text only when the person asks', async () => {
  const request = vi.fn().mockResolvedValueOnce(page([]))
  open(request)
  fireEvent.change(await screen.findByRole('textbox', { name: 'Message' }), { target: { value: 'my words' } })
  cleanup()
  request.mockRejectedValueOnce({ code: 'not_found' })
  open(request)
  fireEvent.click(await screen.findByRole('button', { name: 'Remove' }))
  expect(screen.queryByRole('textbox', { name: 'What you wrote' })).toBeNull()
  expect(screen.getByText('You can’t post here any more.')).toBeInTheDocument()
  cleanup()
  request.mockResolvedValue(page([]))
  open(request)
  expect(await screen.findByRole('textbox', { name: 'Message' })).toHaveValue('')
})

it('keeps a send that fails after a refusal with its text and a warning, and never sends it again by itself', async () => {
  let heard!: (event: Changed) => void
  let fail!: (reason: unknown) => void
  const request = vi.fn((method: string) => method === 'groups.send'
    ? new Promise((_, reject) => { fail = reject })
    : request.mock.calls.filter(([m]) => m === 'groups.open').length > 1 ? Promise.reject({ code: 'access_denied' }) : Promise.resolve(page([])))
  const group = atlas()
  render(<ChannelChat group={group} channel={design(group)} request={request as unknown as Request} writable
    hear={(_g, _c, on) => { heard = on; return () => {} }} />)
  fireEvent.change(await screen.findByRole('textbox', { name: 'Message' }), { target: { value: 'on its way' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  heard(cutOff())
  expect(await screen.findByText('Could not load messages.')).toBeInTheDocument()
  await act(async () => fail({ code: 'timeout' }))
  expect(await screen.findByText(/This message may not have been sent/)).toBeInTheDocument()
  expect(screen.getByRole('textbox', { name: 'What you wrote' })).toHaveValue('on its way')
  expect(request.mock.calls.filter(([m]) => m === 'groups.send')).toHaveLength(1)
})

it('finishes a send whose receipt comes after a refusal of an older read', async () => {
  let answer!: (receipt: unknown) => void
  let refuseOld!: (reason: unknown) => void
  let opens = 0
  const request = vi.fn((method: string, input: { clientMessageId?: string }) => {
    if (method === 'groups.send') return new Promise(resolve => { answer = () => resolve({ groupId: 'atlas', channelId: 'd', clientMessageId: input.clientMessageId, messageId: 'm9', sequence: '9' }) })
    opens++
    if (opens === 2) return new Promise((_, reject) => { refuseOld = reject })
    return Promise.resolve(page([]))
  })
  let heard!: (event: Changed) => void
  const group = atlas()
  render(<ChannelChat group={group} channel={design(group)} request={request as unknown as Request} writable
    hear={(_g, _c, on) => { heard = on; return () => {} }} />)
  fireEvent.change(await screen.findByRole('textbox', { name: 'Message' }), { target: { value: 'hello' } })
  heard(cutOff())
  await act(async () => {})
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await act(async () => answer(undefined))
  // The send read the channel again (a third read, shown); the second, older one is refused only now.
  await act(async () => refuseOld({ code: 'access_denied' }))
  expect(screen.queryByText(/You can’t post here any more/)).toBeNull()
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('')
  expect(screen.getByRole('button', { name: 'Send' })).toBeInTheDocument()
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

it('keeps the text when a refusal lands after the chat closed, and shows it on reopening', async () => {
  let refuse!: (reason: unknown) => void
  const request = vi.fn().mockResolvedValueOnce(page([]))
    .mockImplementationOnce(() => new Promise((_, reject) => { refuse = reject }))
  let heard!: (event: Changed) => void
  const group = atlas()
  render(<ChannelChat group={group} channel={design(group)} request={request as unknown as Request} writable
    hear={(_g, _c, on) => { heard = on; return () => {} }} />)
  fireEvent.change(await screen.findByRole('textbox', { name: 'Message' }), { target: { value: 'closed meanwhile' } })
  heard(cutOff())
  cleanup()
  await act(async () => refuse({ code: 'access_denied' }))
  request.mockRejectedValueOnce({ code: 'access_denied' })
  open(request)
  expect(await screen.findByRole('textbox', { name: 'What you wrote' })).toHaveValue('closed meanwhile')
  expect(screen.getByText(/You can’t post here any more/)).toBeInTheDocument()
})

it('does not bring back text the person removed when posting comes back', async () => {
  let heard!: (event: Changed) => void
  const request = vi.fn().mockResolvedValueOnce(page([])).mockRejectedValueOnce({ code: 'access_denied' }).mockResolvedValue(page([]))
  const group = atlas()
  render(<ChannelChat group={group} channel={design(group)} request={request as unknown as Request} writable
    hear={(_g, _c, on) => { heard = on; return () => {} }} />)
  fireEvent.change(await screen.findByRole('textbox', { name: 'Message' }), { target: { value: 'removed by me' } })
  await act(async () => heard(cutOff()))
  fireEvent.click(await screen.findByRole('button', { name: 'Remove' }))
  await act(async () => heard(cutOff()))
  expect(await screen.findByRole('textbox', { name: 'Message' })).toHaveValue('')
})

it('keeps a send refused by the server with its text and a warning, and takes the history away', async () => {
  const request = vi.fn((method: string) => method === 'groups.send' ? Promise.reject({ code: 'access_denied' })
    : Promise.resolve(page([{ messageId: 'm1', sequence: '1', memberId: 'jo', text: 'Old' }])))
  open(request)
  fireEvent.change(await screen.findByRole('textbox', { name: 'Message' }), { target: { value: 'refused send' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  expect(await screen.findByText(/This message may not have been sent/)).toBeInTheDocument()
  expect(screen.getByRole('textbox', { name: 'What you wrote' })).toHaveValue('refused send')
  expect(screen.queryByText('Old')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
})

it('keeps a send whose receipt is not right after the chat closed, as not sent yet', async () => {
  let answer!: (receipt: unknown) => void
  const request = vi.fn((method: string) => method === 'groups.send' ? new Promise(resolve => { answer = resolve }) : Promise.resolve(page([])))
  open(request)
  fireEvent.change(await screen.findByRole('textbox', { name: 'Message' }), { target: { value: 'maybe sent' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  cleanup()
  await act(async () => answer({ groupId: 'atlas', channelId: 'd', clientMessageId: 'someone-else', messageId: 'x', sequence: '1' }))
  open(vi.fn().mockResolvedValue(page([])))
  // In the timeline, as the desktop's: it may have gone before the chat closed, and Retry never sends it twice.
  expect(await screen.findByText(/May not have been sent/)).toBeInTheDocument()
  expect(screen.getByText('maybe sent', { selector: '.mg-msg__text' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument()
})

it('orders refusals across screens: one older than a read that answered keeps posting', async () => {
  const { channelRead, channelAnswered, loseChannelAfter, keptText: kept } = await import('../../src/ui/groups/ChannelChat')
  const older = channelRead('atlas', 'z'), newer = channelRead('atlas', 'z')
  channelAnswered('atlas', 'z', newer)
  expect(loseChannelAfter('atlas', 'z', older)).toBe(false)
  expect(loseChannelAfter('atlas', 'z', channelRead('atlas', 'z'))).toBe(true)
  expect(kept('atlas', 'z')).toBeUndefined()
})

it('does not bring history back from a read that started before a refused send', async () => {
  let heard!: (event: Changed) => void
  let late!: (page: unknown) => void
  let opens = 0
  const request = vi.fn((method: string) => {
    if (method === 'groups.send') return Promise.reject({ code: 'access_denied' })
    opens++
    return opens === 2 ? new Promise(resolve => { late = resolve }) : Promise.resolve(page([]))
  })
  const group = atlas()
  render(<ChannelChat group={group} channel={design(group)} request={request as unknown as Request} writable
    hear={(_g, _c, on) => { heard = on; return () => {} }} />)
  fireEvent.change(await screen.findByRole('textbox', { name: 'Message' }), { target: { value: 'refused' } })
  heard(cutOff())
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await screen.findByText(/This message may not have been sent/)
  await act(async () => late(page([{ messageId: 'p', sequence: '1', memberId: 'jo', text: 'Private history' }])))
  expect(screen.queryByText('Private history')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Send' })).toBeNull()
})

it('keeps a refusal over an older read that answers after it, and over a read from before a sign-out', async () => {
  const { channelRead, channelAnswered, loseChannelAfter, keptText: kept } = await import('../../src/ui/groups/ChannelChat')
  const one = channelRead('atlas', 'y'), two = channelRead('atlas', 'y')
  expect(loseChannelAfter('atlas', 'y', two)).toBe(true)
  // The older read answers after the refusal: the channel stays lost.
  expect(channelAnswered('atlas', 'y', one)).toBe(false)
  const before = channelRead('atlas', 'x')
  forgetUnconfirmedSends()
  const after = channelRead('atlas', 'x')
  expect(channelAnswered('atlas', 'x', after)).toBe(true)
  // A refusal from the earlier sign-in, late, is of no one now.
  expect(loseChannelAfter('atlas', 'x', before)).toBe(false)
  expect(kept('atlas', 'x')).toBeUndefined()
})

it('shows no history from a reopened chat’s read when the earlier send is refused while it is on its way', async () => {
  let refuseSend!: (reason: unknown) => void
  let answerRead!: (page: unknown) => void
  const first = vi.fn((method: string) => method === 'groups.send' ? new Promise((_, reject) => { refuseSend = reject }) : Promise.resolve(page([])))
  open(first)
  fireEvent.change(await screen.findByRole('textbox', { name: 'Message' }), { target: { value: 'sent then refused' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  cleanup()
  open(vi.fn(() => new Promise(resolve => { answerRead = resolve })))
  await act(async () => refuseSend({ code: 'access_denied' }))
  await act(async () => answerRead(page([{ messageId: 'p', sequence: '1', memberId: 'jo', text: 'Private history' }])))
  expect(screen.queryByText('Private history')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Send' })).toBeNull()
  expect(await screen.findByRole('textbox', { name: 'What you wrote' })).toHaveValue('sent then refused')
})

it('takes history away from a reopened chat already showing it when the earlier send is refused', async () => {
  let refuseSend!: (reason: unknown) => void
  const first = vi.fn((method: string) => method === 'groups.send' ? new Promise((_, reject) => { refuseSend = reject }) : Promise.resolve(page([])))
  open(first)
  fireEvent.change(await screen.findByRole('textbox', { name: 'Message' }), { target: { value: 'sent then refused' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  cleanup()
  open(vi.fn().mockResolvedValue(page([{ messageId: 'p', sequence: '1', memberId: 'jo', text: 'Private history' }])))
  expect(await screen.findByText('Private history')).toBeInTheDocument()
  await act(async () => refuseSend({ code: 'access_denied' }))
  expect(screen.queryByText('Private history')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Send' })).toBeNull()
  expect(await screen.findByRole('textbox', { name: 'What you wrote' })).toHaveValue('sent then refused')
})

it('holds a refusal over a newer read that has only begun or failed, until a newer one answers', async () => {
  const { channelRead, channelAnswered, loseChannelAfter } = await import('../../src/ui/groups/ChannelChat')
  const older = channelRead('atlas', 'w')
  const newer = channelRead('atlas', 'w')
  // The newer read has begun and then fails offline: it answers nothing, so the older refusal still counts.
  expect(loseChannelAfter('atlas', 'w', older)).toBe(true)
  // Only a newer answer allows the channel again.
  expect(channelAnswered('atlas', 'w', newer)).toBe(true)
})

const receipt = (messageId: string, sequence: string) =>
  async (_: string, input: { clientMessageId: string }) => ({ groupId: 'atlas', channelId: 'd', clientMessageId: input.clientMessageId, messageId, sequence })

it('empties the box on send, shows the message with a clock, and once only when the channel has it', async () => {
  let taken!: () => void
  const request = vi.fn()
    .mockResolvedValueOnce(page([]))
    .mockImplementationOnce((method: string, input: { clientMessageId: string }) => new Promise(resolve => { taken = () => resolve(receipt('m3', '3')(method, input)) }))
    .mockResolvedValueOnce(page([{ messageId: 'm3', sequence: '3', memberId: 'mina', text: 'On its way' }], '3'))
  open(request)
  const box = await screen.findByRole('textbox', { name: 'Message' })
  fireEvent.change(box, { target: { value: 'On its way' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  expect(box).toHaveValue('')
  const own = await screen.findByText('On its way', { selector: '.mg-msg__text' })
  expect(own.closest('li')).toHaveClass('is-own')
  expect(within(own.closest('li')!).getByRole('img', { name: 'Sending' })).toBeInTheDocument()
  await act(async () => taken())
  await waitFor(() => expect(request).toHaveBeenCalledTimes(3))
  await waitFor(() => expect(screen.getAllByText('On its way', { selector: '.mg-msg__text' })).toHaveLength(1))
  expect(screen.queryByRole('img', { name: 'Sending' })).toBeNull()
})

it('says a refused send was not sent, and one with no answer may have been, each with Retry and Remove', async () => {
  const request = vi.fn().mockResolvedValueOnce(page([])).mockRejectedValueOnce({ code: 'rate_limited' })
  open(request)
  fireEvent.change(await screen.findByRole('textbox', { name: 'Message' }), { target: { value: 'Busy' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  expect(await screen.findByText(/^Not sent/)).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Remove' })).toBeInTheDocument()
  // It holds back no other message.
  request.mockImplementationOnce(receipt('m3', '3')).mockResolvedValue(page([{ messageId: 'm3', sequence: '3', memberId: 'mina', text: 'Next' }], '3'))
  fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: 'Next' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await waitFor(() => expect(document.querySelector('[data-message-id="m3"]')).toHaveTextContent('Next'))
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('')
  expect(screen.getByText(/^Not sent/)).toBeInTheDocument()
})

it('holds Retry while the channel is read-only for now', async () => {
  const request = vi.fn().mockResolvedValueOnce(page([])).mockRejectedValueOnce({ code: 'timeout' })
  const group = atlas()
  const view = render(<ChannelChat group={group} channel={design(group)} request={request as unknown as Request} writable />)
  fireEvent.change(await screen.findByRole('textbox', { name: 'Message' }), { target: { value: 'Later' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  expect(await screen.findByText(/May not have been sent/)).toBeInTheDocument()
  view.rerender(<ChannelChat group={group} channel={design(group)} request={request as unknown as Request} writable={false} />)
  expect(screen.getByRole('button', { name: 'Retry' })).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  expect(request).toHaveBeenCalledTimes(2)
})

/** Picks a bot from the list that `@` opens at the end of what is typed. */
async function pick(typed: string, option: string | RegExp) {
  const box = await screen.findByRole('textbox', { name: 'Message' })
  fireEvent.change(box, { target: { value: typed, selectionStart: typed.length } })
  const list = await screen.findByRole('listbox', { name: 'Suggestions' })
  fireEvent.click(within(list).getByRole('option', { name: option }))
  return box
}
const sends = (request: ReturnType<typeof vi.fn>) => request.mock.calls.filter(([m]) => m === 'groups.send').map(([, input]) => input)

it('names a picked bot by its ID, once, and the same again on Retry', async () => {
  const request = vi.fn().mockResolvedValueOnce(page([])).mockRejectedValueOnce({ code: 'timeout' }).mockImplementationOnce(receipt('m3', '3')).mockResolvedValue(page([]))
  open(request)
  const box = await pick('Hi @No', /^Tag Notes/)
  expect(box).toHaveValue('Hi @Notes ')
  fireEvent.change(box, { target: { value: 'Hi @Notes sum up' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Retry' }))
  await waitFor(() => expect(sends(request)).toHaveLength(2))
  expect(sends(request)[0]).toMatchObject({ text: 'Hi @Notes sum up', mentions: ['notes'] })
  expect(sends(request)[1]).toEqual(sends(request)[0])
})

it('forgets a pick once its name is changed, also when the name is typed again', async () => {
  const request = vi.fn().mockResolvedValueOnce(page([])).mockImplementationOnce(receipt('m3', '3')).mockResolvedValue(page([]))
  open(request)
  const box = await pick('@', /^Tag Notes/)
  fireEvent.change(box, { target: { value: '@Note' } })
  fireEvent.change(box, { target: { value: '@Notes hi' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await waitFor(() => expect(sends(request)).toHaveLength(1))
  expect(sends(request)[0]).toMatchObject({ text: '@Notes hi', mentions: [] })
})

it('keeps the pick with the draft when the chat is closed and opened again, and none after a sign-out', async () => {
  const request = vi.fn().mockResolvedValueOnce(page([])).mockResolvedValueOnce(page([])).mockRejectedValue({ code: 'timeout' })
  open(request)
  await pick('@', /^Tag Notes/)
  cleanup()
  open(request)
  expect(await screen.findByRole('textbox', { name: 'Message' })).toHaveValue('@Notes ')
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await waitFor(() => expect(sends(request)[0]).toMatchObject({ mentions: ['notes'] }))
  cleanup()
  forgetUnconfirmedSends()
  open(request)
  fireEvent.change(await screen.findByRole('textbox', { name: 'Message' }), { target: { value: '@Notes look' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await waitFor(() => expect(sends(request)[1]).toMatchObject({ mentions: [] }))
})

it('sends nothing when a picked bot left the channel meanwhile, and keeps the words', async () => {
  const request = vi.fn().mockResolvedValue(page([]))
  const group = atlas()
  const chat = (botIds: string[]) => <ChannelChat group={group} channel={{ ...design(group), botIds }} request={request as unknown as Request} writable />
  const view = render(chat(['notes']))
  await pick('@', /^Tag Notes/)
  view.rerender(chat([]))
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  expect(await screen.findByText('Notes is no longer in #Design. Nothing was sent.')).toBeInTheDocument()
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('@Notes ')
  expect(sends(request)).toHaveLength(0)
})

it('offers only the active bots of this channel, and tells namesakes apart', async () => {
  const group = atlas()
  const bot = { name: 'Notes', online: true }
  group.bots.push({ ...bot, botId: 'jos', ownerMemberId: 'jo' }, { ...bot, botId: 'twin', ownerMemberId: 'jo' },
    { ...bot, botId: 'old', name: 'Old', ownerMemberId: 'jo', inactive: true }, { ...bot, botId: 'idle', name: 'Idle', ownerMemberId: 'jo', active: false })
  const request = vi.fn().mockResolvedValueOnce(page([])).mockImplementationOnce(receipt('m3', '3')).mockResolvedValue(page([]))
  render(<ChannelChat group={group} channel={{ ...design(group), botIds: ['notes', 'jos', 'twin', 'old', 'idle'] }} request={request as unknown as Request} writable />)
  fireEvent.change(await screen.findByRole('textbox', { name: 'Message' }), { target: { value: '@no', selectionStart: 3 } })
  const list = await screen.findByRole('listbox', { name: 'Suggestions' })
  expect(within(list).getAllByRole('option').map(option => option.getAttribute('aria-label') ?? option.textContent)).toEqual(['Tag Notes, Your bot · notes', 'Tag Notes, Jo’s bot · jos', 'Tag Notes, Jo’s bot · twin'])
  fireEvent.click(within(list).getByRole('option', { name: 'Tag Notes, Jo’s bot · twin' }))
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await waitFor(() => expect(sends(request)[0]).toMatchObject({ mentions: ['twin'] }))
})

it('says when the message is too long', async () => {
  open(vi.fn().mockResolvedValue(page([])))
  const box = await screen.findByRole('textbox', { name: 'Message' })
  fireEvent.change(box, { target: { value: 'x'.repeat(16 * 1024 + 1) } })
  expect(await screen.findByText('Shorten your message to send it.')).toBeInTheDocument()
})

it('offers dictation and no voice chat', async () => {
  open(vi.fn().mockResolvedValue(page([])))
  await screen.findByRole('textbox', { name: 'Message' })
  expect(screen.getByRole('button', { name: 'Voice input' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Voice chat' })).toBeNull()
  expect(screen.queryByRole('button', { name: /Attach/ })).toBeNull()
})

it('keeps both a send that may not have gone and the words written after it when the channel is lost, and Remove shows what it removes', async () => {
  let refuse!: (reason: unknown) => void
  const request = vi.fn().mockResolvedValueOnce(page([]))
    .mockImplementationOnce(() => new Promise((_, reject) => { refuse = reject }))
  open(request)
  const box = await screen.findByRole('textbox', { name: 'Message' })
  fireEvent.change(box, { target: { value: 'First' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  fireEvent.change(box, { target: { value: 'Second' } })
  await act(async () => refuse({ code: 'access_denied' }))
  expect(await screen.findByRole('textbox', { name: 'What you wrote' })).toHaveValue('First')
  expect(screen.getByText('This message may not have been sent.')).toBeInTheDocument()
  expect(screen.getByRole('textbox', { name: 'What you were writing' })).toHaveValue('Second')
  // Copy takes both, and Remove lets go of both: what it removes is all on screen.
  const writeText = vi.fn(async () => {})
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  fireEvent.click(screen.getByRole('button', { name: 'Copy' }))
  expect(writeText).toHaveBeenCalledWith('First\n\nSecond')
  fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
  expect(screen.queryByRole('textbox', { name: 'What you wrote' })).toBeNull()
  expect(screen.queryByRole('textbox', { name: 'What you were writing' })).toBeNull()
})

it('shows a late failure\'s Retry at the end, but leaves someone reading older messages where they are', async () => {
  const geometry = { scrollHeight: 900, clientHeight: 300 }
  const height = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight')
  const client = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight')
  Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get: () => geometry.scrollHeight })
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => geometry.clientHeight })
  try {
    let fail!: () => void
    const request = vi.fn().mockResolvedValueOnce(page([{ messageId: 'm1', sequence: '1', memberId: 'jo', text: 'Older' }]))
      .mockImplementationOnce(() => new Promise((_, reject) => { fail = () => reject({ code: 'timeout' }) }))
    open(request)
    const box = (await screen.findByRole('list', { name: 'Messages' })).parentElement!
    fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: 'Late' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByText('Late', { selector: '.mg-msg__text' })
    expect(box.scrollTop).toBe(900)
    // The person scrolls up to read; the failure comes meanwhile.
    box.scrollTop = 100
    fireEvent.scroll(box)
    geometry.scrollHeight = 940
    await act(async () => fail())
    expect(await screen.findByRole('button', { name: 'Retry' })).toBeInTheDocument()
    expect(box.scrollTop).toBe(100)
  } finally {
    if (height) Object.defineProperty(HTMLElement.prototype, 'scrollHeight', height)
    else delete (HTMLElement.prototype as { scrollHeight?: number }).scrollHeight
    if (client) Object.defineProperty(HTMLElement.prototype, 'clientHeight', client)
    else delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight
  }
})

it('shows a send and its Retry while the history could not be read', async () => {
  const request = vi.fn().mockRejectedValueOnce({ code: 'offline' }).mockRejectedValueOnce({ code: 'timeout' })
  open(request)
  expect(await screen.findByText('Could not load messages.')).toBeInTheDocument()
  fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: 'Anyway' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  expect(await screen.findByText(/May not have been sent/)).toBeInTheDocument()
  expect(screen.getByText('Anyway', { selector: '.mg-msg__text' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled()
  expect(screen.getByRole('button', { name: 'Remove' })).toBeInTheDocument()
})

it('holds Retry once posting becomes admins only, and gives it back when it is open again', async () => {
  const request = vi.fn().mockResolvedValueOnce(page([])).mockRejectedValueOnce({ code: 'timeout' })
  const group = { ...atlas(), role: 'member' as const }
  const channel = design(group)
  const view = render(<ChannelChat group={group} channel={channel} request={request as unknown as Request} writable />)
  fireEvent.change(await screen.findByRole('textbox', { name: 'Message' }), { target: { value: 'Member says' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  expect(await screen.findByRole('button', { name: 'Retry' })).toBeEnabled()
  view.rerender(<ChannelChat group={group} channel={{ ...channel, adminsOnly: true }} request={request as unknown as Request} writable />)
  expect(screen.getByRole('button', { name: 'Retry' })).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  expect(request).toHaveBeenCalledTimes(2)
  view.rerender(<ChannelChat group={group} channel={channel} request={request as unknown as Request} writable />)
  expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled()
})

it('keeps a new draft with the same words when the earlier send is confirmed after the chat closed', async () => {
  let confirm!: () => void
  const request = vi.fn().mockResolvedValueOnce(page([]))
    .mockImplementationOnce((method: string, input: { clientMessageId: string }) => new Promise(resolve => { confirm = () => resolve(receipt('m3', '3')(method, input)) }))
  open(request)
  const box = await screen.findByRole('textbox', { name: 'Message' })
  fireEvent.change(box, { target: { value: 'OK' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  fireEvent.change(box, { target: { value: 'OK' } })
  cleanup()
  await act(async () => confirm())
  open(vi.fn().mockResolvedValue(page([{ messageId: 'm3', sequence: '3', memberId: 'mina', text: 'OK' }], '3')))
  expect(await screen.findByRole('textbox', { name: 'Message' })).toHaveValue('OK')
})

// A chat closed and opened again while its send is on its way. The open chat must learn how it ended: a Retry that stays
// after the message went would hold every new one. Inputs: each end, a read that has the message first, an end after a
// removal, sign-out or a newer send, and other channels.
function slowSend() {
  const ends: { input: { clientMessageId: string; text: string }; confirm(messageId?: string): void; fail(reason: unknown): void }[] = []
  let shown = page([])
  const request = vi.fn((method: string, input: never) => method === 'groups.send'
    ? new Promise((resolve, reject) => {
      const sent = input as { groupId: string; channelId: string; clientMessageId: string; text: string }
      ends.push({ input: sent, fail: reject, confirm: (messageId = 'm3') => resolve({ ...sent, messageId, sequence: messageId.slice(1) }) })
    })
    : Promise.resolve(shown))
  const has = (...texts: string[]) => { shown = page(texts.map((text, index) => ({ messageId: `m${index + 3}`, sequence: String(index + 3), memberId: 'mina', text })), String(texts.length + 2)) }
  return { request, ends, has, sends: () => request.mock.calls.filter(([method]) => method === 'groups.send').map(([, input]) => input) }
}
const write = (text: string) => fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: text } })
const tapSend = () => fireEvent.click(screen.getByRole('button', { name: 'Send' }))
const bubbles = () => [...document.querySelectorAll('.mg-msg__text')].map(words => words.textContent)
/** Sends `Hello`, and opens the channel again before it is confirmed. */
async function reopened(slow: ReturnType<typeof slowSend>) {
  open(slow.request)
  await screen.findByText('No messages yet.')
  write('Hello')
  tapSend()
  cleanup()
  open(slow.request)
  await screen.findByText('Hello', { selector: '.mg-msg__text' })
  await act(async () => {})
}

it('shows a send still on its way in a reopened chat, then as sent once confirmed, and lets the next one go', async () => {
  const slow = slowSend()
  await reopened(slow)
  // Not known to have failed: nothing to retry, and no second send of it.
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
  write('Next')
  slow.has('Hello')
  await act(async () => slow.ends[0].confirm())
  expect(bubbles()).toEqual(['Hello'])
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
  // What was being written stays, and goes.
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('Next')
  tapSend()
  expect(slow.sends().map(send => (send as { text: string }).text)).toEqual(['Hello', 'Next'])
  slow.has('Hello', 'Next')
  await act(async () => slow.ends[1].confirm('m4'))
  expect(bubbles()).toEqual(['Hello', 'Next'])
})

it('shows a message once when the reopened chat read it before its send was confirmed, also if no read answers after', async () => {
  const slow = slowSend()
  slow.has()
  open(slow.request)
  await screen.findByText('No messages yet.')
  write('Hello')
  tapSend()
  cleanup()
  slow.has('Hello')
  open(slow.request)
  await screen.findByText('Hello', { selector: '[data-message-id="m3"] .mg-msg__text' })
  slow.request.mockImplementation(() => Promise.reject({ code: 'network' }))
  await act(async () => slow.ends[0].confirm())
  expect(bubbles()).toEqual(['Hello'])
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
})

it.each(['timeout', 'unavailable'])('offers Retry in a reopened chat when the send fails (%s), under the same ID, and never sends by itself', async code => {
  const slow = slowSend()
  await reopened(slow)
  write('A newer draft')
  await act(async () => slow.ends[0].fail({ code }))
  expect(screen.getByText(/May not have been sent/)).toBeInTheDocument()
  expect(slow.sends()).toHaveLength(1)
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  expect(slow.sends()).toHaveLength(2)
  expect(slow.sends()[1]).toEqual(slow.sends()[0])
  // Closed and opened once more during the retry: that one is followed too. The first may have gone all the same.
  cleanup()
  open(slow.request)
  await screen.findByText('Hello', { selector: '.mg-msg__text' })
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
  await act(async () => slow.ends[1].fail({ code: 'offline' }))
  expect(screen.getByText(/May not have been sent/)).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  slow.has('Hello')
  await act(async () => slow.ends[2].confirm())
  expect(new Set(slow.sends().map(send => (send as { clientMessageId: string }).clientMessageId)).size).toBe(1)
  expect(bubbles()).toEqual(['Hello'])
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('A newer draft')
})

it.each([
  ['confirmed', (send: ReturnType<typeof slowSend>['ends'][number]) => send.confirm()],
  ['not sent', (send: ReturnType<typeof slowSend>['ends'][number]) => send.fail({ code: 'timeout' })],
])('changes nothing of a newer send when one let go of before is %s late', async (_end, end) => {
  const { channelAnswered, channelRead, loseChannel, removeKept } = await import('../../src/ui/groups/ChannelChat')
  for (const letGo of [forgetUnconfirmedSends, () => {
    // Removed where the channel was refused, then allowed again.
    loseChannel('atlas', 'd')
    removeKept('atlas', 'd')
    channelAnswered('atlas', 'd', channelRead('atlas', 'd'))
  }]) {
    const slow = slowSend()
    open(slow.request)
    await screen.findByText('No messages yet.')
    write('Hello')
    tapSend()
    cleanup()
    letGo()
    open(slow.request)
    await screen.findByText('No messages yet.')
    write('Newer')
    tapSend()
    await act(async () => end(slow.ends[0]))
    // Still the newer one alone, on its way.
    expect(bubbles()).toEqual(['Newer'])
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
    await act(async () => slow.ends[1].fail({ code: 'timeout' }))
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument()
    cleanup()
    forgetUnconfirmedSends()
  }
})

it('tells no other channel, nor the same one of another Group, how a send ended', async () => {
  const slow = slowSend()
  open(slow.request)
  await screen.findByText('No messages yet.')
  write('Hello')
  tapSend()
  cleanup()
  for (const [groupId, channelId] of [['atlas', 'g'], ['other', 'd']]) {
    const other = slowSend()
    const group = { ...atlas(), groupId }
    render(<ChannelChat group={group} channel={{ ...design(group), channelId }} request={(async (method: string, input: object) => method === 'groups.open'
      ? { ...page([]), groupId, channelId } : other.request(method, input as never)) as unknown as Request} writable />)
    await screen.findByText('No messages yet.')
    write('Elsewhere')
    tapSend()
    await act(async () => {})
    if (channelId === 'd') await act(async () => slow.ends[0].confirm())
    expect(bubbles()).toEqual(['Elsewhere'])
    await act(async () => other.ends[0].confirm())
    cleanup()
  }
})

it.each([['at its end', 600, true], ['scrolled up', 100, false]] as const)('keeps a failed send’s Retry in sight in a reopened chat %s, also when a notice makes the chat shorter at once or a read brings more', async (_where, top, follows) => {
  const slow = slowSend()
  let resized!: () => void
  vi.stubGlobal('ResizeObserver', class { constructor(done: () => void) { resized = done } observe() {} disconnect() {} })
  try {
    await reopened(slow)
    cleanup()
    let told!: (event: Changed) => void
    const group = atlas()
    render(<ChannelChat group={group} channel={design(group)} request={slow.request as unknown as Request} hear={(_group, _channel, read) => { told = read; return () => {} }} writable />)
    await screen.findByText('Hello', { selector: '.mg-msg__text' })
    // jsdom lays nothing out: a chat of 900 in a screen of 300, scrolled no further than its end, as a browser does.
    const box = document.querySelector<HTMLElement>('.mg-chat__timeline')!, size = { scrollHeight: 900, clientHeight: 300 }
    let at = 0
    Object.defineProperties(box, {
      scrollHeight: { get: () => size.scrollHeight }, clientHeight: { get: () => size.clientHeight },
      scrollTop: { get: () => at, set: (to: number) => { at = Math.min(to, size.scrollHeight - size.clientHeight) } },
    })
    resized()
    fireEvent.scroll(box)
    box.scrollTop = top
    fireEvent.scroll(box)
    size.scrollHeight = 940
    await act(async () => slow.ends[0].fail({ code: 'unavailable' }))
    // The browser says it scrolled only on the next frame, when a notice has already taken some of the height.
    size.clientHeight = 200
    fireEvent.scroll(box)
    resized()
    expect(box.scrollTop).toBe(follows ? 740 : 100)
    // The server had it all the same. Read again, it comes above the one with Retry.
    slow.has('Hello')
    size.scrollHeight = 980
    await act(async () => told(cutOff()))
    expect(bubbles()).toEqual(['Hello', 'Hello'])
    expect(box.scrollTop).toBe(follows ? 780 : 100)
  } finally { vi.unstubAllGlobals() }
})

it.each([['at its end', 600, true], ['scrolled up', 100, false]] as const)('keeps the newest message in sight in a chat %s when a notice comes over the messages', async (_where, top, follows) => {
  let told!: (event: Changed) => void
  const group = atlas(), request = vi.fn().mockResolvedValueOnce(page([{ messageId: 'm1', sequence: '1', memberId: 'jo', text: 'Hello' }])).mockRejectedValue({ code: 'unavailable' })
  render(<ChannelChat group={group} channel={design(group)} request={request as unknown as Request} hear={(_group, _channel, read) => { told = read; return () => {} }} writable />)
  await screen.findByText('Hello')
  const box = document.querySelector<HTMLElement>('.mg-chat__timeline')!
  let at = 0
  Object.defineProperties(box, {
    scrollHeight: { get: () => (screen.queryByText('Could not load messages.') ? 1010 : 900) }, clientHeight: { get: () => 300 },
    scrollTop: { get: () => at, set: (to: number) => { at = Math.min(to, box.scrollHeight - 300) } },
  })
  for (const to of [600, top]) { box.scrollTop = to; fireEvent.scroll(box) }
  await act(async () => told(cutOff()))
  await screen.findByText('Could not load messages.')
  expect(box.scrollTop).toBe(follows ? 710 : 100)
})

// The box is free for the next message at once, whatever became of the last one.
const sentTexts = (slow: ReturnType<typeof slowSend>) => slow.sends().map(send => (send as { text: string }).text)
const writeAndSend = (text: string) => { write(text); tapSend() }

it('takes the next messages while one is on its way, shows them at once, and sends them in the order they were written', async () => {
  const slow = slowSend()
  open(slow.request)
  await screen.findByText('No messages yet.')
  for (const text of ['One', 'Two', 'Three']) writeAndSend(text)
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('')
  expect(bubbles()).toEqual(['One', 'Two', 'Three'])
  expect(screen.getAllByRole('img', { name: 'Sending' })).toHaveLength(3)
  // One at a time: a later one never reaches the channel before an earlier one.
  await act(async () => {})
  expect(sentTexts(slow)).toEqual(['One'])
  slow.has('One')
  await act(async () => slow.ends[0].confirm('m3'))
  expect(sentTexts(slow)).toEqual(['One', 'Two'])
  slow.has('One', 'Two')
  await act(async () => slow.ends[1].confirm('m4'))
  slow.has('One', 'Two', 'Three')
  await act(async () => slow.ends[2].confirm('m5'))
  expect(bubbles()).toEqual(['One', 'Two', 'Three'])
  expect(screen.queryByRole('img', { name: 'Sending' })).toBeNull()
})

it('sends what waits also with no chat open', async () => {
  const slow = slowSend()
  open(slow.request)
  await screen.findByText('No messages yet.')
  writeAndSend('One')
  writeAndSend('Two')
  cleanup()
  await act(async () => slow.ends[0].confirm('m3'))
  expect(sentTexts(slow)).toEqual(['One', 'Two'])
  slow.has('One')
  open(slow.request)
  await screen.findByText('Two', { selector: '.mg-msg__text' })
  slow.has('One', 'Two')
  await act(async () => slow.ends[1].confirm('m4'))
  await waitFor(() => expect(document.querySelector('[data-message-id="m4"]')).toBeTruthy())
  expect(bubbles()).toEqual(['One', 'Two'])
})

it('goes on after one that failed, which stays above what came later, and at the end once tried again', async () => {
  const slow = slowSend()
  open(slow.request)
  await screen.findByText('No messages yet.')
  for (const text of ['One', 'Two', 'Three']) writeAndSend(text)
  await act(async () => slow.ends[0].fail({ code: 'timeout' }))
  expect(sentTexts(slow)).toEqual(['One', 'Two'])
  slow.has('Two')
  await act(async () => slow.ends[1].confirm('m3'))
  slow.has('Two', 'Three')
  await act(async () => slow.ends[2].confirm('m4'))
  expect(bubbles()).toEqual(['One', 'Two', 'Three'])
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  expect(bubbles()).toEqual(['Two', 'Three', 'One'])
  expect(slow.sends()[3]).toEqual(slow.sends()[0])
  slow.has('Two', 'Three', 'One')
  await act(async () => slow.ends[3].confirm('m5'))
  expect(bubbles()).toEqual(['Two', 'Three', 'One'])
  expect(screen.queryByRole('alert')).toBeNull()
})

it('lets go of only the message Remove was pressed on', async () => {
  const slow = slowSend()
  open(slow.request)
  await screen.findByText('No messages yet.')
  for (const text of ['One', 'Two']) writeAndSend(text)
  await act(async () => slow.ends[0].fail({ code: 'timeout' }))
  await act(async () => slow.ends[1].fail({ code: 'timeout' }))
  fireEvent.click(within(screen.getByText('One').closest('li')!).getByRole('button', { name: 'Remove' }))
  expect(bubbles()).toEqual(['Two'])
  expect(screen.getAllByRole('button', { name: 'Retry' })).toHaveLength(1)
})

it('keeps every message that waits when the channel is refused, to copy or remove, and sends none of them', async () => {
  const slow = slowSend()
  open(slow.request)
  await screen.findByText('No messages yet.')
  for (const text of ['One', 'Two', 'Three']) writeAndSend(text)
  await act(async () => slow.ends[0].fail({ code: 'access_denied' }))
  expect(screen.getByRole('textbox', { name: 'What you wrote' })).toHaveValue('One\n\nTwo\n\nThree')
  // Only the first went out at all.
  expect(screen.getByText('This message may not have been sent.')).toBeInTheDocument()
  expect(sentTexts(slow)).toEqual(['One'])
  fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
  expect(screen.queryByRole('textbox', { name: 'What you wrote' })).toBeNull()
})

it('says that a message was not sent where its channel is not open, and only there', async () => {
  resetToasts()
  const slow = slowSend()
  open(slow.request)
  render(<ToastHost />)
  await screen.findByText('No messages yet.')
  writeAndSend('One')
  await act(async () => slow.ends[0].fail({ code: 'timeout' }))
  expect(screen.queryByText(/^A Group message/)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  cleanup()
  render(<ToastHost />)
  await act(async () => slow.ends[1].fail({ code: 'timeout' }))
  expect(await screen.findByText('A Group message may not have been sent')).toBeInTheDocument()
  resetToasts()
})

it('says a message is too long also while another is on its way', async () => {
  const slow = slowSend(), long = 'x'.repeat(20_000)
  await reopened(slow)
  writeAndSend(long)
  expect(await screen.findByText('Shorten your message to send it.')).toBeInTheDocument()
  slow.has('Hello')
  await act(async () => slow.ends[0].confirm())
  expect(screen.getByText('Shorten your message to send it.')).toBeInTheDocument()
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue(long)
})

describe('past the old caps, where the Group takes more', () => {
  /** A Group with 40 bots in #Design, and whether it takes messages over 16 KiB as each send asks. */
  function many(long: { now: boolean }, unbounded?: { now: boolean }) {
    const group = atlas()
    const ids = Array.from({ length: 40 }, (_, n) => `b${n + 1}`)
    group.bots.push(...ids.map(botId => ({ botId, name: `Bot${botId.slice(1)}`, ownerMemberId: 'mina', online: true })))
    const request = vi.fn().mockResolvedValueOnce(page([])).mockImplementation(async (method: string, input: { clientMessageId: string }) =>
      method === 'groups.send' ? receipt('m3', '3')(method, input) : page([]))
    render(<ChannelChat group={group} channel={{ ...design(group), botIds: ids }} request={request as unknown as Request} writable longBody={() => long.now}
      {...(unbounded ? { unbounded: () => unbounded.now } : {})} />)
    return request
  }
  async function pick(count: number) {
    const box = await screen.findByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement
    for (let n = 1; n <= count; n++) {
      const value = `${box.value}@Bot${n}`
      fireEvent.change(box, { target: { value, selectionStart: value.length } })
      fireEvent.click(within(await screen.findByRole('listbox', { name: 'Suggestions' })).getByRole('option', { name: new RegExp(`^Tag Bot${n},`) }))
    }
  }

  it('sends a message of any length where the Group takes long ones, and says to shorten one where it does not', async () => {
    const long = { now: true }
    const request = many(long)
    const box = await screen.findByRole('textbox', { name: 'Message' })
    const text = 'x'.repeat(64 * 1024)
    fireEvent.change(box, { target: { value: text } })
    expect(screen.queryByText('Shorten your message to send it.')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(sends(request).map(sent => sent.text.length)).toEqual([text.length]))

    // The server went back to an older one before the next: nothing goes, nothing is cut, and it says so.
    long.now = false
    fireEvent.change(box, { target: { value: `${text}y` } })
    expect(await screen.findByText('Shorten your message to send it.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(sends(request)).toHaveLength(1)
    await waitFor(() => expect((screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement).value).toHaveLength(text.length + 1))
  })

  it('keeps a long message refused after a downgrade, and sends it once when the Group takes long ones again', async () => {
    const long = { now: false }
    const request = many(long)
    const box = await screen.findByRole('textbox', { name: 'Message' })
    const text = 'y'.repeat(20 * 1024)
    fireEvent.change(box, { target: { value: text } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(await screen.findByText('Shorten your message to send it.')).toBeInTheDocument()
    expect(sends(request)).toEqual([])
    expect((screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement).value).toHaveLength(text.length)
    // The watch says so again: one tap sends it once, and the box empties.
    long.now = true
    fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: `${text} ` } })
    expect(screen.queryByText('Shorten your message to send it.')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(sends(request)).toHaveLength(1))
    expect(sends(request)[0].text.trim()).toHaveLength(text.length)
    await waitFor(() => expect((screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement).value).toBe(''))
    expect(sends(request)).toHaveLength(1)
  })

  it('mentions up to 32 bots where the Group takes long messages but not more mentions', async () => {
    const request = many({ now: true }, { now: false })
    await pick(33)
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(await screen.findByText('Mention up to 32 bots.')).toBeInTheDocument()
    expect(sends(request)).toEqual([])
    expect((screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement).value).toMatch(/@Bot33/)
  })

  it('mentions up to 32 bots without the word', async () => {
    const request = many({ now: true })
    await pick(33)
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(await screen.findByText('Mention up to 32 bots.')).toBeInTheDocument()
    expect(sends(request)).toEqual([])
  })

  it('sends 40 mentions once where the Group takes more', async () => {
    const request = many({ now: false }, { now: true })
    await pick(40)
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(sends(request)).toHaveLength(1))
    expect(sends(request)[0].mentions).toEqual(Array.from({ length: 40 }, (_, n) => `b${n + 1}`))
    expect(screen.queryByText('Mention up to 32 bots.')).toBeNull()
    await waitFor(() => expect((screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement).value).toBe(''))
    expect(sends(request)).toHaveLength(1)
  })

  it('keeps 40 mentions refused when the watch takes more back, and sends them once when it gives it again', async () => {
    const unbounded = { now: true }
    const request = many({ now: false }, unbounded)
    await pick(40)
    // The watch ended just before Send: nothing goes, and what was written and picked stays.
    unbounded.now = false
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(await screen.findByText('Mention up to 32 bots.')).toBeInTheDocument()
    expect(sends(request)).toEqual([])
    expect((screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement).value).toMatch(/@Bot40/)
    // It is up again: one tap sends all 40 once, and the box empties.
    unbounded.now = true
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(sends(request)).toHaveLength(1))
    expect(sends(request)[0].mentions).toHaveLength(40)
    await waitFor(() => expect((screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement).value).toBe(''))
    expect(sends(request)).toHaveLength(1)
  })

  it('keeps the old caps without the word', async () => {
    const group = atlas()
    const request = vi.fn().mockResolvedValue(page([]))
    render(<ChannelChat group={group} channel={design(group)} request={request as unknown as Request} writable />)
    fireEvent.change(await screen.findByRole('textbox', { name: 'Message' }), { target: { value: 'x'.repeat(16 * 1024 + 1) } })
    expect(await screen.findByText('Shorten your message to send it.')).toBeInTheDocument()
  })
})
