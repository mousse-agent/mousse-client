import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { LONG_PRESS_MS } from '../../src/ui/components/MessageSelection'
import { forgetUnconfirmedSends, KeptText, loseChannel } from '../../src/ui/groups/ChannelChat'
import { closeTopLayer, resetBackLayers } from '../../src/ui/state/backLayers'
import { resetQuoteRegistry } from '../../src/ui/lib/composerQuotes'
import { idOf } from './groupWorld'
import { worldChat } from './worldChat'

/**
 * The replies to a message, on a server of the test's own. Inputs: messages of a person, of one's own, of a bot and of
 * somebody who left, with no reply, some, or more than fit on a page; replies that also stand in the channel; ones that
 * come live, are removed or not sent; a message that is removed or no longer kept; words in both boxes at once; a lost
 * channel, no connection and a refusal; every way to open and to close them.
 */
vi.mock('../../src/ui/groups/groupOutbox', () => import('./impatientOutbox'))

const shown = vi.fn()
const rect = (top: number, left = 20, width = 120, height = 20) => ({ top, left, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect
beforeEach(() => {
  Element.prototype.scrollIntoView = shown
  shown.mockClear()
  // jsdom lays nothing out: a selection sits on one line near the top of a tall timeline.
  Range.prototype.getClientRects = () => [rect(100)] as unknown as DOMRectList
  Range.prototype.getBoundingClientRect = () => rect(100)
  const box = Element.prototype.getBoundingClientRect
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) { return this.classList.contains('mg-chat__timeline') ? rect(0, 0, 400, 800) : box.call(this) })
})
afterEach(() => { cleanup(); window.getSelection()?.removeAllRanges(); vi.restoreAllMocks(); forgetUnconfirmedSends(); resetBackLayers(); vi.unstubAllGlobals(); localStorage.clear(); delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView })

type Chat = ReturnType<typeof worldChat>
const says = (chat: Chat, who: string, text: string, more: Omit<Parameters<Chat['world']['say']>[2], 'text'> = {}) => chat.world.say(who, chat.where, { text, messageId: text, ...more })
/** Sam asks "Which poster?" (`ask`) in #design of Atlas, after `m1`, and Lee and Sam answer. */
function asked({ replies = 2, most = 50 } = {}) {
  const chat = worldChat({ count: 1, most })
  says(chat, 'Sam', 'Which poster?', { messageId: 'ask' })
  for (let n = 1; n <= replies; n++) says(chat, n % 2 ? 'Lee' : 'Sam', `r${n}`, { parentId: 'ask' })
  return chat
}
const page = () => screen.getByRole('dialog', { name: 'Replies' })
const isOpen = () => !!screen.queryByRole('dialog', { name: 'Replies' })
const channel = () => screen.getByRole('list', { name: 'Messages', hidden: true })
const row = (within: HTMLElement, id: string) => within.querySelector<HTMLElement>(`[data-message-id="${id}"]`)!
const texts = (list: HTMLElement) => [...list.querySelectorAll('.mg-msg__text')].map(words => words.textContent)
const line = (id = 'ask') => within(row(channel(), id)).queryByRole('button', { name: /repl|not sent/, hidden: true })
const box = () => within(page()).getByRole('textbox') as HTMLTextAreaElement
const channelBox = () => document.querySelector<HTMLTextAreaElement>('.mg-chat__dock textarea')!
const type = (into: HTMLTextAreaElement, value: string) => fireEvent.change(into, { target: { value } })
const send = () => fireEvent.click(within(page()).getByRole('button', { name: 'Send' }))
const back = () => fireEvent.click(within(page()).getByRole('button', { name: 'Back' }))
const quoted = () => within(page()).queryAllByRole('listitem').filter(item => item.closest('[aria-label="Replying to"]')).map(item => item.textContent)
const sends = (chat: Chat) => chat.asked('groups.send').map(input => { const { text, parentId, alsoInChannel } = input as Record<string, unknown>; return { text, parentId, alsoInChannel } })
/** Opens the replies from the line under the message. */
async function open(chat: Chat) {
  if (!document.querySelector('.mg-messages')) await chat.open()
  fireEvent.click(line()!)
  await chat.settle()
}
function hold(target: Element) {
  vi.useFakeTimers()
  fireEvent.touchStart(target, { touches: [{ identifier: 0, clientX: 80, clientY: 80 }] })
  act(() => { vi.advanceTimersByTime(LONG_PRESS_MS + 10) })
  fireEvent.touchEnd(target, { touches: [], changedTouches: [{ identifier: 0 }] })
  fireEvent.click(target, { detail: 1 })
  vi.useRealTimers()
}
/** Picks `words` in a message, as Select text and the handles would, and replies with them. */
async function replyWith(within_: HTMLElement, words: string) {
  const walker = document.createTreeWalker(within_, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const at = node.textContent!.indexOf(words)
    if (at < 0) continue
    const range = document.createRange()
    range.setStart(node, at)
    range.setEnd(node, at + words.length)
    window.getSelection()!.removeAllRanges()
    window.getSelection()!.addRange(range)
    act(() => { document.dispatchEvent(new Event('selectionchange')) })
    break
  }
  fireEvent.click(await screen.findByRole('button', { name: 'Reply to the selected text', hidden: true }))
}

