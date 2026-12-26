import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { GroupMessages, isTransferControl } from '../../src/ui/groups/GroupMessages'
import type { GroupInfo, Message } from '../../src/ui/groups/contract'
import { atlas } from './atlas'

afterEach(cleanup)

const people = (): GroupInfo => {
  const group = atlas()
  return { ...group, bots: group.bots.map(bot => bot.botId === 'build' ? { ...bot, look: 'v1|teal|none|mouse|pill|auto' } : bot) }
}
const message = (n: number, memberId: string, text: string, extra: Partial<Message> = {}): Message =>
  ({ messageId: 'm' + n, sequence: String(n), memberId, text, ...extra })
const rows = () => within(screen.getByRole('list', { name: 'Messages' })).getAllByRole('listitem')

it('puts one\'s own messages on the right and names everyone else once per run, at its top', () => {
  render(<GroupMessages people={people()} messages={[
    message(1, 'jo', 'One'), message(2, 'jo', 'Two'), message(3, 'mina', 'Mine'), message(4, 'jo', 'Three'),
  ]} />)
  const [one, two, mine, three] = rows()
  expect(one).toHaveClass('is-group-start')
  expect(within(one!).getByText('Jo')).toHaveClass('mg-msg__name')
  // The second of a run carries no visible name (a screen reader still hears who), and no avatar: the run's foot has it.
  expect(two).not.toHaveClass('is-group-start')
  expect(within(two!).queryByText('Jo')).toBeNull()
  expect(two!.querySelector('.mg-avatar')).not.toBeNull()
  expect(one!.querySelector('.mg-avatar')).toBeNull()
  expect(mine).toHaveClass('is-own')
  expect(within(mine!).queryByText('Mina')).toBeNull()
  expect(mine).toHaveTextContent(/^You: Mine$/)
  expect(three).toHaveClass('is-group-start')
})

it('shows a bot\'s message with its name and colour, apart from its owner\'s, and the bots a message names', () => {
  render(<GroupMessages people={people()} messages={[
    message(1, 'jo', 'Hi @Build', { mentions: ['build'] }),
    message(2, 'jo', 'Built.', { botId: 'build' }),
  ]} />)
  const [asked, reply] = rows()
  expect(within(asked!).getByText('Jo')).toBeInTheDocument()
  expect(asked!.querySelector('.mg-mentions')).toHaveTextContent('Build')
  // Select text starts in the words, not the sender's name, a screen reader's prefix or a chip (preselect.ts).
  expect(within(asked!).getByText('Jo')).toHaveAttribute('data-not-words')
  expect(asked!.querySelector('.mg-mentions')).toHaveAttribute('data-not-words')
  expect(within(reply!).getByText('Build', { selector: '.mg-msg__name' })).toHaveAttribute('data-not-words')
  expect(reply).toHaveClass('is-from-bot', 'is-group-start')
  expect(within(reply!).getByText('Build')).toHaveClass('mg-msg__name')
  expect(reply!.style.getPropertyValue('--from-colour')).not.toBe('')
})

it('reads a removed bot or member, and a saved message from before metadata, without failing', () => {
  render(<GroupMessages people={people()} messages={[
    message(1, 'gone', 'Bye'),
    message(2, 'jo', 'Old run', { botId: 'removed', mentions: ['removed', 7 as unknown as string] }),
    message(3, 'jo', 'Saved earlier'),
  ]} />)
  const [bye, old, saved] = rows()
  expect(within(bye!).getByText('Former member')).toBeInTheDocument()
  expect(within(old!).getByText('Former bot')).toBeInTheDocument()
  expect(old!.querySelector('.mg-mentions')).toHaveTextContent('@Someone')
  expect(within(saved!).getByText('Jo')).toBeInTheDocument()
})

it('hides only the exact ownership handover envelopes', () => {
  const offer = '[mousse:transfer:offer:v1] ' + JSON.stringify({ transferId: 'a'.repeat(32), successorId: 'b'.repeat(32), revision: '4', expires: 9 })
  expect(isTransferControl(offer)).toBe(true)
  expect(isTransferControl('[mousse:transfer:offer:v1] {"transferId":"x"}')).toBe(false)
  render(<GroupMessages people={people()} messages={[message(1, 'jo', offer), message(2, 'jo', 'Visible')]} />)
  expect(rows()).toHaveLength(1)
  expect(screen.getByText('Visible')).toBeInTheDocument()
})

it('says when there are no messages yet', () => {
  render(<GroupMessages people={people()} messages={[]} />)
  expect(screen.getByText('No messages yet.')).toBeInTheDocument()
})
