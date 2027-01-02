import { act, cleanup, fireEvent, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { forgetUnconfirmedSends, loseChannel } from '../../src/ui/groups/ChannelChat'
import { boxFiles } from '../../src/ui/groups/groupUploads'
import { closeTopLayer, resetBackLayers } from '../../src/ui/state/backLayers'
import { currentToasts, dismissToast } from '../../src/ui/toast/toastStore'
import { bytesToBase64 } from '../../src/connection/speech'
import { idOf } from './groupWorld'
import { drawer, pick } from './held'
import { worldChat } from './worldChat'

/**
 * Changing and removing messages of a channel, on a server of the test's own. Inputs: messages of one's own, of others and
 * of one's bot, with and without files, replies and names; as owner and as member; an answer that is late, refused, or
 * says that another device was faster; words in the box for a new message meanwhile; and a chat closed before the answer.
 */
beforeEach(() => { Element.prototype.scrollIntoView = () => {} })
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers(); forgetUnconfirmedSends(); resetBackLayers(); dismissToast(); localStorage.clear(); delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView; delete document.documentElement.dataset.keyboard })

type Chat = ReturnType<typeof worldChat>
const says = (chat: Chat, who: string, text: string, more: Omit<Parameters<Chat['world']['say']>[2], 'text'> = {}) => chat.world.say(who, chat.where, { text, messageId: text, ...more })
const list = (name = 'Messages') => screen.getByRole('list', { name, hidden: true })
const row = (id: string, name?: string) => list(name).querySelector<HTMLElement>(`[data-message-id="${id}"]`)!
const texts = (name?: string) => [...list(name).querySelectorAll('.mg-msg__text')].map(words => words.textContent)
const editor = () => screen.queryByRole('textbox', { name: 'Edit message' }) as HTMLTextAreaElement | null
const box = () => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')!
const type = (into: HTMLTextAreaElement, value: string) => fireEvent.change(into, { target: { value } })
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save' }))
const clock = (id: string) => within(row(id)).queryByRole('img', { name: /Sending|Others can still see it/, hidden: true })?.getAttribute('aria-label')
const edits = (chat: Chat) => chat.asked('groups.messages.edit').map(input => (input as { text: string }).text)
const words = (chat: Chat, id: string) => { const one = chat.channel.messages.find(message => message.messageId === id)!; return one.removed ? undefined : one.text }
const said = () => currentToasts().map(toast => toast.message)
const wait = (ms: number) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)) })
async function chatWith(...own: string[]) {
  const chat = worldChat({ count: 1 })
  for (const text of own) says(chat, 'Jo', text)
  await chat.open()
  await chat.live()
  return chat
}

it('offers to change what one wrote, and to remove that and what one may as an owner', async () => {
  const chat = worldChat({ count: 1 })
  says(chat, 'Jo', 'mine')
  says(chat, 'Scout', 'bot')
  const { shows } = await chat.open()
  const offers = (id: string) => { const all = drawer(row(id)); act(() => { closeTopLayer() }); return all.filter(one => /Edit|Delete/.test(one)) }
  expect([offers('mine'), offers('id1'), offers('bot')]).toEqual([['Edit', 'Delete for everyone'], ['Delete for everyone'], ['Delete for everyone']])
  // It is the last of all, away from what is done often.
  expect(drawer(row('mine')).at(-1)).toBe('Delete for everyone')
  act(() => { closeTopLayer() })
  chat.group.members.find(member => member.memberId === chat.me)!.role = 'member'
  const theirs = chat.group.bots[0]!.ownerMemberId === chat.me
  await shows()
  expect([offers('mine'), offers('id1'), offers('bot')]).toEqual([['Edit', 'Delete for everyone'], [], theirs ? ['Delete for everyone'] : []])
})

it('warns of a key written into a message too', async () => {
  const chat = await chatWith('First')
  pick(row('First'), 'Edit')
  type(editor()!, `First sk-${'A'.repeat(48)}`)
  expect(within(screen.getByTestId('key-hint')).getAllByRole('button').map(button => button.textContent)).toEqual(['Remove it', 'Save as is'])
  fireEvent.click(screen.getByRole('button', { name: 'Remove it' }))
  expect(editor()!.value).toBe('First ')
  expect(edits(chat)).toEqual([])
})

