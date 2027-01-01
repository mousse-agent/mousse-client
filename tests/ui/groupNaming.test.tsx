import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { Composer, type ComposerNames } from '../../src/ui/components/Composer'
import { forgetUnconfirmedSends } from '../../src/ui/groups/ChannelChat'
import { resetBackLayers } from '../../src/ui/state/backLayers'
import { atlas, design } from './atlas'
import { idOf } from './groupWorld'
import { pick } from './held'
import { worldChat } from './worldChat'

/**
 * Naming people, bots and everyone in a channel, on a server of the test's own. Inputs: names picked, typed letter by
 * letter, put in whole by the keyboard, composed, and pasted; two people with one name; somebody who can't read the
 * channel; a message that comes while the list is open; the boxes of the channel, of replies and of a change; messages
 * that name this person, somebody else and everyone, one's own among them.
 */
beforeEach(() => { Element.prototype.scrollIntoView = () => {} })
afterEach(() => { cleanup(); forgetUnconfirmedSends(); resetBackLayers(); localStorage.clear(); delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView })

type Chat = ReturnType<typeof worldChat>
const says = (chat: Chat, who: string, text: string, more: Omit<Parameters<Chat['world']['say']>[2], 'text'> = {}) => chat.world.say(who, chat.where, { text, messageId: text, ...more })
const row = (id: string) => document.querySelector<HTMLElement>(`[data-message-id="${id}"]`)!
const box = () => screen.getAllByRole('textbox').at(-1) as HTMLTextAreaElement
const put = (value: string, caret = value.length) => fireEvent.change(box(), { target: { value, selectionStart: caret, selectionEnd: caret } })
/** Letter by letter, as somebody types it after what is there. */
const type = (words: string) => { for (const letter of words) put(box().value + letter) }
const rows = () => screen.queryAllByRole('option').map(option => option.getAttribute('aria-label')!.replace(/^Tag /, ''))
const choose = (name: string) => fireEvent.click(screen.getByRole('option', { name: new RegExp(`^Tag ${name}`) }))
const send = () => fireEvent.click(screen.getAllByRole('button', { name: 'Send' }).at(-1)!)
/** What the box marks as names. */
const marked = () => [...document.querySelectorAll('.m-composer__marks > mark.is-name')].map(mark => mark.lastChild!.textContent)
const LEE = idOf('Lee'), SAM = idOf('Sam'), SCOUT = idOf('bot Scout')
/** Whom each message sent names. */
const named = (chat: Chat) => chat.asked('groups.send').map(input => { const { text, mentions, people, everyone } = input as Record<string, unknown>; return { text, mentions, people, everyone } })

it('lists people and bots together, who wrote last first, then everyone, and never oneself', async () => {
  const chat = worldChat()
  says(chat, 'Lee', 'first')
  says(chat, 'Jo', 'mine')
  await chat.open()
  await chat.live()
  type('Hi @')
  expect(rows()).toEqual(['Lee', 'Sam', 'Scout, Your bot', 'channel, Everyone in #design, 3 people'])
  // A message that comes meanwhile moves no row, and the next list has who wrote it first.
  await chat.does(() => says(chat, 'Scout', 'second'))
  expect(rows()[0]).toBe('Lee')
  type('s')
  expect(rows()).toEqual(['Sam', 'Scout, Your bot'])
  choose('Sam')
  type('and @')
  expect(rows()).toEqual(['Scout, Your bot', 'Lee', 'Sam', 'channel, Everyone in #design, 3 people'])
})

it('lists only who reads the channel, and tells two of one name apart', async () => {
  const chat = worldChat()
  chat.group.members.push({ memberId: 'aaaaaa11', name: 'Sam', role: 'member' }, { memberId: 'cccccc33', name: 'Mina', role: 'member' })
  await chat.open({ channel: { ...design(atlas()), channelId: chat.channel.channelId, memberIds: [chat.me, SAM, 'aaaaaa11'], botIds: [] } })
  type('@')
  expect(rows()).toEqual([`Sam, ${SAM.slice(0, 6)}`, 'Sam, aaaaaa', expect.stringMatching(/^channel/)])
  // Nobody can say which of the two a typed name is.
  type('Sam hello')
  send()
  await chat.settle()
  expect(named(chat)).toEqual([{ text: '@Sam hello', mentions: [] }])
})

it('ends no line of the marks between a face and its name, where the text box has none', async () => {
  const chat = worldChat()
  await chat.open()
  type('@le')
  choose('Lee')
  const [mark] = document.querySelectorAll('.m-composer__marks > mark.is-name'), [head, before, face, after] = mark!.firstChild!.childNodes
  expect([head!.textContent, before!.textContent, after!.textContent]).toEqual(['@', '\u2060', '\u2060'])
  expect(face).toBeInstanceOf(HTMLElement)
})