it('says under a message how many replies it has and how many are new, and opens them under it', async () => {
  const chat = asked()
  says(chat, 'Jo', 'mine')
  says(chat, 'Lee', 'a', { parentId: 'mine' })
  says(chat, 'Sam', 'b', { parentId: 'mine' })
  await chat.open()
  // Those to somebody else's message count as new only for who follows them.
  expect([line('ask'), line('mine'), line('id1')].map(one => one?.textContent)).toEqual([expect.stringMatching(/2 replies$/), expect.stringMatching(/2 replies2 new$/), undefined])
  // They are not among the channel's own messages.
  expect(texts(channel())).toEqual(['m1', 'Which poster?', 'mine'])
  await open(chat)
  expect(within(page()).getByText('#design')).toBeInTheDocument()
  expect(texts(page())).toEqual(['Which poster?', 'r1', 'r2'])
  expect(within(page()).getByRole('separator')).toHaveTextContent('2 replies')
})

it('says again who wrote the message after one with replies, only in the channel, and no more once they are gone', async () => {
  const chat = worldChat({ count: 4 }), named = (list: HTMLElement) => [...list.querySelectorAll('.mg-msg')].filter(one => one.querySelector('.mg-msg__name')).map(one => (one as HTMLElement).dataset.messageId)
  await chat.open()
  await chat.live()
  expect(named(channel())).toEqual(['id1'])
  await chat.does(() => { for (const text of ['r1', 'r2']) says(chat, 'Lee', text, { parentId: 'id2' }) })
  expect(named(channel())).toEqual(['id1', 'id3'])
  fireEvent.click(line('id2')!)
  await chat.settle()
  expect(named(page())).toEqual(['id2', 'r1'])
  for (const messageId of ['r1', 'r2']) await chat.does(() => chat.world.by('Lee', chat.where, 'remove', { messageId }))
  expect(named(channel())).toEqual(['id1'])
  // One's own reply on its way has a line there too.
  chat.held.add('groups.send')
  type(box(), 'Mine')
  send()
  await chat.settle()
  expect([line('id2')?.textContent, named(channel())]).toEqual([expect.stringMatching(/1 reply$/), ['id1', 'id3']])
})

it('says whom the box answers', async () => {
  const chat = asked()
  says(chat, 'Jo', 'mine')
  says(chat, 'Scout', 'from a bot')
  says(chat, 'Lee', 'from who leaves')
  says(chat, 'Sam', 'removed')
  for (const [parentId, n] of [['mine', 1], ['from a bot', 2], ['from who leaves', 3], ['removed', 4]] as const) says(chat, 'Sam', `x${n}`, { parentId })
  chat.world.by('Sam', chat.where, 'remove', { messageId: 'removed' })
  chat.group.members.splice(2)
  await chat.open()
  const label = async (id: string) => {
    fireEvent.click(line(id)!)
    await chat.settle()
    const said = box().placeholder
    back()
    return said
  }
  expect(await label('ask')).toBe('Reply to Sam')
  expect(await label('mine')).toBe('Add a reply')
  expect(await label('from a bot')).toBe('Reply to Scout')
  expect(await label('from who leaves')).toBe('Reply in #design')
  expect(await label('removed')).toBe('Reply in #design')
})