it('puts the words of a message in the box, shows the new ones at once, and gives the box back', async () => {
  const chat = await chatWith('First')
  type(box(), 'A new message')
  pick(row('First'), 'Edit')
  expect(editor()!.value).toBe('First')
  expect(document.activeElement).toBe(editor())
  expect(box().closest('[aria-hidden="true"]')).not.toBeNull()
  chat.held.add('groups.messages.edit')
  type(editor()!, 'Second')
  document.documentElement.dataset.keyboard = 'open'
  save()
  await chat.settle()
  expect([texts(), clock('First'), editor(), box().value]).toEqual([['m1', 'Second (edited)'], 'Sending', null, 'A new message'])
  // The keyboard that was up stays for it.
  expect(document.activeElement).toBe(box())
  expect(box().closest('[aria-hidden="true"]')).toBeNull()
  await chat.waiting[0]!.answer()
  expect([texts(), clock('First'), words(chat, 'First')]).toEqual([['m1', 'Second (edited)'], undefined, 'Second'])
})

it('asks nothing for words that stayed the same, and none at all where a message has no file', async () => {
  const chat = await chatWith('First')
  pick(row('First'), 'Edit')
  save()
  expect(editor()).toBeNull()
  pick(row('First'), 'Edit')
  type(editor()!, '')
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  await chat.settle()
  expect([editor(), texts(), edits(chat)]).toEqual([null, ['m1', 'First'], []])
})

it('keeps words that are too long in the box, and says so', async () => {
  const chat = await chatWith('First'), long = 'x'.repeat(17_000)
  pick(row('First'), 'Edit')
  type(editor()!, long)
  expect(screen.getByText('Shorten your message to save it.')).toBeInTheDocument()
  save()
  await chat.settle()
  expect([editor()!.value.length, edits(chat)]).toEqual([long.length, []])
})

it('goes back one step at a time: out of the change, then out of the replies', async () => {
  const chat = worldChat({ count: 1 })
  says(chat, 'Jo', 'A reply', { parentId: 'id1' })
  await chat.open()
  fireEvent.click(within(row('id1')).getByRole('button', { name: /1 reply/ }))
  await chat.settle()
  pick(row('A reply', 'Replies'), 'Edit')
  type(editor()!, 'Not this')
  act(() => { closeTopLayer() })
  expect([editor(), texts('Replies')]).toEqual([null, ['m1', 'A reply']])
  act(() => { closeTopLayer() })
  expect(screen.queryByRole('dialog', { name: 'Replies' })).toBeNull()
  expect(edits(chat)).toEqual([])
})

it('lets the words of a faster device stand, with one’s own in the box under them', async () => {
  const chat = await chatWith('First')
  pick(row('First'), 'Edit')
  chat.held.add('groups.messages.edit')
  // Before this phone heard of it.
  chat.cut()
  chat.world.by('Jo', chat.where, 'edit', { messageId: 'First', text: 'From the computer' })
  type(editor()!, 'From the phone')
  save()
  await chat.settle()
  expect(texts()).toEqual(['m1', 'From the phone (edited)'])
  await chat.waiting[0]!.answer()
  expect([texts(), editor()?.value]).toEqual([['m1', 'From the computer (edited)'], 'From the phone'])
  expect(screen.getByText(/changed meanwhile/)).toBeInTheDocument()
  // A finger that was on its way to Save as they came.
  save()
  await chat.settle()
  expect([editor()?.value, chat.waiting]).toEqual(['From the phone', [expect.anything()]])
  chat.held.clear()
  await wait(750)
  save()
  await chat.settle()
  expect([texts(), words(chat, 'First'), editor()]).toEqual([['m1', 'From the phone (edited)'], 'From the phone', null])
})

it('says that other words came while one was writing, and saves over those only then', async () => {
  const chat = await chatWith('First')
  pick(row('First'), 'Edit')
  type(editor()!, 'Mine')
  await chat.does(() => chat.world.by('Jo', chat.where, 'edit', { messageId: 'First', text: 'Theirs' }))
  expect([texts(), editor()?.value]).toEqual([['m1', 'Theirs (edited)'], 'Mine'])
  save()
  await chat.settle()
  expect([edits(chat), editor()?.value]).toEqual([[], 'Mine'])
  await wait(750)
  save()
  await chat.settle()
  expect(words(chat, 'First')).toBe('Mine')
})

