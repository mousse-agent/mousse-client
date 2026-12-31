// The sample replies in the Groups preview, on the app's own pages. A reply in the wrong place or there twice, or a
// draft that turns up in another conversation, would make the sample a wrong example. Inputs: a reply with and without
// "Also send to #design", one not sent and tried again, one that reaches the channel after Back, Back by button, Escape
// and the phone, a second opening, #general, and an early morning.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { forgetUnconfirmedSends } from '../../src/ui/groups/ChannelChat'
import { useGroups } from '../../src/ui/groups/useGroups'
import { closeTopLayer, resetBackLayers } from '../../src/ui/state/backLayers'
import { atlasChat } from './atlasChat'
import { GroupsWithReplies } from './atlasReplies'

vi.mock('../../src/ui/groups/groupOutbox', () => import('./impatientOutbox'))

afterEach(() => { cleanup(); localStorage.clear(); forgetUnconfirmedSends(); resetBackLayers(); vi.useRealTimers() })

const slow = { timeout: 4000 }
const channel = () => document.querySelector<HTMLElement>('.mg-page')!
const replies = () => screen.queryByRole('dialog', { name: 'Replies' })!
const box = (page: HTMLElement) => within(page).getByRole('textbox', { hidden: true }) as HTMLTextAreaElement
const type = (page: HTMLElement, value: string) => fireEvent.change(box(page), { target: { value } })
const times = (page: HTMLElement, text: string) => [...page.querySelectorAll('.mg-msg__text')].filter(words => words.textContent === text).length
const count = () => within(channel()).getByRole('button', { name: /^\d+ repl/, hidden: true })
const also = () => within(replies()).getByRole('switch', { name: 'Also send to #design' })

async function openChannel(name: string) {
  fireEvent.click(await screen.findByLabelText(`Open #${name}`, {}, slow))
  await waitFor(() => expect(within(channel()).getByRole('textbox')).toBeInTheDocument(), slow)
}
async function openReplies() {
  fireEvent.click(count())
  await within(replies()).findByText('Then it’s up to you, Jo.')
}
async function reply(text: string) {
  type(replies(), text)
  fireEvent.click(within(replies()).getByRole('button', { name: 'Send' }))
  await waitFor(() => expect(times(replies(), text)).toBe(1))
}
async function start(options?: Parameters<typeof atlasChat>[0]) {
  const sample = atlasChat(options)
  function Preview() {
    const directory = useGroups(true, sample.source)
    return directory ? <GroupsWithReplies directory={directory} sample={sample} /> : null
  }
  render(<Preview />)
  await openChannel('design')
  await within(channel()).findByText('Which poster should we use for Saturday?', {}, slow)
  return sample
}

it('keeps a reply under its message, and sends it to the channel too only when asked, once each', async () => {
  await start()
  expect(count()).toHaveTextContent('3 replies')
  await openReplies()
  // The message they are under comes first.
  expect(replies().querySelector('.mg-msg__text')).toHaveTextContent('Which poster should we use for Saturday?')
  await reply('Only here')
  await waitFor(() => expect(count()).toHaveTextContent('4 replies'))
  fireEvent.click(also())
  await reply('In both')
  await waitFor(() => expect(times(channel(), 'In both')).toBe(1))
  expect(count()).toHaveTextContent('5 replies')
  expect([times(replies(), 'Only here'), times(replies(), 'In both'), times(channel(), 'Only here')]).toEqual([1, 1, 0])
  // Asked for each reply anew.
  expect(also()).toHaveAttribute('aria-checked', 'false')
  await reply('Only here again')
  await waitFor(() => expect(count()).toHaveTextContent('6 replies'))
  expect(times(channel(), 'Only here again')).toBe(0)
  // In the channel it says what it replies to, and opens the same replies.
  fireEvent.click(within(replies()).getByRole('button', { name: 'Back' }))
  fireEvent.click(within(channel()).getByRole('button', { name: /^Reply to Sam: Which poster/ }))
  await waitFor(() => expect(replies().querySelectorAll('.mg-msg__text')).toHaveLength(7))
  fireEvent.click(within(replies()).getByRole('button', { name: 'Back' }))
  fireEvent.click(within(channel()).getByRole('button', { name: 'Back' }))
  await openChannel('general')
  expect(await screen.findByText('No messages yet.')).toBeInTheDocument()
})

