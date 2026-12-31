import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { forgetUnconfirmedSends } from '../../src/ui/groups/ChannelChat'
import { GroupMessages, isTransferControl, type Outgoing } from '../../src/ui/groups/GroupMessages'
import { GroupsTree } from '../../src/ui/groups/GroupsTree'
import { useGroups } from '../../src/ui/groups/useGroups'
import { botGroupTime } from '../../src/ui/bots/messageGroups'
import type { GroupInfo, Message } from '../../src/ui/groups/contract'
import { currentToasts, resetToasts } from '../../src/ui/toast/toastStore'
import { atlas } from './atlas'
import { atlasChat, type SampleSend } from './atlasChat'

afterEach(() => { cleanup(); localStorage.clear(); forgetUnconfirmedSends(); vi.useRealTimers(); vi.restoreAllMocks() })

const people = (): GroupInfo => {
  const group = atlas()
  return { ...group, bots: group.bots.map(bot => bot.botId === 'build' ? { ...bot, look: 'v1|teal|none|mouse|pill|auto' } : bot) }
}
const message = (n: number, memberId: string, text: string, extra: Partial<Message> = {}): Message =>
  ({ messageId: 'm' + n, sequence: String(n), memberId, text, ...extra })
const rows = () => within(screen.getByRole('list', { name: 'Messages' })).getAllByRole('listitem')

it('shows every message as a row, one\'s own too, with a face and name once per run, at its top', () => {
  render(<GroupMessages people={people()} messages={[
    message(1, 'jo', 'One'), message(2, 'jo', 'Two'), message(3, 'mina', 'Mine'), message(4, 'jo', 'Three'),
  ]} />)
  const [one, two, mine, three] = rows()
  expect(one).toHaveClass('is-group-start')
  expect(within(one!).getByText('Jo')).toHaveClass('mg-msg__name')
  expect(one!.querySelector('.m-chat-avatar')).toHaveTextContent('J')
  // The second of a run carries no visible name (a screen reader still hears who), and no face: the run's top has them.
  expect(two).not.toHaveClass('is-group-start')
  expect(within(two!).queryByText('Jo')).toBeNull()
  expect(two!.querySelector('.m-chat-avatar')).toBeNull()
  expect(two).toHaveTextContent(/^Jo: Two$/)
  expect(mine).toHaveClass('is-own', 'is-group-start')
  expect(within(mine!).getByText('You')).toHaveClass('mg-msg__name')
  expect(within(mine!).queryByText('Mina')).toBeNull()
  expect(mine!.querySelector('.m-chat-avatar')).toHaveTextContent('M')
  expect(three).toHaveClass('is-group-start')
})

it('shows a bot\'s message with its name and that it is a bot, apart from its owner\'s, and the bots a message names', () => {
  render(<GroupMessages people={people()} messages={[
    message(1, 'jo', 'Hi @Build', { mentions: ['build'] }),
    message(2, 'jo', 'Built.', { botId: 'build' }),
    message(3, 'jo', 'And this?', { mentions: ['build'] }),
  ]} />)
  const [asked, reply, unnamed] = rows()
  expect(within(asked!).getByText('Jo')).toBeInTheDocument()
  // In the words themselves, which read and copy as they were written.
  expect(asked!.querySelector('.mg-msg__text .mg-tag .bot-face')).toHaveAttribute('data-colour', 'teal')
  expect(asked!.querySelector('.mg-msg__text')).toHaveTextContent(/^Hi @Build$/)
  expect(asked!.querySelector('.mg-mentions')).toBeNull()
  // Select text starts in the words, not the sender's name, a screen reader's prefix or a chip after them (preselect.ts).
  expect(within(asked!).getByText('Jo').closest('[data-not-words]')).not.toBeNull()
  expect(within(asked!).queryByText('Bot')).toBeNull()
  expect(unnamed!.querySelector('.mg-mentions')).toHaveTextContent('@Build')
  expect(unnamed!.querySelector('.mg-mentions')).toHaveAttribute('data-not-words')
  expect(reply).toHaveClass('is-group-start')
  expect(within(reply!).getByText('Build')).toHaveClass('mg-msg__name')
  expect(within(reply!).getByText('Bot').parentElement).toHaveAttribute('data-not-words')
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
  // Still a face, and no chip for one who is gone.
  expect(old!.querySelector('.mg-msg__side .bot-face')).toBeInTheDocument()
  expect(old!.querySelector('.mg-tag')).toBeNull()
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

// Times, in the time zone of the machine.
const clock = (day: number, time: string) => {
  const [hours, minutes, seconds = 0] = time.split(':').map(Number)
  return new Date(2026, 10, day, hours, minutes, seconds).toISOString()
}
const sample = (n: number, memberId: string, text: string, at?: string, extra: Partial<Message> = {}): Message =>
  message(n, memberId, text, { ...(at === undefined ? {} : { committed: Date.parse(at) }), ...extra })
/** What the chat shows, line by line: `-- day`, or `> ` where a group starts, the words and the time beside the name. */
const lines = () => rows().map(row => {
  const day = row.querySelector('[role="separator"]')
  if (day) return '-- ' + day.textContent
  const time = row.querySelector('time')
  return (row.classList.contains('is-group-start') ? '> ' : '  ') + row.querySelector('.mg-msg__text')!.textContent + (time ? ' | ' + time.dateTime : '')
})
function show(messages: Message[], outgoing: Outgoing[] = []) {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 10, 12, 12) })
  const view = (messages: Message[], outgoing: Outgoing[]) => <GroupMessages people={people()} messages={messages} outgoing={outgoing} />
  const { rerender } = render(view(messages, outgoing))
  return (messages: Message[], outgoing: Outgoing[] = []) => rerender(view(messages, outgoing))
}