it('sends whom one picked by ID, marks them in the box, and names nobody by a changed name', async () => {
  const chat = worldChat()
  await chat.open()
  type('@le')
  choose('Lee')
  type('ask @sc')
  choose('Scout')
  type('and tell @ch')
  choose('channel')
  expect([box().value, marked()]).toEqual(['@Lee ask @Scout and tell @channel ', ['Lee', 'Scout', 'channel']])
  chat.held.add('groups.send')
  send()
  // They show as names from the moment it is sent.
  expect([...document.querySelectorAll('.mg-tag')].map(chip => chip.textContent)).toEqual(['L@Lee', '@Scout', '@channel'])
  await chat.waiting.shift()!.answer()
  chat.held.clear()
  expect(named(chat)).toEqual([{ text: '@Lee ask @Scout and tell @channel', mentions: [SCOUT], people: [LEE], everyone: 'channel' }])
  // One's own message is not for oneself, whomever it names.
  const mine = document.querySelector('.mg-msg.is-own')!
  expect([mine.classList.contains('is-for-me'), [...mine.querySelectorAll('.mg-tag')].map(chip => chip.textContent)]).toEqual([false, ['L@Lee', '@Scout', '@channel']])
  type('@le')
  choose('Lee')
  put('@Leo ')
  expect(marked()).toEqual([])
  send()
  await chat.settle()
  expect(named(chat)[1]).toEqual({ text: '@Leo', mentions: [] })
})

it('names a person or a bot whose whole name is typed, in its own letters', async () => {
  const chat = worldChat()
  await chat.open()
  type('@lee, @sam')
  box().setSelectionRange(3, 3)
  type(' @scout ')
  expect([box().value, marked()]).toEqual(['@Lee, @Sam @Scout ', ['Lee', 'Sam', 'Scout']])
  send()
  await chat.settle()
  expect(named(chat)).toEqual([{ text: '@Lee, @Sam @Scout', mentions: [SCOUT], people: [LEE, SAM] }])
  // A pasted name is a word.
  put('@Lee look')
  send()
  await chat.settle()
  expect([marked(), named(chat)[1]]).toEqual([[], { text: '@Lee look', mentions: [] }])
})

it('keeps the caret where it was as a name gets its own letters', async () => {
  const chat = worldChat()
  await chat.open()
  put('Hi  are you there?')
  box().focus()
  for (const [value, at] of [['Hi @ are you there?', 4], ['Hi @lee are you there?', 7], ['Hi @lee, are you there?', 8]] as const) fireEvent.change(box(), { target: { value, selectionStart: at, selectionEnd: at } })
  expect([box().value, box().selectionStart, marked()]).toEqual(['Hi @Lee, are you there?', 8, ['Lee']])
})

it('waits with a typed name until the keyboard has composed it', async () => {
  const chat = worldChat()
  await chat.open()
  put('@')
  fireEvent.compositionStart(box())
  type('lee')
  // The keyboard puts in its suggestion with the space, and only then says that it is done.
  put('@lee ')
  expect([box().value, marked()]).toEqual(['@lee ', []])
  fireEvent.compositionEnd(box())
  expect([box().value, marked()]).toEqual(['@Lee ', ['Lee']])
})

it('takes a whole name for a pick when it is sent with the list still open', async () => {
  const chat = worldChat()
  await chat.open()
  type('Thanks @lee')
  send()
  await chat.settle()
  expect(named(chat)).toEqual([{ text: 'Thanks @Lee', mentions: [], people: [LEE] }])
  // A bot too, but nobody once the list was closed.
  type('Thanks @scout')
  send()
  await chat.settle()
  type('Thanks @lee')
  fireEvent.keyDown(box(), { key: 'Escape' })
  send()
  await chat.settle()
  expect(named(chat).slice(1)).toEqual([{ text: 'Thanks @Scout', mentions: [SCOUT] }, { text: 'Thanks @lee', mentions: [] }])
})

it('goes on through a second word, and does not name again who is named', async () => {
  const chat = worldChat()
  chat.group.members.push({ memberId: 'an', name: 'Ann', role: 'member' }, { memberId: 'annlee', name: 'Ann Lee', role: 'member' })
  await chat.open()
  type('@ann')
  expect(rows()).toEqual(['Ann', 'Ann Lee', expect.stringMatching(/^channel/)])
  choose('Ann,?$')
  // The space after a name is not the beginning of another one's.
  expect([box().value, rows()]).toEqual(['@Ann ', []])
  put('')
  put('Hi @ann l')
  expect(rows()).toEqual(['Ann Lee'])
  choose('Ann Lee')
  type('hello')
  send()
  await chat.settle()
  expect(named(chat)).toEqual([{ text: 'Hi @Ann Lee hello', mentions: [], people: ['annlee'] }])
})

it('calls everyone only in the channel’s own box', async () => {
  const chat = worldChat()
  says(chat, 'Sam', 'Which one?', { messageId: 'ask' })
  says(chat, 'Lee', 'r1', { parentId: 'ask' })
  says(chat, 'Jo', 'mine')
  await chat.open()
  pick(row('mine'), 'Edit')
  put('')
  type('@')
  expect(rows()).toEqual(['Sam', 'Lee', 'Scout, Your bot'])
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  fireEvent.click(within(row('ask')).getByRole('button', { name: /1 reply/ }))
  await chat.settle()
  type('@')
  expect(rows()).toEqual(['Lee', 'Sam', 'Scout, Your bot'])
  type('channel for all')
  send()
  await chat.settle()
  expect(named(chat)).toEqual([{ text: '@channel for all', mentions: [] }])
})

