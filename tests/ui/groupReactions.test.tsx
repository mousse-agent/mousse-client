import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { LONG_PRESS_MS as HOLD_ROW_MS } from '../../src/ui/components/MessageSelection'
import { ChannelChat, forgetUnconfirmedSends, loseChannel } from '../../src/ui/groups/ChannelChat'
import type { Changed, Request } from '../../src/ui/groups/contract'
import { LONG_PRESS_MS as HOLD_CHIP_MS } from '../../src/ui/hooks/useLongPress'
import { ToastHost } from '../../src/ui/toast/ToastHost'
import { resetToasts } from '../../src/ui/toast/toastStore'
import { atlas, design } from './atlas'

// A Group's server: it keeps one reaction for each person and message, and grows a message's version with each change.
let server: ReturnType<typeof keeps>
function keeps(count = 2) {
  const messages = Array.from({ length: count }, (_, i) => ({ messageId: `m${i + 1}`, sequence: String(i + 1), memberId: i % 2 ? 'mina' : 'jo', text: `Line ${i + 1}` }))
  const kept = new Map<string, { version: number; of: Map<string, string> }>()
  const set = (messageId: string, memberId: string, emoji: string | null) => {
    const one = kept.get(messageId) ?? { version: 0, of: new Map() }
    one.version++
    one.of.delete(memberId)
    if (emoji) one.of.set(memberId, emoji)
    kept.set(messageId, one)
    return String(one.version)
  }
  const said = (messageId: string) => {
    const { version, of } = kept.get(messageId) ?? { version: 0, of: new Map<string, string>() }
    const reactions = [...new Set(of.values())].map(emoji => ({ emoji, memberIds: [...of].filter(([, one]) => one === emoji).map(([id]) => id) }))
    return { messageId, version: String(version), reactions }
  }
  /** What the next call of a method does instead of answering. */
  const next = new Map<string, () => Promise<unknown>>()
  const request = vi.fn(async (method: string, input: any): Promise<unknown> => {
    const other = next.get(method)
    if (other) { next.delete(method); await other() }
    const place = { groupId: 'atlas', channelId: 'd' }
    if (method === 'groups.open') return { ...place, head: String(messages.length), messages: messages.slice() }
    if (method === 'groups.reactions') return { ...place, messages: input.messageIds.map(said) }
    if (method === 'groups.react') { set(input.messageId, 'mina', input.emoji); return { ...place, ...said(input.messageId) } }
    throw { code: 'unavailable' }
  })
  return { messages, request, set, next, asked: (method: string) => request.mock.calls.filter(([m]) => m === method).map(([, input]) => input) }
}
beforeEach(() => { server = keeps() })
afterEach(() => { cleanup(); forgetUnconfirmedSends(); resetToasts(); vi.useRealTimers() })

let tell: (event: Omit<Changed, 'groupId'>) => Promise<void>
function open({ reacts = true, writable = true, adminsOnly = false, role = 'owner' as 'owner' | 'member' } = {}) {
  const group = { ...atlas(), role }
  let heard!: (event?: Changed) => void
  tell = event => act(async () => heard({ groupId: 'atlas', channelId: 'd', ...event }))
  return render(<><ChannelChat group={group} channel={{ ...design(group), adminsOnly }} request={server.request as unknown as Request} reacts={reacts} writable={writable}
    hear={(_group, _channel, on) => { heard = on; return () => {} }} /><ToastHost /></>)
}
const row = (id: string) => document.querySelector<HTMLElement>(`[data-message-id="${id}"]`)!
/** What shows under a message, as `👍 2: Jo, You`; a star for one's own. */
const under = (id: string) => within(row(id)).queryAllByRole('button', { name: /\d+: / })
  .map(chip => (chip.getAttribute('aria-pressed') === 'true' ? '*' : '') + chip.getAttribute('aria-label'))
const chip = (id: string, emoji: string) => within(row(id)).getByRole('button', { name: new RegExp(`^${emoji} `) })
function holdRow(id: string) {
  vi.useFakeTimers()
  const words = row(id).querySelector('.mg-msg__text')!
  fireEvent.touchStart(words, { touches: [{ identifier: 0, clientX: 80, clientY: 80 }] })
  act(() => { vi.advanceTimersByTime(HOLD_ROW_MS + 10) })
  fireEvent.touchEnd(words, { touches: [], changedTouches: [{ identifier: 0 }] })
  fireEvent.click(words, { detail: 1 })
  vi.useRealTimers()
}
const pill = (name = 'Message actions') => screen.getByRole('toolbar', { name })
const names = (box: HTMLElement) => within(box).getAllByRole('button').map(button => button.getAttribute('aria-label') ?? button.textContent)