it.each(['with live updates', 'without them'])('sends a reply under its message, and to the channel too only when asked, for each one anew, %s', async updates => {
  const chat = asked()
  await chat.open()
  if (updates === 'with live updates') await chat.live()
  await open(chat)
  const also = () => within(page()).getByRole('checkbox', { name: 'Also in #design' })
  type(box(), 'Only here')
  send()
  await chat.settle()
  expect(texts(page())).toEqual(['Which poster?', 'r1', 'r2', 'Only here'])
  type(box(), 'In both')
  // The keyboard stays as the finger comes down on it.
  expect(fireEvent.pointerDown(also())).toBe(false)
  expect(fireEvent.mouseDown(also())).toBe(false)
  fireEvent.click(also())
  expect(also()).toBeChecked()
  send()
  await chat.settle()
  expect(also()).not.toBeChecked()
  expect(sends(chat)).toEqual([{ text: 'Only here', parentId: 'ask' }, { text: 'In both', parentId: 'ask', alsoInChannel: true }])
  expect(within(row(page(), 'r1').parentElement!).getAllByText('Also in #design')).toHaveLength(1)
  expect(texts(page())).toEqual(['Which poster?', 'r1', 'r2', 'Only here', 'In both'])
  expect(texts(channel())).toEqual(['m1', 'Which poster?', 'In both'])
  expect(line()).toHaveTextContent('4 replies')
})

it('counts one’s own reply at once, and says when one was not sent', async () => {
  const chat = asked()
  await open(chat)
  chat.held.add('groups.send')
  type(box(), 'On its way')
  send()
  await chat.settle()
  expect(line()).toHaveTextContent('3 replies')
  expect(within(page()).getByRole('separator')).toHaveTextContent('3 replies')
  await chat.waiting.shift()!.refuse('conflict')
  expect(line()).toHaveTextContent(/2 replies1 not sent$/)
  // It is tried again where it stands, and nowhere in the channel's own list.
  expect(texts(channel())).toEqual(['m1', 'Which poster?'])
  chat.held.clear()
  fireEvent.click(within(page()).getByRole('button', { name: 'Retry' }))
  await chat.settle()
  expect(line()).toHaveTextContent(/3 replies$/)
})

it('shows over a reply in the channel what it answers, and opens the replies there', async () => {
  const chat = asked()
  says(chat, 'Lee', 'Here too', { parentId: 'ask', alsoInChannel: true })
  await chat.open()
  const answers = () => within(row(channel(), 'Here too')).getByRole('button', { name: /In reply to/, hidden: true })
  expect(answers()).toHaveTextContent('SamWhich poster?')
  fireEvent.click(answers())
  await chat.settle()
  expect(shown).toHaveBeenCalledWith({ block: 'center' })
  expect(shown.mock.contexts.at(-1)).toBe(row(page(), 'Here too'))
  back()
  // What it answers may be gone.
  await chat.live()
  await chat.does(() => chat.world.by('Sam', chat.where, 'remove', { messageId: 'ask' }))
  expect(answers()).toHaveTextContent('A removed message')
  cleanup()
  await chat.does(() => chat.world.expire(chat.where, 2))
  await chat.open()
  expect(answers()).toHaveTextContent('An older message that is no longer kept')
  fireEvent.click(answers())
  await chat.settle()
  expect(within(page()).getByText('An older message that is no longer kept.')).toBeInTheDocument()
  expect(texts(page())).toEqual(['r1', 'r2', 'Here too'])
})

it('opens the replies with the box ready from Reply, and those a reply in the channel belongs to', async () => {
  const chat = asked()
  says(chat, 'Lee', 'Here too', { parentId: 'ask', alsoInChannel: true })
  await chat.open()
  const reply = async (id: string) => {
    hold(row(channel(), id).querySelector('.mg-msg__text')!)
    fireEvent.click(within(screen.getByRole('toolbar', { name: 'Message actions' })).getByRole('button', { name: 'Reply' }))
    await chat.settle()
  }
  await reply('id1')
  expect(texts(page())).toEqual(['m1'])
  expect(box()).toHaveFocus()
  // Nothing is quoted: it stands over the box.
  expect(quoted()).toEqual([])
  back()
  await reply('Here too')
  expect(texts(page())).toEqual(['Which poster?', 'r1', 'r2', 'Here too'])
  expect(box()).toHaveFocus()
  // Opened to read, the keyboard stays away.
  back()
  await open(chat)
  expect(box()).not.toHaveFocus()
  // A reply has no replies: held, it offers what else can be done.
  hold(row(page(), 'r1').querySelector('.mg-msg__text')!)
  const pill = screen.getByRole('toolbar', { name: 'Message actions' })
  expect(within(pill).queryByRole('button', { name: 'Reply' })).toBeNull()
  // Back leaves one thing at a time.
  act(() => { closeTopLayer() })
  expect([screen.queryByRole('toolbar', { name: 'Message actions' }), isOpen()]).toEqual([null, true])
  act(() => { closeTopLayer() })
  expect(isOpen()).toBe(false)
})