it('groups messages that have a time as a bot\'s chat does: by ten minutes and by day, with one time beside each group\'s name', () => {
  show([
    sample(1, 'jo', 'Late', clock(11, '23:58')), sample(2, 'jo', 'After midnight', clock(12, '0:01')),
    sample(3, 'jo', 'Ten minutes on', clock(12, '0:11')), sample(4, 'jo', 'Over ten', clock(12, '0:21:01')),
    sample(5, 'mina', 'Mine', clock(12, '0:22')),
  ])
  expect(lines()).toEqual([
    '-- Yesterday', '> Late | ' + clock(11, '23:58'),
    '-- Today', '> After midnight | ' + clock(12, '0:01'), '  Ten minutes on',
    '> Over ten | ' + clock(12, '0:21:01'),
    '> Mine | ' + clock(12, '0:22'),
  ])
  // Written as a bot's chat writes it.
  expect(rows()[1]!.querySelector('time')).toHaveTextContent(botGroupTime(clock(11, '23:58')))
  // Each group has its sender's name and initial at its top; the list holds only list items.
  expect(rows()[3]!.querySelector('.m-chat-avatar')).not.toBeNull()
  expect(within(rows()[3]!).getByText('Jo')).toHaveClass('mg-msg__name')
  expect([...screen.getByRole('list', { name: 'Messages' }).children].every(child => child.tagName === 'LI')).toBe(true)
})

it('keeps one sender\'s messages together when they have no time, or none that can be read, and says none', () => {
  show([
    sample(1, 'jo', 'One'), sample(2, 'jo', 'Two', 'soon'), sample(3, 'jo', 'Three', undefined, { committed: 1e16 }),
    sample(4, 'jo', 'Four', undefined, { committed: clock(12, '9:00') as never }), sample(5, 'mina', 'Mine'), sample(6, 'mina', 'Mine too'),
  ])
  expect(lines()).toEqual(['> One', '  Two', '  Three', '  Four', '> Mine', '  Mine too'])
})

it('lets a message without a time open neither a gap nor a day among ones that have it', () => {
  show([
    sample(1, 'jo', 'Dated', clock(12, '9:00')), sample(2, 'jo', 'Undated'), sample(3, 'jo', 'Soon after', clock(12, '9:08')),
    sample(4, 'jo', 'Undated again'), sample(5, 'jo', 'Much later', clock(12, '9:30')),
  ])
  expect(lines()).toEqual([
    '-- Today', '> Dated | ' + clock(12, '9:00'), '  Undated', '  Soon after', '  Undated again',
    '> Much later | ' + clock(12, '9:30'),
  ])
})

it('slides in what comes after the newest message, not the chat as it opens or older messages above', () => {
  const slid: string[] = []
  Element.prototype.animate = vi.fn(function (this: HTMLElement) { slid.push(this.dataset.messageId!) }) as never
  try {
    const again = show([sample(3, 'jo', 'Three')])
    again([sample(2, 'jo', 'Two'), sample(3, 'jo', 'Three')])
    expect(slid).toEqual([])
    again([sample(2, 'jo', 'Two'), sample(3, 'jo', 'Three'), sample(4, 'mina', 'Four'), sample(5, 'jo', 'Five')])
    expect(slid).toEqual(['m4', 'm5'])
  } finally {
    delete (Element.prototype as { animate?: unknown }).animate
  }
})

