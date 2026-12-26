import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ChannelChat, forgetUnconfirmedSends } from '../../src/ui/groups/ChannelChat'
import { groupQuestionsOf, answerKey } from '../../src/ui/groups/GroupQuestionCard'
import { groupAnswerText, groupQuestionText, groupSettlementText } from '../../src/ui/groups/groupQuestions'
import type { Message, Request } from '../../src/ui/groups/contract'
import { atlas, design } from './atlas'

afterEach(() => { cleanup(); forgetUnconfirmedSends() })

// Notes is a bot of this channel (atlas.ts); its question, as the desktop writes it.
const asked = groupQuestionText({ question: 'Which colour?', choices: [{ label: 'Blue' }, { label: 'Red', detail: 'As last year' }], other: true }, 'Sure.')
const ask: Message = { messageId: 'q1', sequence: '1', memberId: 'mina', botId: 'notes', text: asked }
const page = (messages: Message[], head = String(messages.length)) => ({ groupId: 'atlas', channelId: 'd', head, messages })
const receipt = (messageId: string) => async (_: string, input: { clientMessageId: string }) => ({ groupId: 'atlas', channelId: 'd', clientMessageId: input.clientMessageId, messageId, sequence: '9' })
const card = () => screen.getByRole('region', { name: 'Question from Notes' })

function open(request: ReturnType<typeof vi.fn>, { role = 'owner', adminsOnly = false, writable = true, botIds = ['notes'] }: { role?: 'owner' | 'member'; adminsOnly?: boolean; writable?: boolean; botIds?: string[] } = {}) {
  const group = { ...atlas(), role }
  render(<ChannelChat group={group} channel={{ ...design(group), adminsOnly, botIds }} request={request as unknown as Request} writable={writable} />)
}

it('shows a bot\'s question in its message, with what it said first and the answers to tap', async () => {
  open(vi.fn().mockResolvedValue(page([ask])))
  expect(await screen.findByText('Sure.')).toBeInTheDocument()
  expect(within(card()).getByText('Which colour?')).toBeInTheDocument()
  expect(within(card()).getByRole('button', { name: /Blue/ })).toBeInTheDocument()
  expect(within(card()).getByRole('button', { name: /Red/ })).toBeInTheDocument()
})

it('answers as the desktop does: the question quoted, then the choice, mentioning the bot that asked', async () => {
  const request = vi.fn().mockResolvedValueOnce(page([ask])).mockImplementationOnce(receipt('a1')).mockResolvedValue(page([ask]))
  open(request)
  fireEvent.click(await within(await screen.findByRole('region', { name: 'Question from Notes' })).findByRole('button', { name: /Blue/ }))
  await waitFor(() => expect(request.mock.calls[1]).toEqual(['groups.send', expect.objectContaining({ text: '> Which colour?\n\nBlue', mentions: ['notes'] })]))
  expect(await within(card()).findByText('Answer sent. Waiting for Notes…')).toBeInTheDocument()
})

it('shows what the bot said became of its question there, and not as a message of its own', async () => {
  const settled: Message = { messageId: 's1', sequence: '3', memberId: 'mina', botId: 'notes', text: groupSettlementText({ question: 'Which colour?', by: { name: 'Jo', answer: 'Red' } }) }
  const answer: Message = { messageId: 'a1', sequence: '2', memberId: 'jo', mentions: ['notes'], text: groupAnswerText({ question: 'Which colour?', answer: 'Red' }) }
  open(vi.fn().mockResolvedValue(page([ask, answer, settled])))
  expect(await within(await screen.findByRole('region', { name: 'Question from Notes' })).findByText('Answered by Jo: Red')).toBeInTheDocument()
  expect(within(card()).queryByRole('button', { name: /Blue/ })).toBeNull()
  expect(document.querySelector('[data-message-id="s1"]')).toBeNull()
  // Jo's answer stays an ordinary message.
  expect(document.querySelector('[data-message-id="a1"]')).not.toBeNull()
})

it.each([
  ['the bot is no longer in the channel', { botIds: [] }, 'This bot is no longer here.'],
  ['only admins may post', { role: 'member' as const, adminsOnly: true }, 'Only admins can answer in this channel.'],
  ['the chat is read-only for now', { writable: false }, 'Answers can’t be sent right now.'],
])('says why it can\'t be answered when %s', async (_name, options, why) => {
  open(vi.fn().mockResolvedValue(page([ask])), options)
  expect(await within(await screen.findByRole('region', { name: 'Question from Notes' })).findByText(why)).toBeInTheDocument()
  expect(within(card()).queryByRole('button', { name: /Blue/ })).toBeNull()
})