it('says nothing of a faster device while one’s own words still stand over its', async () => {
  const chat = await chatWith('First')
  chat.later.add('groups.messages.edit')
  pick(row('First'), 'Edit')
  type(editor()!, 'Mine')
  save()
  await chat.settle()
  pick(row('First'), 'Edit')
  await chat.does(() => chat.world.by('Jo', chat.where, 'edit', { messageId: 'First', text: 'Theirs' }))
  expect([texts(), editor()!.value, screen.queryByText(/changed meanwhile/)]).toEqual([['m1', 'Mine (edited)'], 'Mine', null])
  // Its server says that the other one was faster: now those stand.
  await chat.waiting[0]!.answer()
  expect([texts(), editor()!.value, screen.queryByText(/changed meanwhile/)]).toEqual([['m1', 'Theirs (edited)'], 'Mine', expect.anything()])
})

it('keeps the words for a message that was removed meanwhile, for a new one', async () => {
  const chat = await chatWith('First', 'Other')
  type(box(), 'Draft')
  pick(row('First'), 'Edit')
  type(editor()!, 'Mine')
  await chat.does(() => chat.world.by('Jo', chat.where, 'remove', { messageId: 'First' }))
  expect([editor(), box().value]).toEqual([null, 'Draft'])
  expect(screen.getByRole('alert')).toHaveTextContent('The message you were changing was removed.Mine')
  fireEvent.click(screen.getByRole('button', { name: 'Write it again' }))
  expect([box().value, screen.queryByRole('alert')]).toEqual(['Draft\nMine', null])
  // Nothing is said where nothing was changed yet.
  pick(row('Other'), 'Edit')
  await chat.does(() => chat.world.by('Jo', chat.where, 'remove', { messageId: 'Other' }))
  expect([editor(), screen.queryByRole('alert')]).toEqual([null, null])
})

it('takes the box from no other words: an edit that was not saved waits over them', async () => {
  const chat = await chatWith('First')
  chat.later.add('groups.messages.edit')
  pick(row('First'), 'Edit')
  type(editor()!, 'Second')
  save()
  type(box(), 'A new message')
  await chat.settle()
  await chat.waiting[0]!.refuse('invalid_request')
  expect([editor(), box().value, texts()]).toEqual([null, 'A new message', ['m1', 'First']])
  expect(screen.getByRole('alert')).toHaveTextContent('Your change to a message was not saved.Second')
  // Emptying the box brings nothing into it either.
  type(box(), '')
  expect(editor()).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Edit again' }))
  expect([editor()!.value, screen.queryByRole('alert')]).toEqual(['Second', null])
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(screen.queryByRole('alert')).toBeNull()
})

it('goes on with no chat open: its next one shows the words that stand, or what was not saved', async () => {
  const chat = await chatWith('First', 'Other')
  chat.later.add('groups.messages.edit')
  for (const [id, text] of [['First', 'Second'], ['Other', 'Not saved']] as const) {
    pick(row(id), 'Edit')
    type(editor()!, text)
    save()
  }
  await chat.settle()
  cleanup()
  chat.cut()
  await chat.waiting[0]!.answer()
  await chat.waiting[1]!.refuse('invalid_request')
  expect(said()).toEqual(['A change to a Group message was not saved. Open its channel to see it.'])
  await wait(0)
  // From what the phone saved, before its server says anything.
  chat.held.add('groups.open')
  await chat.open()
  expect([texts(), editor()?.value]).toEqual([['m1', 'Second (edited)', 'Other'], 'Not saved'])
  // Nobody asked for the keyboard.
  expect(document.activeElement).not.toBe(editor())
})

