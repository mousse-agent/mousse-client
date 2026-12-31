import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { LONG_PRESS_MS as HOLD_ROW_MS } from '../../src/ui/components/MessageSelection'
import { forgetUnconfirmedSends, loseChannel } from '../../src/ui/groups/ChannelChat'
import { LONG_PRESS_MS as HOLD_CHIP_MS } from '../../src/ui/hooks/useLongPress'
import { closeTopLayer, resetBackLayers } from '../../src/ui/state/backLayers'
import { ToastHost } from '../../src/ui/toast/ToastHost'
import { resetToasts } from '../../src/ui/toast/toastStore'
import { worldChat } from './worldChat'

afterEach(() => { cleanup(); forgetUnconfirmedSends(); resetToasts(); resetBackLayers(); vi.useRealTimers(); delete (navigator as { vibrate?: unknown }).vibrate })

type Chat = ReturnType<typeof worldChat>
/** #design of Atlas for Jo with two messages of Sam's, and these reactions on the first: `['👍', 'Sam', 'Jo']`. */
function chatWith(...reactions: string[][]) {
  const chat = worldChat({ count: 2 })
  for (const [emoji, ...people] of reactions) for (const who of people) reacts(chat, who, 'id1', emoji!)
  return chat
}
const reacts = (chat: Chat, who: string, messageId: string, emoji: string, on = true) => chat.world.by(who, chat.where, 'groups.react', { messageId, emoji, on })
const picks = (chat: Chat) => chat.asked('groups.react').map(input => { const { emoji, on } = input as { emoji: string; on: boolean }; return (on ? '+' : '-') + emoji })

const row = (id: string) => document.querySelector<HTMLElement>(`[data-message-id="${id}"]`)!
/** What shows under a message, as `👍 2: You, Sam`; a star for one's own. */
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

it('shows what people reacted with as the messages show, with this person first', async () => {
  const chat = chatWith(['👍', 'Sam', 'Jo'], ['🎉', 'Lee', 'Sam'])
  chat.world.channel(chat.place.groupId, chat.place.channelId).messages[0]!.reactions!.push({ emoji: '👀', memberIds: ['who left'] })
  await chat.open()
  expect(under('id1')).toEqual(['*👍 2: You, Sam', '🎉 2: Lee, Sam', '👀 1: Former member'])
  expect(under('id2')).toEqual([])
  // They come with the messages: nothing else is asked for them.
  expect(chat.request).toHaveBeenCalledTimes(1)
})

it('adds one’s own with a tap and takes it away with another, shown before the server has it', async () => {
  const chat = chatWith(['👍', 'Sam'])
  await chat.open()
  chat.held.add('groups.react')
  fireEvent.click(chip('id1', '👍'))
  expect(under('id1')).toEqual(['*👍 2: You, Sam'])
  await chat.waiting.shift()!.answer()
  expect(under('id1')).toEqual(['*👍 2: You, Sam'])
  fireEvent.click(chip('id1', '👍'))
  expect(under('id1')).toEqual(['👍 1: Sam'])
  await chat.waiting.shift()!.answer()
  expect(under('id1')).toEqual(['👍 1: Sam'])
  expect(picks(chat)).toEqual(['+👍', '-👍'])
})

it('names who reacted when one is held, and changes nothing by it', async () => {
  const chat = chatWith(['👍', 'Lee', 'Sam', 'Jo'], ['👀', 'Sam', 'Jo'], ['🎉', 'Sam', 'Jo'])
  await chat.open()
  vi.useFakeTimers()
  const held = chip('id1', '🎉')
  fireEvent.touchStart(held, { touches: [{ identifier: 0, clientX: 80, clientY: 80 }] })
  fireEvent.pointerDown(held, { clientX: 80, clientY: 80 })
  act(() => { vi.advanceTimersByTime(HOLD_CHIP_MS + 10) })
  fireEvent.pointerUp(held)
  fireEvent.click(held, { detail: 1 })
  vi.useRealTimers()
  // Each person once: this one, then those with the emoji held, which is their first. The message itself is not held.
  expect(within(screen.getByRole('dialog', { name: 'Reactions' })).getAllByRole('listitem').map(item => item.textContent)).toEqual(['JYou🎉 👍 👀', 'SSam🎉 👍 👀', 'LLee👍'])
  expect(row('id1')).not.toHaveClass('is-selected')
  expect(picks(chat)).toEqual([])
})