it('answers again under the same ID after no word came back, so it never posts twice', async () => {
  const request = vi.fn().mockResolvedValueOnce(page([ask])).mockRejectedValueOnce({ code: 'timeout' }).mockResolvedValueOnce(page([ask]))
    .mockImplementationOnce(receipt('a1')).mockResolvedValue(page([ask]))
  open(request)
  fireEvent.click(await within(await screen.findByRole('region', { name: 'Question from Notes' })).findByRole('button', { name: /Blue/ }))
  expect(await within(card()).findByText('Your answer may not have been sent. Try again.')).toBeInTheDocument()
  fireEvent.click(within(card()).getByRole('button', { name: /Blue/ }))
  await waitFor(() => expect(request.mock.calls.filter(([m]) => m === 'groups.send')).toHaveLength(2))
  const [first, second] = request.mock.calls.filter(([m]) => m === 'groups.send').map(([, input]) => input.clientMessageId)
  expect(second).toBe(first)
})

it('takes the history away when an answer is refused, as a refused send does', async () => {
  const request = vi.fn().mockResolvedValueOnce(page([ask])).mockRejectedValueOnce({ code: 'access_denied' }).mockRejectedValue({ code: 'access_denied' })
  open(request)
  fireEvent.click(await within(await screen.findByRole('region', { name: 'Question from Notes' })).findByRole('button', { name: /Blue/ }))
  expect(await screen.findByText(/You can’t post here any more/)).toBeInTheDocument()
  expect(screen.queryByRole('region', { name: 'Question from Notes' })).toBeNull()
})

it('counts an answer from before details were kept only when one bot asked it', () => {
  const answer: Message = { messageId: 'a1', sequence: '2', memberId: 'jo', text: groupAnswerText({ question: 'Which colour?', answer: 'Blue' }) }
  expect(groupQuestionsOf([ask, answer]).answers.get(answerKey('jo', 'q1'))).toBe('a1')
  const other: Message = { ...ask, messageId: 'q2', botId: 'build' }
  expect(groupQuestionsOf([ask, other, answer]).answers.size).toBe(0)
  // Asked again by the same bot: the earlier one says so, and answers go to the later one.
  const again = groupQuestionsOf([ask, { ...ask, messageId: 'q3', sequence: '3' }])
  expect(again.settled.get('q1')).toBe('Asked again below.')
})

it('gives the same question asked again its own answer, never the earlier one\'s ID', async () => {
  const again: Message = { ...ask, messageId: 'q2', sequence: '2' }
  const request = vi.fn().mockResolvedValueOnce(page([ask])).mockRejectedValueOnce({ code: 'timeout' }).mockResolvedValueOnce(page([ask, again]))
    .mockImplementationOnce(receipt('a2')).mockResolvedValue(page([ask, again]))
  open(request)
  fireEvent.click(await within(await screen.findByRole('region', { name: 'Question from Notes' })).findByRole('button', { name: /Blue/ }))
  await waitFor(() => expect(screen.getAllByRole('region', { name: 'Question from Notes' })).toHaveLength(2))
  const [earlier, later] = screen.getAllByRole('region', { name: 'Question from Notes' })
  expect(within(earlier!).getByText('Asked again below.')).toBeInTheDocument()
  fireEvent.click(within(later!).getByRole('button', { name: /Blue/ }))
  await waitFor(() => expect(request.mock.calls.filter(([m]) => m === 'groups.send')).toHaveLength(2))
  const [first, second] = request.mock.calls.filter(([m]) => m === 'groups.send').map(([, input]) => input.clientMessageId)
  expect(second).not.toBe(first)
})

it('keeps every unconfirmed answer\'s ID, however many, so none can post twice', async () => {
  const questions: Message[] = Array.from({ length: 18 }, (_, i) => ({ ...ask, messageId: `q${i}`, sequence: String(i + 1), text: groupQuestionText({ question: `Pick ${i}?`, choices: [{ label: 'Blue' }], other: false }) }))
  const request = vi.fn((method: string, _input?: unknown) => method === 'groups.send' ? Promise.reject({ code: 'timeout' }) : Promise.resolve(page(questions)))
  open(request)
  await waitFor(() => expect(screen.getAllByRole('region', { name: 'Question from Notes' })).toHaveLength(18))
  const cards = () => screen.getAllByRole('region', { name: 'Question from Notes' })
  for (let i = 0; i < 18; i++) {
    fireEvent.click(within(cards()[i]!).getByRole('button', { name: /Blue/ }))
    await waitFor(() => expect(within(cards()[i]!).getByText('Your answer may not have been sent. Try again.')).toBeInTheDocument())
  }
  fireEvent.click(within(cards()[0]!).getByRole('button', { name: /Blue/ }))
  await waitFor(() => expect(request.mock.calls.filter(([m]) => m === 'groups.send')).toHaveLength(19))
  const sends = request.mock.calls.filter(([m]) => m === 'groups.send').map(([, input]) => (input as { clientMessageId: string }).clientMessageId)
  expect(sends[18]).toBe(sends[0])
})