it('removes a message at once, and brings its words, bots and files back into the box', async () => {
  const chat = worldChat({ count: 1 }), bytes = new Uint8Array([1, 2, 3])
  const file = { index: 0, name: 'plan.pdf', type: 'application/pdf', size: '3', sha256: 'a'.repeat(64) }
  says(chat, 'Jo', 'Ask @Scout for it', { mentions: [chat.group.bots[0]!.botId], files: [file] })
  await chat.open()
  await chat.live()
  chat.held.add('groups.files.read')
  pick(row('Ask @Scout for it'), 'Delete for everyone')
  await chat.settle()
  expect([texts(), row('Ask @Scout for it').textContent]).toEqual([['m1'], expect.stringMatching(/You removed a message\s*Write it again/)])
  expect(clock('Ask @Scout for it')).toBe('Others can still see it')
  // The server keeps nothing of it once it is gone, so its file is read first.
  expect(words(chat, 'Ask @Scout for it')).toBeDefined()
  await chat.waiting[0]!.give({ offset: '0', size: '3', sha256: file.sha256, data: bytesToBase64(bytes), more: false })
  expect([words(chat, 'Ask @Scout for it'), clock('Ask @Scout for it')]).toEqual([undefined, undefined])
  type(box(), 'Draft')
  fireEvent.click(screen.getByRole('button', { name: 'Write it again' }))
  await chat.settle()
  expect([box().value, document.activeElement === box(), texts()]).toEqual(['Draft\nAsk @Scout for it', true, ['m1']])
  expect(row('Ask @Scout for it')).toBeNull()
  expect(boxFiles(`${chat.place.groupId}/${chat.place.channelId}`).map(one => one.name)).toEqual(['plan.pdf'])
  // The bot is named, not only written of.
  chat.held.clear()
  fireEvent.click(document.querySelector('[aria-label^="Remove plan.pdf"]')!)
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await chat.settle()
  expect(chat.asked('groups.send').map(input => (input as { mentions: string[] }).mentions)).toEqual([[chat.group.bots[0]!.botId]])
})

it('removes what somebody else wrote, whose place stays only over its replies', async () => {
  const chat = worldChat({ count: 2 })
  says(chat, 'Lee', 'A reply', { parentId: 'id2' })
  await chat.open()
  for (const id of ['id1', 'id2']) pick(row(id), 'Delete for everyone')
  await chat.settle()
  expect([row('id1'), row('id2').textContent]).toEqual([null, expect.stringContaining('Message removed')])
  expect(screen.queryByRole('button', { name: 'Write it again' })).toBeNull()
})

it('has a message back that could not be removed, and says so', async () => {
  const chat = await chatWith('First')
  chat.later.add('groups.messages.remove')
  pick(row('First'), 'Delete for everyone')
  await chat.settle()
  expect(texts()).toEqual(['m1'])
  await chat.waiting[0]!.refuse('access_denied')
  expect([texts(), said()]).toEqual([['m1', 'First'], ['The message could not be deleted. It is still there for everyone.']])
})

it('names in a change whom the message named, as long as the words still do, and says that no bot answers it', async () => {
  const chat = worldChat({ count: 1 }), scout = chat.group.bots[0]!.botId
  says(chat, 'Jo', 'For @Sam and @Lee, @channel', { people: [idOf('Sam'), idOf('Lee')], everyone: 'channel' })
  await chat.open()
  pick(row('For @Sam and @Lee, @channel'), 'Edit')
  // First one name goes, then another comes.
  fireEvent.change(editor()!, { target: { value: 'For @Lee, @channel', selectionStart: 4, selectionEnd: 4 } })
  type(editor()!, 'For @Lee, @channel @Sc')
  fireEvent.click(screen.getByRole('option', { name: /Scout/ }))
  expect(screen.getByText('A bot does not answer an edited message. To ask it, write a new one.')).toBeInTheDocument()
  save()
  await chat.settle()
  expect(chat.asked('groups.messages.edit')).toMatchObject([{ text: 'For @Lee, @channel @Scout', mentions: [scout], people: [idOf('Lee')], everyone: 'channel' }])
})

it('changes one’s own message also where only admins write new ones', async () => {
  const chat = await chatWith('First')
  chat.channel.adminsOnly = true
  chat.group.members.find(member => member.memberId === chat.me)!.role = 'member'
  cleanup()
  await chat.open()
  expect(screen.getByText('Only admins can post in this channel.')).toBeInTheDocument()
  pick(row('First'), 'Edit')
  type(editor()!, 'Second')
  save()
  await chat.settle()
  expect([words(chat, 'First'), screen.getByText('Only admins can post in this channel.')]).toEqual(['Second', expect.anything()])
})

it('offers the words of a change in a channel that is lost', async () => {
  const chat = await chatWith('First')
  chat.held.add('groups.messages.edit')
  pick(row('First'), 'Edit')
  type(editor()!, 'Second')
  save()
  await chat.settle()
  act(() => loseChannel(chat.place.groupId, chat.place.channelId))
  expect(screen.getByRole('textbox', { name: 'What you wrote' })).toHaveValue('Second')
  fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
  expect(screen.queryByRole('textbox', { name: 'What you wrote' })).toBeNull()
})