it('offers Reply, React and Copy over a held message, and the emoji in their place after React', async () => {
  const chat = chatWith()
  await chat.open()
  holdRow('id1')
  expect(names(pill())).toEqual(['Reply', 'React', 'Copy', 'More'])
  fireEvent.click(within(pill()).getByRole('button', { name: 'React' }))
  expect(names(pill('React'))).toEqual(['React 👍', 'React ❤️', 'React 😂', 'React 😮', 'React 😢', 'React 🙏', 'More reactions'])
  fireEvent.click(within(pill('React')).getByRole('button', { name: 'React ❤️' }))
  // Chosen, it lets go of the message.
  expect(screen.queryByRole('toolbar')).toBeNull()
  expect(under('id1')).toEqual(['*❤️ 1: You'])
  await chat.settle()
  // The one chosen shows as such. Another comes beside it, and the same again takes only itself away.
  holdRow('id1')
  fireEvent.click(within(pill()).getByRole('button', { name: 'React' }))
  fireEvent.click(within(pill('React')).getByRole('button', { name: 'React 😂' }))
  await chat.settle()
  expect(under('id1')).toEqual(['*❤️ 1: You', '*😂 1: You'])
  holdRow('id1')
  fireEvent.click(within(pill()).getByRole('button', { name: 'React' }))
  fireEvent.click(within(pill('React')).getByRole('button', { name: 'Remove your reaction ❤️', pressed: true }))
  await chat.settle()
  expect(under('id1')).toEqual(['*😂 1: You'])
  expect(picks(chat)).toEqual(['+❤️', '+😂', '-❤️'])
})