it('says that nobody is told of an edit that names somebody, and keeps whom the words still name', async () => {
  const chat = worldChat()
  says(chat, 'Jo', '@Sam and @here', { messageId: 'mine', people: [SAM], everyone: 'here' })
  await chat.open()
  pick(row('mine'), 'Edit')
  expect(marked()).toEqual(['Sam', 'here'])
  const told = () => screen.queryByText('Nobody is told about an edit. To tell them, write a new message.')
  expect(told()).toBeNull()
  put('@here', 0)
  expect([marked(), told()]).toEqual([['here'], null])
  type(' and @lee ')
  expect([box().value, !!told()]).toEqual(['@here and @Lee ', true])
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await chat.settle()
  expect(chat.asked('groups.messages.edit')).toMatchObject([{ text: '@here and @Lee', mentions: [], people: [LEE], everyone: 'here' }])
  // Nobody who was named before stands after the words now.
  expect([...row('mine').querySelectorAll('.mg-tag')].map(chip => chip.textContent)).toEqual(['@here', 'L@Lee'])
})

it('keeps whom an edit names when its message is removed meanwhile', async () => {
  const chat = worldChat({ count: 1 })
  says(chat, 'Jo', '@Sam look', { messageId: 'mine', people: [SAM] })
  await chat.open()
  await chat.live()
  pick(row('mine'), 'Edit')
  type(' and @lee ')
  await chat.does(() => chat.world.by('Jo', chat.where, 'remove', { messageId: 'mine' }))
  fireEvent.click(screen.getByRole('button', { name: 'Write it again' }))
  send()
  await chat.settle()
  expect(named(chat)).toEqual([{ text: '@Sam look and @Lee', mentions: [], people: [SAM, LEE] }])
})

it('names the same people when a removed message is written again', async () => {
  const chat = worldChat({ count: 1 })
  says(chat, 'Jo', '@Lee and @channel', { messageId: 'mine', people: [LEE], everyone: 'channel' })
  await chat.open()
  pick(row('mine'), 'Delete for everyone')
  await chat.settle()
  fireEvent.click(screen.getByRole('button', { name: 'Write it again' }))
  await chat.settle()
  expect(marked()).toEqual(['Lee', 'channel'])
  send()
  await chat.settle()
  expect(named(chat)).toEqual([{ text: '@Lee and @channel', mentions: [], people: [LEE], everyone: 'channel' }])
})

it('makes a message that names this person stand out, and says "@You" in it', async () => {
  const chat = worldChat({ count: 1 })
  says(chat, 'Sam', '@Jo look', { messageId: 'me', people: [chat.me] })
  says(chat, 'Sam', '@Lee look', { messageId: 'lee', people: [LEE] })
  says(chat, 'Lee', '@channel look', { messageId: 'all', everyone: 'channel' })
  says(chat, 'Scout', '@here look', { messageId: 'here', everyone: 'here' })
  await chat.open()
  expect([...document.querySelectorAll<HTMLElement>('.mg-msg.is-for-me')].map(one => one.dataset.messageId)).toEqual(['me', 'all', 'here'])
  const chip = row('me').querySelector('.mg-tag')!
  // Copied and read out, it is the name that was written.
  expect([chip.querySelector('.mg-tag__at')!.textContent, chip.querySelector('[aria-hidden]')!.textContent]).toEqual(['@Jo', '@You'])
  expect(row('here').querySelector('.mg-tag.is-everyone')).toHaveTextContent('@here')
})

it('names whoever was added where it was asked for, also under a quote', () => {
  const asked: { start: number; words: string }[] = []
  const names: ComposerNames = { all: () => [], look: () => ({}), toAdd: [{ id: 'm1', name: 'Pip', adds: at => { asked.push(at) } }] }
  const sent: string[] = [], named: string[] = []
  const element = (more?: Partial<ComposerNames>) => (
    <Composer active={false} placeholder="Message" initialText={'> Sam: ask @all\n\n'} onStop={() => {}} onSend={words => { sent.push(words); return true }}
      names={{ ...names, ...more }} botPicks={{ onChange: () => {} }} />
  )
  const view = render(element())
  type('@pi')
  fireEvent.click(screen.getByRole('option', { name: 'Add Pip' }))
  expect([asked, box().value]).toEqual([[{ start: 0, words: '@pi' }], '@pi'])
  view.rerender(element({ arrived: { id: 'pip', name: 'Pip', ...asked[0]!, named: () => { named.push('pip') } } }))
  expect([box().value.trim(), marked(), named]).toEqual(['@Pip', ['Pip'], ['pip']])
  send()
  expect(sent.map(words => words.trim())).toEqual(['> Sam: ask @all\n\n@Pip'])
})