it.each([
  ['the Back button', () => fireEvent.click(within(replies()).getByRole('button', { name: 'Back' }))],
  ['Escape', () => fireEvent.keyDown(document.activeElement!, { key: 'Escape' })],
  ['the phone’s Back', () => act(() => { closeTopLayer() })],
])('goes back with %s to the channel as it was left, each draft in its own box', async (_way, leave) => {
  await start()
  type(channel(), 'For the channel')
  // jsdom lays nothing out: a channel of 2000 in a screen of 500, read 700 from its top.
  const timeline = channel().querySelector<HTMLElement>('.mg-chat__timeline')!
  Object.defineProperties(timeline, { scrollHeight: { value: 2000 }, clientHeight: { value: 500 } })
  timeline.scrollTop = 700
  await openReplies()
  expect(box(replies())).toHaveValue('')
  // A message for the channel moves it to its end, out of sight.
  fireEvent.click(also())
  await reply('In both')
  await waitFor(() => expect(times(channel(), 'In both')).toBe(1))
  type(replies(), 'For the replies')
  leave()
  expect(replies()).toBeNull()
  expect(channel()).toBeInTheDocument()
  expect(timeline.scrollTop).toBe(700)
  expect(count()).toHaveFocus()
  expect(box(channel())).toHaveValue('For the channel')
  await openReplies()
  expect(box(replies())).toHaveValue('For the replies')
})

it.each([
  ['where it is read', 700, 700],
  ['where it was scrolled to since', 400, 400],
  ['at its end, which it follows', 1500, 2000],
])('keeps the channel %s when a reply also sent there lands after Back', async (_where, top, after) => {
  await start({ send: 'slow' })
  // jsdom lays nothing out: a channel of 2000 in a screen of 500.
  const timeline = channel().querySelector<HTMLElement>('.mg-chat__timeline')!
  Object.defineProperties(timeline, { scrollHeight: { value: 2000 }, clientHeight: { value: 500 } })
  timeline.scrollTop = 700
  await openReplies()
  fireEvent.click(also())
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  type(replies(), 'In both')
  fireEvent.click(within(replies()).getByRole('button', { name: 'Send' }))
  fireEvent.click(within(replies()).getByRole('button', { name: 'Back' }))
  timeline.scrollTop = top
  expect(times(channel(), 'In both')).toBe(0)
  await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
  vi.useRealTimers()
  await waitFor(() => expect(times(channel(), 'In both')).toBe(1))
  expect(timeline.scrollTop).toBe(after)
  expect(count()).toHaveTextContent('4 replies')
})

it('sends a reply that did not go again to where it was asked to go, once', async () => {
  const { sending } = await start({ send: 'fail' })
  await openReplies()
  fireEvent.click(also())
  await reply('In both')
  const retry = await within(replies()).findByRole('button', { name: 'Retry' })
  expect(count()).toHaveTextContent('3 replies')
  expect(times(channel(), 'In both')).toBe(0)
  sending.send = 'now'
  fireEvent.click(retry)
  await waitFor(() => expect(times(channel(), 'In both')).toBe(1))
  await waitFor(() => expect(within(replies()).queryByRole('button', { name: 'Retry' })).toBeNull())
  expect(times(replies(), 'In both')).toBe(1)
  expect(count()).toHaveTextContent('4 replies')
})

it('writes new messages after the story, also early in the morning', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 10, 12, 6, 30) })
  await start()
  await openReplies()
  fireEvent.click(also())
  await reply('In both')
  await waitFor(() => expect(times(channel(), 'In both')).toBe(1))
  for (const page of [replies(), channel()]) {
    const shown = [...page.querySelectorAll('time')].map(time => Date.parse(time.dateTime))
    expect(shown.length).toBeGreaterThan(3)
    expect(shown).toEqual([...shown].sort((a, b) => a - b))
  }
})