it('shows what a person replied to as one line over their words, and a tap on it goes to that message', () => {
  const shown = vi.fn()
  Element.prototype.scrollIntoView = shown
  const lit = () => [...document.querySelectorAll<HTMLElement>('[data-quote-shown]')].map(row => row.dataset.messageId)
  const goTo = (chip: RegExp) => { fireEvent.click(screen.getByRole('button', { name: chip })); return lit() }
  try {
    show([
      message(1, 'jo', 'Ship it\nafter lunch'),
      message(2, 'jo', '> Jo: Ship it\n> after lunch\n\nI mean it'),
      message(3, 'mina', '> Jo: Ship it after…\n\nAgreed'),
      message(4, 'mina', '> Jo: after lunch\n\nWhich day?'),
      message(5, 'mina', '> Joanna: I mean it\n\nFine'),
      message(6, 'mina', '> Jo: Never written\n\nWhat?'),
    ])
    const texts = [...document.querySelectorAll('.mg-msg__text')].map(text => text.textContent)
    expect(texts).toEqual(['Ship it\nafter lunch', 'I mean it', 'Agreed', 'Which day?', 'Fine', 'What?'])
    // The desktop's reply has the message's opening, cut; and the message itself, not one that quotes it.
    expect(goTo(/^Replying to: Jo: Ship it after…/)).toEqual(['m1'])
    // Words picked from it.
    expect(goTo(/^Replying to: Jo: after lunch/)).toEqual(['m1'])
    // The sender has another name by now.
    expect(goTo(/^Replying to: Joanna: I mean it/)).toEqual(['m2'])
    expect(shown).toHaveBeenCalledTimes(3)
    expect(currentToasts()).toEqual([])
    goTo(/^Replying to: Jo: Never written/)
    expect(shown).toHaveBeenCalledTimes(3)
    expect(currentToasts().map(toast => toast.message)).toEqual(['Original not found'])
  } finally {
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView
    resetToasts()
  }
})

it('draws a bot\'s own quote among its words, with nothing to tap', () => {
  const group = people()
  render(<GroupMessages messages={[message(1, 'mina', '> Jo: Ship it\n\nDone', { botId: group.bots[0]!.botId })]} people={group} />)
  expect(document.querySelector('.mg-msg__text blockquote')).toHaveTextContent(/^Jo: Ship it$/)
  expect(document.querySelector('.mg-msg__text')).toHaveTextContent('Done')
  expect(screen.queryByRole('button', { name: /^Replying to/ })).toBeNull()
})

it('says a quoted message without its marks, and finds it by the words as written, as shown and as another app cut them', () => {
  Element.prototype.scrollIntoView = vi.fn()
  try {
    show([
      message(1, 'jo', '**Two shops**\n\n- Copy Corner: _matt_\n- Print Barn\n\n| Shop | Until |\n|---|---|\n| Barn | Friday |', { botId: 'build' }),
      message(2, 'mina', '> Build: **Two shops**\n> \n> - Copy Corner: _matt_\n\nThis one'),
      message(3, 'mina', '> Build: Copy Corner: matt\n> Print Barn\n\nor this'),
      message(4, 'mina', 'So\n\n> Build: Two shops Copy Corner: matt Print…\n\n**yes**'),
    ])
    for (const [says, id] of [['Build: Two shops', 'm1'], ['Build: Copy Corner: matt Print Barn', 'm1'], ['Build: Two shops Copy Corner: matt Print…', 'm1']] as const) {
      for (const row of document.querySelectorAll('[data-quote-shown]')) row.removeAttribute('data-quote-shown')
      const pill = screen.getAllByRole('button', { name: new RegExp(`^Replying to: ${says}`) })[0]!
      expect(pill.textContent).not.toMatch(/[*_>]/)
      fireEvent.click(pill)
      expect([...document.querySelectorAll<HTMLElement>('[data-quote-shown]')].map(row => row.dataset.messageId), says).toEqual([id])
    }
    expect(currentToasts()).toEqual([])
  } finally {
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView
    resetToasts()
  }
})

it('never groups a person with a bot of the same ID', () => {
  show([sample(1, 'jo', 'Me', clock(12, '9:00')), sample(2, 'jo', 'Bot', clock(12, '9:00'), { botId: 'jo' }), sample(3, 'jo', 'Me again', clock(12, '9:00'))])
  expect(lines().filter(line => line.startsWith('> '))).toHaveLength(3)
})

