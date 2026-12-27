import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { forgetUnconfirmedSends } from '../../src/ui/groups/ChannelChat'
import { GroupMessages, isTransferControl, type Outgoing } from '../../src/ui/groups/GroupMessages'
import { GroupsTree } from '../../src/ui/groups/GroupsTree'
import { useGroups } from '../../src/ui/groups/useGroups'
import { botGroupTime } from '../../src/ui/bots/messageGroups'
import type { GroupInfo, Message } from '../../src/ui/groups/contract'
import { atlas } from './atlas'
import { atlasChat, type SampleMessage, type SampleSend } from './atlasChat'

afterEach(() => { cleanup(); localStorage.clear(); forgetUnconfirmedSends(); vi.useRealTimers() })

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

// Times. A message on the wire has none; those here are samples, in the time zone of the machine.
const clock = (day: number, time: string) => {
  const [hours, minutes, seconds = 0] = time.split(':').map(Number)
  return new Date(2026, 10, day, hours, minutes, seconds).toISOString()
}
const sample = (n: number, memberId: string, text: string, at?: string, extra: Partial<SampleMessage> = {}): SampleMessage =>
  ({ ...message(n, memberId, text), ...(at === undefined ? {} : { at }), ...extra })
/** What the chat shows, line by line: `-- day`, or `> ` where a group starts, the words and the time under them. */
const lines = () => rows().map(row => {
  const day = row.querySelector('[role="separator"]')
  if (day) return '-- ' + day.textContent
  const time = row.querySelector('time')
  return (row.classList.contains('is-group-start') ? '> ' : '  ') + row.querySelector('.mg-msg__text')!.textContent + (time ? ' | ' + time.dateTime : '')
})
function show(messages: SampleMessage[], outgoing: Outgoing[] = []) {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 10, 12, 12) })
  const view = (messages: SampleMessage[], outgoing: Outgoing[]) => <GroupMessages people={people()} messages={messages} outgoing={outgoing} />
  const { rerender } = render(view(messages, outgoing))
  return (messages: SampleMessage[], outgoing: Outgoing[] = []) => rerender(view(messages, outgoing))
}

it('groups messages that have a time as a bot\'s chat does: by ten minutes and by day, with one time under each group', () => {
  show([
    sample(1, 'jo', 'Late', clock(11, '23:58')), sample(2, 'jo', 'After midnight', clock(12, '0:01')),
    sample(3, 'jo', 'Ten minutes on', clock(12, '0:11')), sample(4, 'jo', 'Over ten', clock(12, '0:21:01')),
    sample(5, 'mina', 'Mine', clock(12, '0:22')),
  ])
  expect(lines()).toEqual([
    '-- Yesterday', '> Late | ' + clock(11, '23:58'),
    '-- Today', '> After midnight', '  Ten minutes on | ' + clock(12, '0:11'),
    '> Over ten | ' + clock(12, '0:21:01'),
    '> Mine | ' + clock(12, '0:22'),
  ])
  // Written as a bot's chat writes it.
  expect(rows()[1]!.querySelector('time')).toHaveTextContent(botGroupTime(clock(11, '23:58')))
  // Each group has its sender's name at its top and their initial at its foot; the list holds only list items.
  const foot = rows()[4]!
  expect(foot.querySelector('.mg-avatar')).not.toBeNull()
  expect(within(rows()[3]!).getByText('Jo')).toHaveClass('mg-msg__name')
  expect([...screen.getByRole('list', { name: 'Messages' }).children].every(child => child.tagName === 'LI')).toBe(true)
})

it('keeps one sender\'s messages together when they have no time, or none that can be read, and says none', () => {
  show([
    sample(1, 'jo', 'One'), sample(2, 'jo', 'Two', ''), sample(3, 'jo', 'Three', 'soon'),
    sample(4, 'jo', 'Four', 7 as unknown as string), sample(5, 'mina', 'Mine'), sample(6, 'mina', 'Mine too'),
  ])
  expect(lines()).toEqual(['> One', '  Two', '  Three', '  Four', '> Mine', '  Mine too'])
})

it('lets a message without a time open neither a gap nor a day among ones that have it', () => {
  show([
    sample(1, 'jo', 'Dated', clock(12, '9:00')), sample(2, 'jo', 'Undated'), sample(3, 'jo', 'Soon after', clock(12, '9:08')),
    sample(4, 'jo', 'Undated again'), sample(5, 'jo', 'Much later', clock(12, '9:30')),
  ])
  expect(lines()).toEqual([
    '-- Today', '> Dated | ' + clock(12, '9:00'), '  Undated', '  Soon after | ' + clock(12, '9:08'), '  Undated again',
    '> Much later | ' + clock(12, '9:30'),
  ])
})