it('keeps what is written in each box', async () => {
  const chat = asked()
  says(chat, 'Sam', 'Another', { messageId: 'other' })
  says(chat, 'Lee', 'o1', { parentId: 'other' })
  await chat.open()
  type(channelBox(), 'For the channel')
  await open(chat)
  expect(box()).toHaveValue('')
  type(box(), 'For Sam')
  back()
  expect(channelBox()).toHaveValue('For the channel')
  fireEvent.click(line('other')!)
  await chat.settle()
  expect(box()).toHaveValue('')
  back()
  cleanup()
  await open(chat)
  expect([channelBox().value, box().value]).toEqual(['For the channel', 'For Sam'])
  send()
  await chat.settle()
  expect(sends(chat)).toEqual([{ text: 'For Sam', parentId: 'ask' }])
  expect([channelBox().value, box().value]).toEqual(['For the channel', ''])
})

it('shows replies as they come, and marks as read only what nothing lies over', async () => {
  const chat = asked()
  says(chat, 'Jo', 'I am in', { parentId: 'ask' })
  chat.world.by('Jo', chat.where, 'groups.messages.read', { parentId: 'ask', sequence: '5' })
  await chat.open()
  await chat.live()
  await chat.does(() => says(chat, 'Lee', 'r3', { parentId: 'ask' }))
  expect(line()).toHaveTextContent(/4 replies1 new$/)
  expect(chat.world.ask(chat.me, 'groups.channels.info', chat.place)).toMatchObject({ unreadReplies: 1 })
  await open(chat)
  expect(texts(page())).toEqual(['Which poster?', 'r1', 'r2', 'I am in', 'r3'])
  // What was new says so, also once it is read.
  expect(within(page()).getByText('1 new')).toBeInTheDocument()
  expect(line()).toHaveTextContent(/4 replies$/)
  await chat.does(() => { says(chat, 'Sam', 'r4', { parentId: 'ask' }); says(chat, 'Sam', 'In the channel') })
  expect(texts(page()).at(-1)).toBe('r4')
  expect(within(page()).getByText('1 new')).toBeInTheDocument()
  expect(chat.world.ask(chat.me, 'groups.channels.info', chat.place)).toMatchObject({ unreadReplies: 0, unread: 1 })
  expect(chat.asked('groups.messages.read')).toEqual([expect.objectContaining({ parentId: 'ask' })])
  back()
  await chat.settle()
  expect(chat.world.ask(chat.me, 'groups.channels.info', chat.place)).toMatchObject({ unread: 0 })
  // Read there, they are here at once the next time.
  const reads = chat.asked('groups.open').length
  await open(chat)
  expect([texts(page()).at(-1), chat.asked('groups.open').length]).toEqual(['r4', reads])
})

it('draws the line of what is new also in the channel, until it is opened again', async () => {
  const chat = asked({ replies: 0 })
  await chat.open()
  cleanup()
  await chat.say(5, 6)
  says(chat, 'Jo', 'mine')
  await chat.open()
  await chat.live()
  const fresh = () => within(channel()).queryByText(/^\d* ?new$/i)
  expect(fresh()).toHaveTextContent('2 new')
  expect(fresh()!.closest('li')!.nextElementSibling).toBe(row(channel(), 'id5'))
  // What comes while somebody looks is not new.
  await chat.say(7)
  expect(fresh()).toHaveTextContent('2 new')
  // What came while they were in another app is.
  const page = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  fireEvent(document, new Event('visibilitychange'))
  await chat.say(8)
  page.mockReturnValue('visible')
  fireEvent(document, new Event('visibilitychange'))
  await chat.settle()
  expect(fresh()).toHaveTextContent('1 new')
  expect(fresh()!.closest('li')!.nextElementSibling).toBe(row(channel(), 'id8'))
  // The list can open right at the line: who wrote the first new message is said again.
  expect(row(channel(), 'id8').querySelector('.mg-msg__by')).toHaveTextContent('Sam')
  page.mockRestore()
  cleanup()
  await chat.open()
  expect(fresh()).toBeNull()
})