it('shows what people reacted with under a message, read in one go once the messages are there', async () => {
  server.set('m1', 'jo', '👍')
  server.set('m1', 'mina', '👍')
  server.set('m1', 'kim', '🎉')
  let answer!: () => void
  server.next.set('groups.reactions', () => new Promise<void>(done => { answer = done }))
  open()
  // The messages wait for nothing.
  expect(await screen.findByText('Line 1')).toBeInTheDocument()
  expect(server.request.mock.calls.map(([method]) => method)).toEqual(['groups.open', 'groups.reactions'])
  expect(server.asked('groups.reactions')).toEqual([{ groupId: 'atlas', channelId: 'd', messageIds: ['m1', 'm2'] }])
  expect(under('m1')).toEqual([])
  await act(async () => answer())
  expect(under('m1')).toEqual(['*👍 2: Jo, You', '🎉 1: Former member'])
  expect(under('m2')).toEqual([])
  expect(server.request).toHaveBeenCalledTimes(2)
})

it('asks for the newest only when a channel with many messages opens', async () => {
  server = keeps(100)
  open()
  await screen.findByText('Line 100')
  await waitFor(() => expect(server.asked('groups.reactions')).toHaveLength(1))
  await act(async () => {})
  expect(server.asked('groups.reactions').map(({ messageIds }) => [messageIds.length, messageIds[0], messageIds.at(-1)])).toEqual([[64, 'm37', 'm100']])
})

it('adds one’s own with a tap and takes it away with another, shown before the server has it', async () => {
  server.set('m1', 'jo', '👍')
  open()
  await waitFor(() => expect(under('m1')).toEqual(['👍 1: Jo']))
  let answer!: () => void
  server.next.set('groups.react', () => new Promise<void>(done => { answer = done }))
  fireEvent.click(chip('m1', '👍'))
  expect(under('m1')).toEqual(['*👍 2: Jo, You'])
  await act(async () => answer())
  expect(under('m1')).toEqual(['*👍 2: Jo, You'])
  fireEvent.click(chip('m1', '👍'))
  expect(under('m1')).toEqual(['👍 1: Jo'])
  await act(async () => {})
  expect(under('m1')).toEqual(['👍 1: Jo'])
  expect(server.asked('groups.react').map(({ messageId, emoji }) => [messageId, emoji])).toEqual([['m1', '👍'], ['m1', null]])
})

it('names who reacted when one is held, and changes nothing by it', async () => {
  server.set('m1', 'jo', '👍')
  server.set('m1', 'mina', '🎉')
  open()
  await waitFor(() => expect(under('m1')).toHaveLength(2))
  vi.useFakeTimers()
  const held = chip('m1', '🎉')
  fireEvent.touchStart(held, { touches: [{ identifier: 0, clientX: 80, clientY: 80 }] })
  fireEvent.pointerDown(held, { clientX: 80, clientY: 80 })
  act(() => { vi.advanceTimersByTime(HOLD_CHIP_MS + 10) })
  fireEvent.pointerUp(held)
  fireEvent.click(held, { detail: 1 })
  vi.useRealTimers()
  // Those with the emoji held come first. The message itself is not held.
  expect(within(screen.getByRole('dialog', { name: 'Reactions' })).getAllByRole('listitem').map(item => item.textContent)).toEqual(['MYou🎉', 'JJo👍'])
  expect(row('m1')).not.toHaveClass('is-selected')
  expect(server.asked('groups.react')).toEqual([])
})

it('offers Reply, React and Copy over a held message, and the emoji in their place after React', async () => {
  open()
  await screen.findByText('Line 1')
  await act(async () => {})
  holdRow('m1')
  expect(names(pill())).toEqual(['Reply', 'React', 'Copy', 'More'])
  fireEvent.click(within(pill()).getByRole('button', { name: 'React' }))
  expect(names(pill('React'))).toEqual(['React 👍', 'React ❤️', 'React 😂', 'React 😮', 'React 😢', 'React 🙏', 'More reactions'])
  fireEvent.click(within(pill('React')).getByRole('button', { name: 'React ❤️' }))
  // Chosen, it lets go of the message.
  expect(screen.queryByRole('toolbar')).toBeNull()
  expect(under('m1')).toEqual(['*❤️ 1: You'])
  await act(async () => {})
  expect(server.asked('groups.react')).toEqual([{ groupId: 'atlas', channelId: 'd', messageId: 'm1', emoji: '❤️' }])
  // The one chosen shows as such, and the same again takes it away.
  holdRow('m1')
  fireEvent.click(within(pill()).getByRole('button', { name: 'React' }))
  fireEvent.click(within(pill('React')).getByRole('button', { name: 'Remove your reaction ❤️', pressed: true }))
  await act(async () => {})
  expect(under('m1')).toEqual([])
})