it('has the same emoji on top of the sheet, over all actions, and every emoji after the plus', async () => {
  const chat = chatWith()
  await chat.open()
  holdRow('id1')
  fireEvent.click(within(pill()).getByRole('button', { name: 'More' }))
  const sheet = screen.getByRole('dialog')
  expect(names(within(sheet).getByRole('toolbar', { name: 'React' }))).toHaveLength(7)
  for (const name of ['Reply', 'Copy', 'Share', 'Select text', 'Select more']) expect(within(sheet).getByRole('button', { name })).toBeInTheDocument()
  expect(within(sheet).queryByRole('button', { name: 'React' })).toBeNull()
  fireEvent.click(within(sheet).getByRole('button', { name: 'More reactions' }))
  fireEvent.change(within(sheet).getByRole('searchbox'), { target: { value: 'party popper' } })
  fireEvent.click(within(sheet).getByRole('button', { name: 'party popper' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  await chat.settle()
  expect(under('id1')).toEqual(['*🎉 1: You'])
  // One of one's own that is not among the six is there to take away.
  holdRow('id1')
  fireEvent.click(within(pill()).getByRole('button', { name: 'React' }))
  expect(names(pill('React'))).toEqual(['React 👍', 'React ❤️', 'React 😂', 'React 😮', 'React 😢', 'Remove your reaction 🎉', 'More reactions'])
})

it('says that a reaction failed, and shows what the server has', async () => {
  const chat = chatWith(['👍', 'Sam'])
  render(<ToastHost />)
  await chat.open()
  await chat.live()
  chat.held.add('groups.react')
  fireEvent.click(chip('id1', '👍'))
  // It arrived all the same, and Sam took theirs away meanwhile: both are told live.
  await chat.does(() => reacts(chat, 'Sam', 'id1', '👍', false))
  await chat.waiting.shift()!.refuse('timeout')
  expect(await screen.findByText('Your reaction could not be changed. Try again in a moment.')).toBeInTheDocument()
  expect(under('id1')).toEqual(['*👍 1: You'])
  // One that did not arrive goes from the screen, and is not sent again by itself.
  holdRow('id2')
  fireEvent.click(within(pill()).getByRole('button', { name: 'React' }))
  vi.mocked(chat.request).mockImplementationOnce(async () => { throw { code: 'offline' } })
  fireEvent.click(within(pill('React')).getByRole('button', { name: 'React 😂' }))
  expect(under('id2')).toEqual(['*😂 1: You'])
  await chat.settle()
  expect(under('id2')).toEqual([])
  expect(picks(chat)).toEqual(['+👍', '+😂'])
})

it('sends the last of several quick taps last, and each emoji on its own', async () => {
  const chat = chatWith(['👍', 'Sam'], ['🎉', 'Lee'])
  await chat.open()
  chat.held.add('groups.react')
  fireEvent.click(chip('id1', '👍'))
  fireEvent.click(chip('id1', '🎉'))
  fireEvent.click(chip('id1', '👍'))
  expect(picks(chat)).toEqual(['+👍', '+🎉'])
  expect(under('id1')).toEqual(['👍 1: Sam', '*🎉 2: You, Lee'])
  const [thumb, party] = chat.waiting.splice(0)
  await party!.answer()
  await thumb!.answer()
  expect(picks(chat)).toEqual(['+👍', '+🎉', '-👍'])
  await chat.waiting.shift()!.answer()
  expect(under('id1')).toEqual(['👍 1: Sam', '*🎉 2: You, Lee'])
})

it('asks once more when the message changed as the reaction came in', async () => {
  const chat = chatWith()
  render(<ToastHost />)
  await chat.open()
  chat.held.add('groups.react')
  for (const refusals of [1, 2]) {
    holdRow('id1')
    fireEvent.click(within(pill()).getByRole('button', { name: 'React' }))
    fireEvent.click(within(pill('React')).getByRole('button', { name: /👍/ }))
    for (let i = 0; i < refusals; i++) await chat.waiting.shift()!.refuse('busy')
    if (refusals === 1) await chat.waiting.shift()!.answer()
    expect(chat.waiting).toEqual([])
    expect(!!screen.queryByText(/could not be changed/)).toBe(refusals === 2)
  }
  expect(picks(chat)).toEqual(['+👍', '+👍', '-👍', '-👍'])
})

it('shows what others react as it is told, and reads no message for it', async () => {
  const chat = chatWith()
  await chat.open()
  await chat.live()
  const asked = vi.mocked(chat.request).mock.calls.length
  await chat.does(() => { reacts(chat, 'Sam', 'id2', '🎉'); reacts(chat, 'Lee', 'id2', '🎉'); reacts(chat, 'Sam', 'id2', '👀') })
  expect(under('id2')).toEqual(['🎉 2: Sam, Lee', '👀 1: Sam'])
  await chat.does(() => reacts(chat, 'Sam', 'id2', '🎉', false))
  expect(under('id2')).toEqual(['🎉 1: Lee', '👀 1: Sam'])
  expect(chat.request).toHaveBeenCalledTimes(asked)
})

it('lets members react where only admins post', async () => {
  const chat = chatWith(['👍', 'Sam'])
  chat.group.members[0]!.role = 'member'
  chat.channel.adminsOnly = true
  await chat.open()
  holdRow('id2')
  expect(names(pill())).toEqual(['React', 'Copy', 'Share', 'More'])
  // A tap elsewhere only lets go of the message.
  fireEvent.click(chip('id1', '👍'))
  expect(screen.queryByRole('toolbar')).toBeNull()
  expect(under('id1')).toEqual(['👍 1: Sam'])
  fireEvent.click(chip('id1', '👍'))
  await waitFor(() => expect(under('id1')).toEqual(['*👍 2: You, Sam']))
})

it('shows them, with who reacted, while nothing can be sent', async () => {
  const chat = chatWith(['👍', 'Sam'])
  await chat.open({ writable: false })
  expect(under('id1')).toEqual(['👍 1: Sam'])
  fireEvent.click(chip('id1', '👍'))
  expect(within(screen.getByRole('dialog', { name: 'Reactions' })).getAllByRole('listitem')).toHaveLength(1)
  expect(picks(chat)).toEqual([])
})

it('leaves nothing on screen once access is lost, nor with a late answer', async () => {
  const chat = chatWith(['👍', 'Sam'])
  await chat.open()
  chat.held.add('groups.react')
  fireEvent.click(chip('id1', '👍'))
  await act(async () => loseChannel(chat.place.groupId, chat.place.channelId))
  expect(screen.queryByText('m1')).toBeNull()
  await chat.waiting.shift()!.answer()
  expect(screen.queryByText('m1')).toBeNull()
  expect(document.querySelector('.mg-reaction')).toBeNull()
})

it('has a button after the last emoji for another one, in the pill over the message', async () => {
  const chat = chatWith(['👍', 'Sam', 'Jo'])
  await chat.open()
  const add = (id: string) => within(row(id)).queryByRole('button', { name: 'Add another reaction' })
  // A message without any has none.
  expect([!!add('id1'), !!add('id2')]).toEqual([true, false])
  fireEvent.click(add('id1')!)
  expect(row('id1')).toHaveClass('is-selected')
  fireEvent.click(within(pill('React')).getByRole('button', { name: 'React ❤️' }))
  expect([under('id1'), screen.queryByRole('toolbar')]).toEqual([['*👍 2: You, Sam', '*❤️ 1: You'], null])
  await chat.settle()
  // All emoji are one more tap away, and one step back leaves it.
  fireEvent.click(add('id1')!)
  fireEvent.click(within(pill('React')).getByRole('button', { name: 'More reactions' }))
  expect(screen.getByRole('searchbox')).toBeInTheDocument()
  act(() => { closeTopLayer() })
  expect([screen.queryByRole('dialog'), row('id1').classList.contains('is-selected')]).toEqual([null, false])
  // While several messages are picked, it is not about one.
  holdRow('id2')
  fireEvent.click(within(pill()).getByRole('button', { name: 'More' }))
  fireEvent.click(screen.getByRole('button', { name: 'Select more' }))
  fireEvent.click(add('id1')!)
  expect([screen.queryByRole('toolbar', { name: 'React' }), row('id2').classList.contains('is-selected')]).toEqual([null, true])
})

it('has no such button where nobody can react now', async () => {
  const chat = chatWith(['👍', 'Sam'])
  await chat.open({ writable: false })
  expect(screen.queryByRole('button', { name: 'Add another reaction' })).toBeNull()
})

it('does not take the second tap of two for the emoji that moved under the finger', async () => {
  const chat = chatWith(['👍', 'Jo'], ['🎉', 'Sam'])
  await chat.open()
  fireEvent.click(chip('id1', '👍'))
  expect(under('id1')).toEqual(['🎉 1: Sam'])
  fireEvent.click(chip('id1', '🎉'))
  fireEvent.click(within(row('id1')).getByRole('button', { name: 'Add another reaction' }))
  expect([under('id1'), screen.queryByRole('toolbar')]).toEqual([['🎉 1: Sam'], null])
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 450)) })
  fireEvent.click(chip('id1', '🎉'))
  // Two emoji that both stay can be tapped as fast as one likes.
  expect(under('id1')).toEqual(['*🎉 2: You, Sam'])
  fireEvent.click(chip('id1', '🎉'))
  expect(under('id1')).toEqual(['🎉 1: Sam'])
  await chat.settle()
  expect(picks(chat)).toEqual(['-👍', '+🎉', '-🎉'])
})