it('gives no number of what is new when some of it is on an earlier page', async () => {
  const chat = asked({ most: 3 })
  await chat.open()
  cleanup()
  await chat.say(5, 6, 7, 8)
  await chat.open()
  expect(within(channel()).getByText('New')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Load earlier messages' }))
  await chat.settle()
  expect(within(channel()).getByText('4 new')).toBeInTheDocument()
})

it('says over the box that there are new replies to messages out of sight, and opens the newest', async () => {
  const seen = new Set<string>()
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private told: (changes: { target: Element; isIntersecting: boolean }[]) => void) {}
    observe(target: HTMLElement) { this.told([{ target, isIntersecting: seen.has(target.dataset.messageId!) }]) }
    disconnect() {}
  })
  const chat = worldChat({ count: 0, most: 3 })
  for (const id of ['old', 'high', 'low']) says(chat, 'Jo', id)
  await chat.say(1)
  seen.add('low')
  for (const [parentId, text] of [['low', 'l1'], ['high', 'h1'], ['high', 'h2']] as const) says(chat, 'Sam', text, { parentId })
  await chat.open()
  await chat.live()
  const said = () => screen.queryByRole('button', { name: /new repl/i, hidden: true })?.textContent
  expect(said()).toBe('2 new replies')
  // Of a message that is not read here nobody knows how many.
  await chat.does(() => chat.world.by('Jo', chat.where, 'groups.messages.read', { parentId: 'high', sequence: '7' }))
  expect(said()).toBeUndefined()
  cleanup()
  says(chat, 'Sam', 'o1', { parentId: 'old' })
  await chat.open()
  expect(said()).toBe('New replies')
  fireEvent.click(screen.getByRole('button', { name: 'New replies' }))
  await chat.settle()
  expect(texts(page())).toEqual(['old', 'o1'])
  // The message itself is out of sight there: one line says which it is, and leads back to it.
  expect(within(page()).getByRole('button', { name: 'Go to the message' })).toHaveTextContent('Youold')
  // It glides there, or is there at once for somebody who asked their phone for less motion.
  const ways: unknown[] = []
  page().querySelector('.mg-chat__timeline')!.scrollTo = ((to: ScrollToOptions) => { ways.push(to) }) as typeof Element.prototype.scrollTo
  const lead = () => fireEvent.click(within(page()).getByRole('button', { name: 'Go to the message' }))
  lead()
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduced-motion'), addEventListener() {}, removeEventListener() {} }))
  lead()
  expect(ways).toEqual([{ top: 0, behavior: 'smooth' }, { top: 0, behavior: 'auto' }])
  await chat.settle()
  expect(screen.queryByRole('button', { name: 'New replies', hidden: true })).toBeNull()
})

it('goes to the newest from further up, in the channel beside what tells of new replies, and in the replies', async () => {
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private told: (changes: { target: Element; isIntersecting: boolean }[]) => void) {}
    observe(target: Element) { this.told([{ target, isIntersecting: false }]) }
    disconnect() {}
  })
  const chat = worldChat({ count: 1 })
  says(chat, 'Jo', 'ask')
  for (const text of ['r1', 'r2']) says(chat, 'Sam', text, { parentId: 'ask' })
  await chat.open()
  await chat.live()
  const over = (page: ParentNode) => [...page.querySelectorAll('.mg-chat__float > button:not([inert])')].map(button => button.getAttribute('aria-label') ?? button.textContent)
  /** The person scrolls to the end and then up. */
  const scrollUp = (page: ParentNode) => {
    const timeline = page.querySelector<HTMLElement>('.mg-chat__timeline')!
    Object.defineProperty(timeline, 'scrollHeight', { configurable: true, value: 900 })
    Object.defineProperty(timeline, 'clientHeight', { configurable: true, value: 300 })
    for (const top of [600, 200]) { timeline.scrollTop = top; fireEvent.scroll(timeline) }
    return timeline
  }
  expect(over(document)).toEqual(['2 new replies'])
  const timeline = scrollUp(document)
  expect(over(document)).toEqual(['2 new replies', 'Go to latest'])
  fireEvent.click(screen.getByRole('button', { name: 'Go to latest' }))
  expect(timeline.scrollTop).toBe(900)
  expect(over(document)).toEqual(['2 new replies'])
  await open(chat)
  expect(over(page())).toEqual([])
  const replies = scrollUp(page())
  expect(over(page())).toEqual(['Go to latest'])
  fireEvent.click(within(page()).getByRole('button', { name: 'Go to latest' }))
  expect(replies.scrollTop).toBe(900)
  expect(over(page())).toEqual([])
})