it('lets an answer that ends after a sign-out change nothing for the next person', async () => {
  let refuse!: () => void
  const request = vi.fn((method: string) => method === 'groups.send' ? new Promise((_, reject) => { refuse = () => reject({ code: 'access_denied' }) }) : Promise.resolve(page([ask])))
  open(request)
  fireEvent.click(await within(await screen.findByRole('region', { name: 'Question from Notes' })).findByRole('button', { name: /Blue/ }))
  await waitFor(() => expect(refuse).toBeDefined())
  cleanup()
  forgetUnconfirmedSends()
  await act(async () => refuse())
  // The next person's read of the channel has not answered yet: only the old answer could say it is refused.
  open(vi.fn(() => new Promise(() => {})))
  expect(await screen.findByRole('textbox', { name: 'Message' })).toBeInTheDocument()
  expect(screen.queryByText(/You can’t post here any more/)).toBeNull()
})

it('treats a receipt with no sequence as not confirmed', async () => {
  const request = vi.fn().mockResolvedValueOnce(page([ask]))
    .mockImplementationOnce(async (_: string, input: { clientMessageId: string }) => ({ groupId: 'atlas', channelId: 'd', clientMessageId: input.clientMessageId, messageId: 'a1' }))
    .mockResolvedValue(page([ask]))
  open(request)
  fireEvent.click(await within(await screen.findByRole('region', { name: 'Question from Notes' })).findByRole('button', { name: /Blue/ }))
  expect(await within(card()).findByText('Your answer may not have been sent. Try again.')).toBeInTheDocument()
})


it('lets the same answer given again while the first is on its way (the chat opened again) wait for it, never a second request', async () => {
  let refuse!: () => void
  let refusedNow = false
  // Once the channel refused the answer, it refuses reads too, as a server does.
  const request = vi.fn((method: string, _input?: unknown) => method === 'groups.send'
    ? new Promise((_, reject) => { refuse = () => { refusedNow = true; reject({ code: 'access_denied' }) } })
    : refusedNow ? Promise.reject({ code: 'access_denied' }) : Promise.resolve(page([ask])))
  open(request)
  fireEvent.click(await within(await screen.findByRole('region', { name: 'Question from Notes' })).findByRole('button', { name: /Blue/ }))
  await waitFor(() => expect(refuse).toBeDefined())
  cleanup()
  open(request)
  fireEvent.click(await within(await screen.findByRole('region', { name: 'Question from Notes' })).findByRole('button', { name: /Blue/ }))
  await act(async () => refuse())
  expect(request.mock.calls.filter(([m]) => m === 'groups.send')).toHaveLength(1)
  // The one outcome is the reopened chat's too: the channel refused it.
  expect(await screen.findByText(/You can’t post here any more/)).toBeInTheDocument()
})

it('reads the channel again in the chat opened meanwhile once the answer it waited for is sent', async () => {
  let confirm!: () => void
  const request = vi.fn((method: string, input?: unknown) => method === 'groups.send'
    ? new Promise(resolve => { confirm = () => resolve(receipt('a1')(method, input as { clientMessageId: string })) }) : Promise.resolve(page([ask])))
  open(request)
  fireEvent.click(await within(await screen.findByRole('region', { name: 'Question from Notes' })).findByRole('button', { name: /Blue/ }))
  await waitFor(() => expect(confirm).toBeDefined())
  cleanup()
  open(request)
  fireEvent.click(await within(await screen.findByRole('region', { name: 'Question from Notes' })).findByRole('button', { name: /Blue/ }))
  const reads = () => request.mock.calls.filter(([m]) => m === 'groups.open').length
  const before = reads()
  await act(async () => confirm())
  await waitFor(() => expect(reads()).toBe(before + 1))
  expect(await within(card()).findByText('Answer sent. Waiting for Notes…')).toBeInTheDocument()
})