it('places only what shows: a hidden message opens no day and splits no group', () => {
  const offer = '[mousse:transfer:offer:v1] ' + JSON.stringify({ transferId: 'a'.repeat(32), successorId: 'b'.repeat(32), revision: '4', expires: 9 })
  show([sample(1, 'mina', offer, clock(10, '9:00')), sample(2, 'jo', 'One', clock(12, '9:00')), sample(3, 'mina', offer, clock(12, '9:01')), sample(4, 'jo', 'Two', clock(12, '9:02'))])
  expect(lines()).toEqual(['-- Today', '> One | ' + clock(12, '9:00'), '  Two'])
})

it('keeps a message on its way in its group until the channel has it', () => {
  const before = sample(1, 'mina', 'First', clock(12, '9:00')), since = Date.parse(clock(12, '9:01'))
  const again = show([before], [{ id: 'c1', text: 'Second', since, state: 'sending' }])
  expect(lines()).toEqual(['-- Today', '> First | ' + clock(12, '9:00'), '  Second'])
  expect(within(rows()[2]!).getByRole('img', { name: 'Sending' })).toBeInTheDocument()
  again([before], [{ id: 'c1', text: 'Second', since, state: 'failed' }])
  expect(lines()).toEqual(['-- Today', '> First | ' + clock(12, '9:00'), '  Second'])
  // On the page now: it shows once.
  again([before, sample(2, 'mina', 'Second', clock(12, '9:01'))], [{ id: 'c1', messageId: 'm2', text: 'Second', since, state: 'sent' }])
  expect(lines()).toEqual(['-- Today', '> First | ' + clock(12, '9:00'), '  Second'])
})

it('shows when a message on its way was written, and the server\'s time once the channel has it', () => {
  const before = sample(1, 'jo', 'First', clock(11, '23:50')), since = Date.parse(clock(11, '23:59:50'))
  const again = show([before], [{ id: 'c1', text: 'Second', since, state: 'sending' }])
  expect(lines()).toEqual(['-- Yesterday', '> First | ' + clock(11, '23:50'), '> Second | ' + clock(11, '23:59:50')])
  // Taken, and not read back yet.
  again([before], [{ id: 'c1', messageId: 'm2', text: 'Second', since, state: 'sent' }])
  expect(lines().at(-1)).toBe('> Second | ' + clock(11, '23:59:50'))
  again([before, sample(2, 'mina', 'Second', clock(12, '0:01'))])
  expect(lines()).toEqual(['-- Yesterday', '> First | ' + clock(11, '23:50'), '-- Today', '> Second | ' + clock(12, '0:01')])
})

it.each<SampleSend>(['now', 'fail'])('opens the sample conversation and takes a message (send: %s)', async send => {
  const { session } = atlasChat({ send })
  const source = { session: async () => session, listen: async () => () => {} }
  function Chats() {
    const directory = useGroups(true, source)
    return directory ? <GroupsTree directory={directory} /> : null
  }
  render(<Chats />)
  fireEvent.click(await screen.findByLabelText('Open #design', {}, { timeout: 4000 }))
  await screen.findByText('Which poster should we use for Saturday?', {}, { timeout: 4000 })
  expect(screen.queryAllByRole('separator').map(line => line.textContent)).toEqual(['Yesterday', 'Today'])
  const messages = () => document.querySelectorAll('[data-message-id]')
  const times = document.querySelectorAll('.mg-messages time').length
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'The paper boats it is.' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  if (send === 'fail') {
    // It is tried again quietly first (`groupOutbox.test.ts`).
    await waitFor(() => expect(screen.getByRole('img', { name: 'Sending' })).toBeInTheDocument())
    return void expect(messages()).toHaveLength(10)
  }
  const row = messages()[9]
  // jsdom still has the tap as the window's event, so React would draw all that follows at once. A browser has none.
  vi.spyOn(window, 'event', 'get').mockReturnValue(undefined)
  await waitFor(() => expect([...messages()].at(-1)!.getAttribute('data-message-id')).not.toMatch(/^local:/))
  expect(messages()[9]).toHaveTextContent('The paper boats it is.')
  expect(messages()).toHaveLength(10)
  // The same row all along: a new one would slide in again.
  expect(messages()[9]).toBe(row)
  expect(document.querySelectorAll('.mg-messages time')).toHaveLength(times + 1)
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