it('moves only what changes while it is on screen: a new emoji, the number, and whose it was', async () => {
  const chat = chatWith(['👍', 'Sam'])
  await chat.open()
  await chat.live()
  const moves = (emoji: string) => {
    const one = chip('id1', emoji), shown = one.querySelector<HTMLElement>('.mg-reaction__emoji')!, count = one.querySelector<HTMLElement>('.mg-reaction__count > span')!
    return { comes: 'comes' in one.dataset, more: shown.dataset.more, count: count.dataset.from && `${count.dataset.from} ${count.dataset.way} ${count.textContent}` }
  }
  expect(moves('👍')).toEqual({ comes: false, more: undefined, count: undefined })
  await chat.does(() => reacts(chat, 'Lee', 'id1', '👍'))
  expect(moves('👍')).toEqual({ comes: false, more: 'other', count: '1 up 2' })
  fireEvent.click(chip('id1', '👍'))
  await chat.settle()
  expect(moves('👍')).toEqual({ comes: false, more: 'me', count: '2 up 3' })
  await chat.does(() => reacts(chat, 'Lee', 'id1', '👍', false))
  expect(moves('👍')).toEqual({ comes: false, more: undefined, count: '3 down 2' })
  await chat.does(() => reacts(chat, 'Lee', 'id1', '🎉'))
  expect(moves('🎉')).toEqual({ comes: true, more: undefined, count: undefined })
})

it('gives a light tap in the hand for a reaction of one’s own, not for those of others', async () => {
  const felt = vi.fn()
  navigator.vibrate = felt
  const chat = chatWith(['👍', 'Sam'])
  await chat.open()
  await chat.live()
  await chat.does(() => reacts(chat, 'Lee', 'id1', '👍'))
  expect(felt).not.toHaveBeenCalled()
  fireEvent.click(chip('id1', '👍'))
  await chat.settle()
  expect(felt.mock.calls).toEqual([[10]])
})