it('has the same emoji on top of the sheet, over all actions, and every emoji after the plus', async () => {
  open()
  await screen.findByText('Line 1')
  await act(async () => {})
  holdRow('m1')
  fireEvent.click(within(pill()).getByRole('button', { name: 'More' }))
  const sheet = screen.getByRole('dialog')
  expect(names(within(sheet).getByRole('toolbar', { name: 'React' }))).toHaveLength(7)
  for (const name of ['Reply', 'Copy', 'Share', 'Select text', 'Select more']) expect(within(sheet).getByRole('button', { name })).toBeInTheDocument()
  expect(within(sheet).queryByRole('button', { name: 'React' })).toBeNull()
  fireEvent.click(within(sheet).getByRole('button', { name: 'More reactions' }))
  fireEvent.change(within(sheet).getByRole('searchbox'), { target: { value: 'party popper' } })
  fireEvent.click(within(sheet).getByRole('button', { name: 'party popper' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  await act(async () => {})
  expect(under('m1')).toEqual(['*🎉 1: You'])
  // One of one's own that is not among the six is there to take away.
  holdRow('m1')
  fireEvent.click(within(pill()).getByRole('button', { name: 'React' }))
  expect(names(pill('React'))).toEqual(['React 👍', 'React ❤️', 'React 😂', 'React 😮', 'React 😢', 'Remove your reaction 🎉', 'More reactions'])
})

it('says that a reaction failed, and shows what the server has', async () => {
  server.set('m1', 'jo', '👍')
  open()
  await waitFor(() => expect(under('m1')).toHaveLength(1))
  server.next.set('groups.react', () => Promise.reject({ code: 'timeout' }))
  fireEvent.click(chip('m1', '👍'))
  // It may have arrived all the same: another person took theirs away meanwhile, and the server knows both.
  server.set('m1', 'jo', null)
  server.set('m1', 'mina', '👍')
  expect(await screen.findByText('Your reaction could not be changed. Try again in a moment.')).toBeInTheDocument()
  await waitFor(() => expect(under('m1')).toEqual(['*👍 1: You']))
  expect(server.asked('groups.react')).toHaveLength(1)
  expect(server.asked('groups.reactions').at(-1).messageIds).toEqual(['m1'])
})

it('sends the last of several quick picks last', async () => {
  server.set('m1', 'jo', '👍')
  server.set('m1', 'kim', '🎉')
  open()
  await waitFor(() => expect(under('m1')).toHaveLength(2))
  let answer!: () => void
  server.next.set('groups.react', () => new Promise<void>(done => { answer = done }))
  fireEvent.click(chip('m1', '👍'))
  fireEvent.click(chip('m1', '🎉'))
  fireEvent.click(chip('m1', '👍'))
  fireEvent.click(chip('m1', '🎉'))
  expect(server.asked('groups.react').map(({ emoji }) => emoji)).toEqual(['👍'])
  await act(async () => answer())
  expect(server.asked('groups.react').map(({ emoji }) => emoji)).toEqual(['👍', '🎉'])
  expect(under('m1')).toEqual(['👍 1: Jo', '*🎉 2: Former member, You'])
})

it('reads a message again when its Group says its reactions changed, and all of them when it could not say', async () => {
  open()
  await screen.findByText('Line 1')
  await waitFor(() => expect(server.asked('groups.reactions')).toHaveLength(1))
  const opened = server.asked('groups.open').length
  await tell({ reason: 'reaction', messageId: 'm2', version: server.set('m2', 'jo', '🎉') })
  await waitFor(() => expect(under('m2')).toEqual(['🎉 1: Jo']))
  expect(server.asked('groups.reactions').at(-1).messageIds).toEqual(['m2'])
  // Told late of one it has.
  await tell({ reason: 'reaction', messageId: 'm2', version: '1' })
  expect(server.asked('groups.reactions')).toHaveLength(2)
  server.set('m1', 'jo', '👍')
  await tell({ reason: 'reaction' })
  await waitFor(() => expect(under('m1')).toEqual(['👍 1: Jo']))
  expect(server.asked('groups.reactions').at(-1).messageIds).toEqual(['m1', 'm2'])
  // Never the messages with them, which marks them as read.
  expect(server.asked('groups.open')).toHaveLength(opened)
})

it('takes what a server restored from a backup says, though its versions are lower', async () => {
  server.set('m1', 'jo', '👍')
  server.set('m1', 'jo', '🎉')
  open()
  await waitFor(() => expect(under('m1')).toEqual(['🎉 1: Jo']))
  const before = server
  server = keeps()
  server.set('m1', 'jo', '👍')
  before.request.mockImplementation(server.request)
  await tell({ reason: 'reaction' })
  await waitFor(() => expect(under('m1')).toEqual(['👍 1: Jo']))
})

it('offers none where the server keeps none, or this phone cannot', async () => {
  server.next.set('groups.reactions', () => Promise.reject({ code: 'update_required' }))
  open()
  await screen.findByText('Line 1')
  await act(async () => {})
  holdRow('m1')
  expect(names(pill())).toEqual(['Reply', 'Copy', 'Share', 'More'])
  // Asked once, not for each word of the channel.
  await tell({ reason: 'message' })
  expect(server.asked('groups.reactions')).toHaveLength(1)
  cleanup()
  forgetUnconfirmedSends()
  server = keeps()
  open({ reacts: false })
  await screen.findByText('Line 1')
  await tell({ reason: 'reaction' })
  expect(server.asked('groups.reactions')).toEqual([])
})

it('lets members react where only admins post', async () => {
  server.set('m1', 'jo', '👍')
  open({ adminsOnly: true, role: 'member' })
  await waitFor(() => expect(under('m1')).toHaveLength(1))
  holdRow('m2')
  expect(names(pill())).toEqual(['React', 'Copy', 'Share', 'More'])
  // A tap elsewhere only lets go of the message.
  fireEvent.click(chip('m1', '👍'))
  expect(screen.queryByRole('toolbar')).toBeNull()
  expect(under('m1')).toEqual(['👍 1: Jo'])
  fireEvent.click(chip('m1', '👍'))
  await waitFor(() => expect(under('m1')).toEqual(['*👍 2: Jo, You']))
})

it('shows them, with who reacted, while nothing can be sent', async () => {
  server.set('m1', 'jo', '👍')
  open({ writable: false })
  await waitFor(() => expect(under('m1')).toEqual(['👍 1: Jo']))
  fireEvent.click(chip('m1', '👍'))
  expect(within(screen.getByRole('dialog', { name: 'Reactions' })).getAllByRole('listitem')).toHaveLength(1)
  expect(server.asked('groups.react')).toEqual([])
})

it('leaves nothing on screen once access is lost, nor with a late answer, also when the channel opens again', async () => {
  server.set('m1', 'jo', '👍')
  open()
  await waitFor(() => expect(under('m1')).toHaveLength(1))
  let answer!: () => void
  server.next.set('groups.reactions', () => new Promise<void>(done => { answer = done }))
  await tell({ reason: 'reaction' })
  await act(async () => loseChannel('atlas', 'd'))
  expect(screen.queryByText('Line 1')).toBeNull()
  expect(document.querySelector('.mg-reaction')).toBeNull()
  await act(async () => answer())
  cleanup()
  // Its next chat waits for its server to say so again.
  server.next.set('groups.reactions', () => new Promise(() => {}))
  open()
  await screen.findByText('Line 1')
  expect(under('m1')).toEqual([])
})

it('shows those it has at once when the channel opens again, and reads them anew', async () => {
  server.set('m1', 'jo', '👍')
  open()
  await waitFor(() => expect(under('m1')).toEqual(['👍 1: Jo']))
  cleanup()
  server.set('m1', 'kim', '👍')
  let answer!: () => void
  server.next.set('groups.reactions', () => new Promise<void>(done => { answer = done }))
  open()
  await screen.findByText('Line 1')
  expect(under('m1')).toEqual(['👍 1: Jo'])
  await act(async () => answer())
  expect(under('m1')).toEqual(['👍 2: Jo, Former member'])
  // Nothing of them is left for the next person.
  cleanup()
  forgetUnconfirmedSends()
  server.next.set('groups.reactions', () => new Promise(() => {}))
  open()
  await screen.findByText('Line 1')
  expect(under('m1')).toEqual([])
})

it('tries a read that failed again with the channel’s next answer, not by itself', async () => {
  server.set('m1', 'jo', '👍')
  server.next.set('groups.reactions', () => Promise.reject({ code: 'unavailable' }))
  open()
  await screen.findByText('Line 1')
  await act(async () => {})
  fireEvent.scroll(document.querySelector('.mg-chat__timeline')!)
  expect(server.asked('groups.reactions')).toHaveLength(1)
  await tell({ reason: 'message' })
  await waitFor(() => expect(under('m1')).toEqual(['👍 1: Jo']))
})