it('takes a removed reply away, and keeps the replies to a removed message', async () => {
  const chat = asked()
  await open(chat)
  await chat.live()
  await chat.does(() => chat.world.by('Lee', chat.where, 'remove', { messageId: 'r1' }))
  expect(texts(page())).toEqual(['Which poster?', 'r2'])
  expect(line()).toHaveTextContent(/1 reply$/)
  await chat.does(() => chat.world.by('Sam', chat.where, 'remove', { messageId: 'ask' }))
  expect(within(row(page(), 'ask')).getByText('Message removed')).toBeInTheDocument()
  expect(texts(page())).toEqual(['r2'])
  expect(within(row(channel(), 'ask')).getByText('Message removed')).toBeInTheDocument()
  expect(line()).toHaveTextContent(/1 reply$/)
})

it('reads older replies in under the message, and finds one that is further up', async () => {
  const chat = asked({ replies: 9, most: 3 })
  says(chat, 'Lee', 'Here too', { parentId: 'ask', alsoInChannel: true, messageId: 'here' })
  await open(chat)
  expect(texts(page())).toEqual(['Which poster?', 'r8', 'r9', 'Here too'])
  fireEvent.click(within(page()).getByRole('button', { name: 'Load earlier messages' }))
  await chat.settle()
  expect(texts(page())).toEqual(['Which poster?', 'r5', 'r6', 'r7', 'r8', 'r9', 'Here too'])
  expect(within(page()).getAllByRole('separator')[0]).toHaveTextContent('10 replies')
  back()
  for (let n = 10; n <= 14; n++) says(chat, 'Lee', `r${n}`, { parentId: 'ask' })
  cleanup()
  shown.mockClear()
  await chat.open()
  fireEvent.click(within(row(channel(), 'here')).getByRole('button', { name: /In reply to/, hidden: true }))
  await waitFor(() => expect(shown.mock.contexts.at(-1)).toBe(row(page(), 'here')))
})

it('says why the replies can’t be read, tries again, and keeps what is written', async () => {
  const chat = asked()
  await chat.open()
  chat.held.add('groups.open')
  await open(chat)
  type(box(), 'Meanwhile')
  // The message is known already, and that its replies come.
  expect(texts(page())).toEqual(['Which poster?'])
  expect(within(page()).getByText('Loading replies…')).toBeInTheDocument()
  await chat.waiting.shift()!.refuse('offline')
  expect(within(page()).getByRole('alert')).toHaveTextContent('Couldn’t load the replies · Retry')
  fireEvent.click(within(page()).getByRole('button', { name: 'Retry' }))
  await chat.settle()
  expect(within(page()).queryByRole('alert')).toBeNull()
  await chat.waiting.shift()!.refuse('gone')
  expect(within(page()).getByRole('alert')).toHaveTextContent('These replies are no longer kept.')
  expect(within(page()).queryByRole('button', { name: 'Retry' })).toBeNull()
  expect(box()).toHaveValue('Meanwhile')
})

it('closes the replies of a channel that is lost, and offers what was written in all its boxes', async () => {
  const chat = asked(), { groupId, channelId } = chat.place
  await chat.open()
  type(channelBox(), 'For the channel')
  await open(chat)
  type(box(), 'For Sam')
  act(() => loseChannel(groupId, channelId))
  await chat.settle()
  expect(isOpen()).toBe(false)
  expect(screen.getByRole('textbox', { name: 'What you wrote' })).toHaveValue('For the channel\n\nFor Sam')
  fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
  cleanup()
  render(<KeptText groupId={groupId} channelId={channelId} />)
  expect(screen.queryByRole('textbox')).toBeNull()
})

it('has no box where only admins post', async () => {
  const chat = asked()
  chat.world.channel(chat.place.groupId, chat.place.channelId).adminsOnly = true
  chat.group.members[0]!.role = 'member'
  await open(chat)
  expect(within(page()).getByText('Only admins can post in this channel.')).toBeInTheDocument()
  expect(within(page()).queryByRole('textbox')).toBeNull()
})

