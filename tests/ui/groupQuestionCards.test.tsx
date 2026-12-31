import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ChannelChat, forgetUnconfirmedSends } from '../../src/ui/groups/ChannelChat'
import { groupQuestionsOf } from '../../src/ui/groups/GroupQuestionCard'
import type { Message, Request } from '../../src/ui/groups/contract'
import { atlas, design } from './atlas'
import { wholePage } from './whole'

afterEach(() => { cleanup(); forgetUnconfirmedSends() })

// Notes is a bot of this channel (atlas.ts); its question, as the desktop wrote it.
const ask: Message = { messageId: 'q1', sequence: '1', memberId: 'mina', botId: 'notes', text: 'Sure.\n\nWhich colour?\n1. Blue\n2. Red\n   As last year\nTo answer, mention me with one of these or your own words.' }
const answer: Message = { messageId: 'a1', sequence: '2', memberId: 'jo', mentions: ['notes'], text: '> Which colour?\n\nRed' }
const settled: Message = { messageId: 's1', sequence: '3', memberId: 'mina', botId: 'notes', text: '> Which colour?\n\nAnswered by Jo: Red' }
const page = (messages: Message[]) => wholePage({ groupId: 'atlas', channelId: 'd', head: String(messages.length), messages })
const row = (id: string) => document.querySelector<HTMLElement>(`[data-message-id="${id}"]`)

function open(messages: Message[], change: (group: ReturnType<typeof atlas>) => { botIds?: string[]; adminsOnly?: boolean } = () => ({}), writable = true) {
  const group = atlas()
  const request = vi.fn().mockResolvedValue(page(messages))
  const channel = { ...design(group), ...change(group) }
  render(<ChannelChat group={group} channel={channel} request={request as unknown as Request} writable={writable} />)
  return request
}

/** Everything the question said, and nothing in it to tap or type into. */
async function readable(name = 'Notes') {
  const card = await screen.findByRole('region', { name: `Question from ${name}` })
  expect(within(card).getByText('Which colour?')).toBeInTheDocument()
  expect(within(card).getAllByRole('listitem').map(item => item.textContent)).toEqual(['Blue', 'RedAs last year'])
  for (const role of ['button', 'textbox', 'link', 'radio', 'checkbox'] as const) expect(within(card).queryByRole(role)).toBeNull()
  return card
}

it.each([
  ['a bot still in the channel', () => ({}), true, 'Notes'],
  ['a bot no longer in the channel', () => ({ botIds: [] }), true, 'Notes'],
  ['a bot that left the Group', (group: ReturnType<typeof atlas>) => { group.bots = []; return { botIds: [] } }, true, 'Former bot'],
  ['a channel where only admins post', (group: ReturnType<typeof atlas>) => { group.role = 'member'; return { adminsOnly: true } }, true, 'Notes'],
  ['a chat that is read-only for now', () => ({}), false, 'Notes'],
])('shows the question and choices of %s only to read', async (_name, change, writable, name) => {
  const request = open([ask], change, writable)
  const card = await readable(name)
  expect(screen.getByText('Sure.')).toBeInTheDocument()
  fireEvent.click(within(card).getByText('Blue'))
  expect(request.mock.calls.every(([method]) => method === 'groups.open')).toBe(true)
})

it('keeps the choices, the answer and what the bot said became of it', async () => {
  open([ask, answer, settled])
  expect(within(await readable()).getByText('Answered by Jo: Red')).toBeInTheDocument()
  // Its question shows the bot's word; the person's answer stays a message of its own, with who wrote it and the bot it names.
  expect(row('s1')).toBeNull()
  expect(within(row('a1')!).getByText('Jo')).toBeInTheDocument()
  expect(within(row('a1')!).getByRole('button', { name: 'Replying to: Which colour? Show the quoted message' })).toBeInTheDocument()
  expect(row('a1')!.querySelector('.mg-msg__text')).toHaveTextContent('Red')
  expect(within(row('a1')!).getByText('Notes')).toHaveClass('mg-tag__name')
})

it('replies to a question as words that name no bot', async () => {
  const request = open([ask])
  await readable()
  fireEvent.click(within(row('q1')!).getByRole('button', { name: /select/i }))
  fireEvent.click(await screen.findByRole('button', { name: 'Reply' }))
  const box = await screen.findByRole('textbox', { name: 'Message' })
  // With the question and its choices, so the bot knows what is answered.
  await waitFor(() => expect(screen.getByRole('list', { name: 'Replying to' })).toHaveTextContent('Which colour? 1. Blue 2. Red'))
  fireEvent.change(box, { target: { value: 'Blue' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await waitFor(() => expect(request).toHaveBeenCalledWith('groups.send', expect.objectContaining({ text: expect.stringMatching(/^> Notes: Sure\.[^]*Blue$/), mentions: [] })))
})

it('says which question was asked again, and settles only the bot\'s own', () => {
  const again = groupQuestionsOf([ask, { ...ask, messageId: 'q3', sequence: '3' }, { ...settled, sequence: '4' }])
  expect([...again.settled]).toEqual([['q1', 'Asked again below.'], ['q3', 'Answered by Jo: Red']])
  // Another bot that asked the same words, and a person who writes what a bot would, settle nothing of this one.
  const { botId: _, ...person } = settled
  const other = groupQuestionsOf([ask, { ...settled, botId: 'build' }, person])
  expect(other.settled.size + other.told.size).toBe(0)
})
