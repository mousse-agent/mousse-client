import { act, cleanup, fireEvent, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { forgetUnconfirmedSends } from '../../src/ui/groups/ChannelChat'
import { closeTopLayer, resetBackLayers } from '../../src/ui/state/backLayers'
import { currentToasts, dismissToast } from '../../src/ui/toast/toastStore'
import { drawer, hold, pick, quick, tap } from './held'
import { worldChat } from './worldChat'

/**
 * The answer to a question of one's own, on a server of the test's own. Inputs: replies of people and a bot's answer
 * among the channel's messages, short, long and with files; one that is chosen, chosen again, taken back, edited or
 * removed; a reply that was edited, and another choice that was made, before this one came; and questions of others.
 */
const scrolled = vi.fn()
beforeEach(() => { Element.prototype.scrollIntoView = scrolled; scrolled.mockClear() })
afterEach(() => { cleanup(); vi.restoreAllMocks(); forgetUnconfirmedSends(); resetBackLayers(); dismissToast(); delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView })

type Chat = ReturnType<typeof worldChat>
const says = (chat: Chat, who: string, text: string, more: Omit<Parameters<Chat['world']['say']>[2], 'text'> = {}) => chat.world.say(who, chat.where, { text, messageId: text, ...more })
const row = (id: string, name = 'Messages') => screen.getByRole('list', { name, hidden: true }).querySelector<HTMLElement>(`[data-message-id="${id}"]`)!
const under = (id: string, name?: string) => row(id, name).querySelector<HTMLElement>('.mg-answer')
const mark = (id: string, name?: string) => row(id, name).querySelector<HTMLElement>('.mg-is-answer')?.textContent
const choices = (chat: Chat) => chat.asked('groups.messages.answer').map(input => { const { messageId, seen, answer } = input as { messageId: string; seen: string; answer: { messageId: string } | null }; return [messageId, seen, answer?.messageId] })
/** Jo asks "Which?" in the channel, Sam and Lee reply, and Scout answers in the channel. */
async function asked(more: Parameters<typeof says>[3] = {}) {
  const chat = worldChat({ count: 1 })
  says(chat, 'Jo', 'Which?')
  says(chat, 'Sam', 'Blue', { parentId: 'Which?', ...more })
  says(chat, 'Lee', 'Red', { parentId: 'Which?' })
  says(chat, 'Scout', 'Green', { question: { messageId: 'Which?', version: '0' } })
  await chat.open()
  await chat.live()
  return chat
}
async function replies(chat: Chat) {
  fireEvent.click(within(row('Which?')).getByRole('button', { name: /repl/ }))
  await chat.settle()
}

it('chooses a reply with one hold and one tap, and shows it under the question and at the reply', async () => {
  const chat = await asked()
  await replies(chat)
  chat.held.add('groups.messages.answer')
  hold(row('Blue', 'Replies'))
  expect(quick()).toEqual(['Use this answer', 'React', 'Copy', 'More'])
  fireEvent.click(screen.getByRole('button', { name: 'Use this answer' }))
  await chat.settle()
  // Among the replies it stands itself: one line of it is enough there.
  expect([mark('Blue', 'Replies'), under('Which?', 'Replies')!.getAttribute('aria-label'), under('Which?')!.textContent]).toEqual(['Chosen by you', 'Answer: Blue, Sam, chosen by you', expect.stringContaining('BlueSam, chosen by you')])
  expect(within(under('Which?')!).getByRole('img', { name: 'Sending', hidden: true })).toBeInTheDocument()
  await chat.waiting[0]!.answer()
  expect(within(under('Which?')!).queryByRole('img', { name: 'Sending', hidden: true })).toBeNull()
  // Another one takes its place, naming the choice it takes the place of.
  chat.held.clear()
  pick(row('Red', 'Replies'), 'Use this answer')
  await chat.settle()
  expect([mark('Blue', 'Replies'), mark('Red', 'Replies'), chat.channel.messages[1]!.answer?.replyId]).toEqual([undefined, 'Chosen by you', 'Red'])
  expect(choices(chat)).toEqual([['Which?', '0', 'Blue'], ['Which?', expect.stringMatching(/^(?!0$)/), 'Red']])
})

it('takes the answer back, from the question and from the reply', async () => {
  const chat = await asked()
  for (const from of ['Which?', 'Green']) {
    pick(row('Green'), 'Use this answer')
    await chat.settle()
    expect([mark('Green'), under('Which?')!.textContent]).toEqual(['Chosen by you', 'GreenScout, chosen by you'])
    expect(drawer(row('Green'))).not.toContain('Use this answer')
    act(() => { closeTopLayer() })
    pick(row(from), 'Take the answer back')
    await chat.settle()
    expect([mark('Green'), under('Which?')]).toEqual([undefined, null])
  }
})

it('says again who wrote the message after a question with its answer', async () => {
  const chat = worldChat({ count: 1 })
  says(chat, 'Jo', 'Which?')
  says(chat, 'Jo', 'By Friday')
  says(chat, 'Scout', 'Green', { question: { messageId: 'Which?', version: '0' } })
  await chat.open()
  await chat.live()
  const name = () => row('By Friday').querySelector('.mg-msg__name')?.textContent
  expect(name()).toBeUndefined()
  pick(row('Green'), 'Use this answer')
  await chat.settle()
  expect([under('Which?')!.textContent, name()]).toEqual(['GreenScout, chosen by you', 'You'])
  pick(row('Green'), 'Take the answer back')
  await chat.settle()
  expect([under('Which?'), name()]).toEqual([null, undefined])
})

it('lets only who asked choose', async () => {
  const chat = worldChat({ count: 1 })
  says(chat, 'Sam', 'Which?')
  says(chat, 'Lee', 'Blue', { parentId: 'Which?' })
  chat.world.by('Sam', chat.where, 'answer', { messageId: 'Which?', reply: 'Blue' })
  await chat.open()
  expect(under('Which?')!.textContent).toBe('BlueLee, chosen by Sam')
  await replies(chat)
  expect(mark('Blue', 'Replies')).toBe('Chosen by Sam')
  expect(drawer(row('Blue', 'Replies')).filter(one => /answer/.test(one))).toEqual([])
  act(() => { closeTopLayer() })
  expect(drawer(row('Which?', 'Replies')).filter(one => /answer/.test(one))).toEqual([])
})

it('chooses no words that are not saved yet', async () => {
  const chat = await asked()
  says(chat, 'Jo', 'Mine', { parentId: 'Which?' })
  await chat.settle()
  await replies(chat)
  chat.held.add('groups.messages.edit')
  pick(row('Mine', 'Replies'), 'Edit')
  fireEvent.change(screen.getByRole('textbox', { name: 'Edit message' }), { target: { value: 'Mine after all' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await chat.settle()
  expect(drawer(row('Mine', 'Replies'))).not.toContain('Use this answer')
  act(() => { closeTopLayer() })
  await chat.waiting[0]!.answer()
  expect(drawer(row('Mine', 'Replies'))).toContain('Use this answer')
})

it('leads to the reply: from the channel into the replies, and to a bot’s answer in the channel', async () => {
  const chat = await asked()
  chat.world.by('Jo', chat.where, 'answer', { messageId: 'Which?', reply: 'Red' })
  await chat.settle()
  fireEvent.click(within(under('Which?')!).getByRole('button', { name: 'Lee, chosen by you' }))
  await chat.settle()
  expect(screen.getByRole('dialog', { name: 'Replies' })).toBeInTheDocument()
  expect(scrolled.mock.instances.at(-1)).toBe(row('Red', 'Replies'))
  // Each time, also from the line over them.
  for (let again = 0; again < 2; again++) {
    scrolled.mockClear()
    fireEvent.click(under('Which?', 'Replies')!)
    await chat.settle()
    expect(scrolled.mock.instances).toEqual([row('Red', 'Replies')])
  }
  await chat.does(() => chat.world.by('Jo', chat.where, 'answer', { messageId: 'Which?', reply: 'Green' }))
  fireEvent.click(under('Which?', 'Replies')!)
  await chat.settle()
  expect(screen.queryByRole('dialog', { name: 'Replies' })).toBeNull()
  expect(scrolled.mock.instances.at(-1)).toBe(row('Green'))
})

it('says that the reply was changed since, without its new words, until it is chosen again', async () => {
  const chat = await asked()
  await replies(chat)
  pick(row('Blue', 'Replies'), 'Use this answer')
  await chat.settle()
  await chat.does(() => chat.world.by('Sam', chat.where, 'edit', { messageId: 'Blue', text: 'Dark blue' }))
  expect([under('Which?')!.textContent, mark('Blue', 'Replies')]).toEqual(['Answer changedYou chose Sam’s earlier version', 'Changed since you chose itUse this answer'])
  tap(within(row('Blue', 'Replies')).getByRole('button', { name: 'Use this answer' }))
  await chat.settle()
  expect([under('Which?')!.textContent, mark('Blue', 'Replies')]).toEqual(['Dark blueSam, chosen by you', 'Chosen by you'])
  await chat.does(() => chat.world.by('Sam', chat.where, 'remove', { messageId: 'Blue' }))
  expect(under('Which?')!.textContent).toBe('The answer was removed')
  pick(row('Which?', 'Replies'), 'Take the answer back')
  await chat.settle()
  expect(under('Which?')).toBeNull()
})

it('does not choose words nobody saw: a reply edited first shows them, and the button again', async () => {
  const chat = await asked()
  await replies(chat)
  chat.cut()
  chat.world.by('Sam', chat.where, 'edit', { messageId: 'Blue', text: 'Dark blue' })
  pick(row('Blue', 'Replies'), 'Use this answer')
  await chat.settle()
  expect([mark('Blue', 'Replies'), row('Blue', 'Replies').querySelector('.mg-msg__text')!.textContent, under('Which?')]).toEqual(['Changed before you chose itUse this answer', 'Dark blue (edited)', null])
  tap(within(row('Blue', 'Replies')).getByRole('button', { name: 'Use this answer' }))
  await chat.settle()
  expect([mark('Blue', 'Replies'), currentToasts()]).toEqual(['Chosen by you', []])
})

it('says at the reply that another device chose another one', async () => {
  const chat = await asked()
  await replies(chat)
  chat.cut()
  chat.world.by('Jo', chat.where, 'answer', { messageId: 'Which?', reply: 'Red' })
  pick(row('Blue', 'Replies'), 'Use this answer')
  await chat.settle()
  expect([mark('Blue', 'Replies'), mark('Red', 'Replies')]).toEqual(['You chose another answer on another deviceUse this answer', 'Chosen by you'])
  pick(row('Red', 'Replies'), 'Take the answer back')
  await chat.settle()
  // What was said of that choice goes with the next one.
  expect([mark('Blue', 'Replies'), mark('Red', 'Replies')]).toEqual([undefined, undefined])
})

it('says so elsewhere when nothing was chosen', async () => {
  const chat = await asked()
  chat.later.add('groups.messages.answer')
  pick(row('Green'), 'Use this answer')
  await chat.settle()
  await chat.waiting[0]!.refuse('invalid_request')
  expect([under('Which?'), currentToasts().map(toast => toast.message)]).toEqual([null, ['The answer was not chosen. Try again in a moment.']])
})

it('shows the start of a long answer and its first files, and all of it when asked', async () => {
  vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(function (this: Element) { return this.classList.contains('mg-answer__words') ? 900 : 0 })
  const real = window.getComputedStyle
  vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) => { const style = real(element, pseudo); if (element.classList.contains('mg-answer__words')) Object.defineProperty(style, 'lineHeight', { value: '20px' }); return style })
  const files = Array.from({ length: 8 }, (_, index) => ({ index, name: `f${index}.pdf`, type: 'application/pdf', size: '3', sha256: 'a'.repeat(64) }))
  const chat = await asked({ files })
  await chat.does(() => chat.world.by('Jo', chat.where, 'answer', { messageId: 'Which?', reply: 'Blue' }))
  const answer = within(under('Which?')!)
  expect([answer.getAllByText(/^f\d\.pdf$/).length, answer.getByRole('button', { name: /chosen by you/ }).textContent]).toEqual([6, 'Sam, chosen by you · 2 more files'])
  const words = under('Which?')!.querySelector('.mg-answer__words')
  expect(words).toHaveAttribute('data-short')
  fireEvent.click(answer.getByRole('button', { name: 'Show more' }))
  expect(words).not.toHaveAttribute('data-short')
  expect(answer.getByRole('button', { name: 'Show less' })).toHaveAttribute('aria-expanded', 'true')
  // That is not a tap on the answer itself.
  expect(screen.queryByRole('dialog', { name: 'Replies' })).toBeNull()
})

it('says that a bot answered before the question was edited', async () => {
  const chat = await asked()
  chat.held.add('groups.messages.edit')
  chat.world.by('Jo', chat.where, 'edit', { messageId: 'Which?', text: 'Which one?' })
  await chat.settle()
  cleanup()
  await chat.open()
  expect(row('Green')).toHaveTextContent('Answered before the question was edited')
})