it('quotes words picked in a message over the box of its replies, with who wrote them', async () => {
  resetQuoteRegistry()
  const chat = asked()
  await chat.open()
  await replyWith(row(channel(), 'ask'), 'poster')
  await chat.settle()
  expect(quoted()).toEqual(['Sam: poster'])
  expect(box()).toHaveValue('')
  expect(box()).toHaveFocus()
  type(box(), 'This one')
  // Kept with the draft.
  back()
  cleanup()
  await open(chat)
  expect([quoted(), box().value]).toEqual([['Sam: poster'], 'This one'])
  send()
  await chat.settle()
  expect(sends(chat)).toEqual([{ text: '> Sam: poster\n\nThis one', parentId: 'ask' }])
  expect([quoted(), box().value]).toEqual([[], ''])
  // The phone keeps no words of a Group beside its messages.
  expect(localStorage.getItem('mousse.composerQuotes')).toBeNull()
  // Among the replies too, into the same box, and one tap lets go of it.
  await replyWith(row(page(), 'r1'), 'r1')
  await waitFor(() => expect(quoted()).toEqual(['Lee: r1']))
  type(box(), 'For all')
  fireEvent.click(within(page()).getByRole('button', { name: 'Remove quote' }))
  send()
  await chat.settle()
  expect(sends(chat).at(-1)).toEqual({ text: 'For all', parentId: 'ask' })
})

it('takes picked words into the box once: when posting comes back, it has the draft as edited', async () => {
  const chat = asked()
  chat.group.members[0]!.role = 'member'
  const view = await chat.open(), channelInfo = chat.world.ask(chat.me, 'groups.channels.info', chat.place) as never
  await replyWith(row(channel(), 'ask'), 'poster')
  await chat.settle()
  fireEvent.click(within(page()).getByRole('button', { name: 'Remove quote' }))
  type(box(), 'Edited instead')
  await view.shows({ channel: { ...channelInfo as object, adminsOnly: true } as never })
  expect(within(page()).queryByRole('textbox')).toBeNull()
  await view.shows()
  expect([quoted(), box().value]).toEqual([[], 'Edited instead'])
})

it('counts a quote toward the length of a reply, and says so before Send', async () => {
  const chat = worldChat(), words = 'x'.repeat(16 * 1024 - 4)
  says(chat, 'Sam', words, { messageId: 'long' })
  await chat.open()
  await replyWith(row(channel(), 'long'), words)
  expect(await within(page()).findByText('Shorten your message to send it.')).toBeInTheDocument()
})

it('still mentions a picked bot when words are quoted after it', async () => {
  const chat = asked()
  await open(chat)
  type(box(), '@Sc')
  fireEvent.click(await within(page()).findByRole('option'))
  await waitFor(() => expect(box().value).toMatch(/^@Scout/))
  await replyWith(row(page(), 'r1'), 'r1')
  await waitFor(() => expect(quoted()).toEqual(['Lee: r1']))
  // Also in a box that opens anew with the draft.
  cleanup()
  await open(chat)
  send()
  await chat.settle()
  expect(chat.asked('groups.send')).toEqual([expect.objectContaining({ text: '> Lee: r1\n\n@Scout', mentions: [idOf('bot Scout')], parentId: 'ask' })])
})

it('keeps a quoted reply in sight as the keyboard comes up and the box grows', async () => {
  const resized: (() => void)[] = []
  vi.stubGlobal('ResizeObserver', class { constructor(callback: () => void) { resized.push(callback) } observe() {} disconnect() {} })
  const chat = asked()
  await open(chat)
  // The person scrolled up to it: the list is not following the newest.
  const timeline = page().querySelector<HTMLElement>('.mg-chat__timeline')!
  Object.defineProperty(timeline, 'scrollHeight', { configurable: true, value: 900 })
  Object.defineProperty(timeline, 'clientHeight', { configurable: true, value: 300 })
  timeline.scrollTop = 600
  fireEvent.scroll(timeline)
  timeline.scrollTop = 0
  fireEvent.scroll(timeline)
  await replyWith(row(page(), 'r1'), 'r1')
  shown.mockClear()
  act(() => { for (const tell of resized) tell() })
  expect(shown).toHaveBeenCalledWith({ block: 'nearest' })
  expect(shown.mock.contexts[0]).toBe(row(page(), 'r1'))
})