it('never groups a person with a bot of the same ID', () => {
  show([sample(1, 'jo', 'Me', clock(12, '9:00')), sample(2, 'jo', 'Bot', clock(12, '9:00'), { botId: 'jo' }), sample(3, 'jo', 'Me again', clock(12, '9:00'))])
  expect(lines().filter(line => line.startsWith('> '))).toHaveLength(3)
})

it('places only what shows: a hidden message opens no day and splits no group', () => {
  const offer = '[mousse:transfer:offer:v1] ' + JSON.stringify({ transferId: 'a'.repeat(32), successorId: 'b'.repeat(32), revision: '4', expires: 9 })
  show([sample(1, 'mina', offer, clock(10, '9:00')), sample(2, 'jo', 'One', clock(12, '9:00')), sample(3, 'mina', offer, clock(12, '9:01')), sample(4, 'jo', 'Two', clock(12, '9:02'))])
  expect(lines()).toEqual(['-- Today', '> One', '  Two | ' + clock(12, '9:02')])
})

it('keeps a message on its way in its group, without a time of its own, until the channel has it', () => {
  const before = sample(1, 'mina', 'First', clock(12, '9:00'))
  const again = show([before], [{ id: 'c1', text: 'Second', state: 'sending' }])
  expect(lines()).toEqual(['-- Today', '> First | ' + clock(12, '9:00'), '  Second'])
  expect(within(rows()[2]!).getByRole('img', { name: 'Sending' })).toBeInTheDocument()
  again([before], [{ id: 'c1', text: 'Second', state: 'failed' }])
  expect(lines()).toEqual(['-- Today', '> First | ' + clock(12, '9:00'), '  Second'])
  // On the page now: it shows once, and its time is the group's.
  again([before, sample(2, 'mina', 'Second', clock(12, '9:01'))], [{ id: 'c1', messageId: 'm2', text: 'Second', state: 'sent' }])
  expect(lines()).toEqual(['-- Today', '> First', '  Second | ' + clock(12, '9:01')])
})

it.each([[true, 'now'], [false, 'now'], [false, 'fail']] as [boolean, SampleSend][])('opens the sample conversation and takes a message (dated: %s, send: %s)', async (dated, send) => {
  const { session } = atlasChat({ dated, send })
  const source = { session: async () => session, listen: async () => () => {} }
  function Chats() {
    const directory = useGroups(true, source)
    return directory ? <GroupsTree directory={directory} /> : null
  }
  render(<Chats />)
  fireEvent.click(await screen.findByLabelText('Open #design', {}, { timeout: 4000 }))
  await screen.findByText('Which poster should we use for Saturday?', {}, { timeout: 4000 })
  expect(screen.queryAllByRole('separator').map(line => line.textContent)).toEqual(dated ? ['Yesterday', 'Today'] : [])
  const messages = () => document.querySelectorAll('[data-message-id]')
  const times = document.querySelectorAll('.mg-messages time').length
  expect(times > 0).toBe(dated)
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'The paper boats it is.' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  if (send === 'fail') return void await screen.findByText(/May not have been sent/)
  await waitFor(() => expect(document.querySelector('[data-message-id="d-10"]')).toHaveTextContent('The paper boats it is.'))
  expect(messages()).toHaveLength(10)
  expect(document.querySelectorAll('.mg-messages time')).toHaveLength(dated ? times + 1 : 0)
})

it('keeps a message of the sample in the channel it was written in', async () => {
  const { session } = atlasChat()
  const source = { session: async () => session, listen: async () => () => {} }
  function Chats() {
    const directory = useGroups(true, source)
    return directory ? <GroupsTree directory={directory} /> : null
  }
  render(<Chats />)
  const texts = () => [...document.querySelectorAll('.mg-msg__text')].map(text => text.textContent)
  const open = async (channel: string) => fireEvent.click(await screen.findByLabelText('Open #' + channel, {}, { timeout: 4000 }))
  const back = () => fireEvent.click(screen.getByRole('button', { name: 'Back' }))
  await open('general')
  await screen.findByText('No messages yet.', {}, { timeout: 4000 })
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Checking general only' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await screen.findByText('Checking general only', { selector: '.mg-msg__text' })
  back()
  await open('design')
  await screen.findByText('Which poster should we use for Saturday?')
  expect(texts()).toHaveLength(9)
  expect(texts()).not.toContain('Checking general only')
  back()
  await open('general')
  await screen.findByText('Checking general only')
  expect(texts()).toEqual(['Checking general only'])
})
