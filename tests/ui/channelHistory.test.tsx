import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { bindGroupsScope, cachedMessages, chatKey, forgetGroups, groupsCache, onGroupAnswered, savedChat, type GroupsCacheScope } from '../../src/connection/groupsCache'
import { memoryThreadCacheBackend } from '../../src/connection/threadCache'
import { ChannelChat, forgetUnconfirmedSends, isLost, loseChannel } from '../../src/ui/groups/ChannelChat'
import type { Message, Request } from '../../src/ui/groups/contract'
import { groupQuestionText } from '../../src/ui/groups/groupQuestions'
import { GAP_MS, GAP_SHOW_MS, joinHistory, READ_MS, SHOWN_MESSAGES } from '../../src/ui/groups/history'
import { atlas, design } from './atlas'

afterEach(() => { cleanup(); forgetUnconfirmedSends() })

const message = (n: number, text = `m${n}`): Message => ({ messageId: `id${n}`, sequence: String(n), memberId: 'jo', text })
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => message(from + i))
const page = (messages: Message[], extra: { head?: string; floor?: string } = {}) =>
  ({ groupId: 'atlas', channelId: 'd', head: messages.at(-1)?.sequence ?? '0', messages, ...extra })
const text = (n: number) => screen.queryByText(`m${n}`, { selector: '.mg-msg__text' })
const shownSequences = () => [...document.querySelectorAll<HTMLElement>('[data-message-id]')].map(row => row.dataset.messageId)

type Asked = { method: string; input: Record<string, unknown>; resolve(value: unknown): void; reject(reason: unknown): void }
/** A computer whose every answer the test gives by hand, a cache bound to it, and a way to tell the chat of a message. */
function computer() {
  const asked: Asked[] = []
  const request = vi.fn((method: string, input: Record<string, unknown>) =>
    new Promise((resolve, reject) => { asked.push({ method, input, resolve, reject }) })) as unknown as Request
  const scope: GroupsCacheScope = groupsCache(memoryThreadCacheBackend()).scope('acct', `node${Math.random()}`)
  bindGroupsScope(request, scope)
  let heard!: () => void
  const group = atlas()
  const view = () => render(<ChannelChat group={group} channel={design(group)} request={request} writable
    hear={(_g, _c, on) => { heard = on; return () => {} }} />)
  /** The next unanswered request, once it is asked. */
  const next = async (method: string) => {
    let found: Asked | undefined
    await waitFor(() => {
      found = asked.find(a => a.method === method)
      expect(found).toBeDefined()
    })
    asked.splice(asked.indexOf(found!), 1)
    return {
      input: found!.input,
      answer: (value: unknown) => act(async () => found!.resolve(value)),
      refuse: (code: string) => act(async () => found!.reject({ code })),
    }
  }
  return { request, scope, view, next, hear: () => heard(), asked }
}

it('joins a new read to the messages shown, each once', async () => {
  const c = computer()
  c.view()
  await (await c.next('groups.open')).answer(page(range(1, 2)))
  expect(text(1)).toBeInTheDocument()
  c.hear()
  await (await c.next('groups.open')).answer(page(range(2, 4)))
  await waitFor(() => expect(text(4)).toBeInTheDocument())
  expect(shownSequences()).toEqual(['id1', 'id2', 'id3', 'id4'])
})

it('shows the newest page alone when it does not connect to what is shown, never a hidden gap', async () => {
  const c = computer()
  c.view()
  await (await c.next('groups.open')).answer(page(range(1, 2)))
  c.hear()
  await (await c.next('groups.open')).answer(page(range(7, 8)))
  // What is shown stays while older pages are read; none reach it here.
  await (await c.next('groups.history')).answer(page([], { head: '8' }))
  await waitFor(() => expect(shownSequences()).toEqual(['id7', 'id8']))
  await waitFor(() => expect(cachedMessages(c.scope.peek(chatKey('atlas', 'd')))?.map(m => m.messageId)).toEqual(['id7', 'id8']))
})

it('drops everything joined, shown and saved, when a later read is refused, and keeps what the person wrote', async () => {
  const c = computer()
  c.view()
  await (await c.next('groups.open')).answer(page(range(1, 2)))
  c.hear()
  await (await c.next('groups.open')).answer(page(range(3, 4)))
  await waitFor(() => expect(shownSequences()).toEqual(['id1', 'id2', 'id3', 'id4']))
  fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: 'my words' } })
  c.hear()
  await (await c.next('groups.open')).refuse('access_denied')
  expect(await screen.findByText(/You can’t post here any more/)).toBeInTheDocument()
  expect(shownSequences()).toEqual([])
  expect(screen.getByRole('textbox', { name: 'What you wrote' })).toHaveValue('my words')
  await waitFor(() => expect(c.scope.peek(chatKey('atlas', 'd'))).toBeUndefined())
})

it('joins nothing from a read that a newer read was shown before', async () => {
  const c = computer()
  c.view()
  await (await c.next('groups.open')).answer(page(range(1, 2)))
  // A read told of a message is on its way...
  c.hear()
  const late = await c.next('groups.open')
  // ...while a send's read answers first.
  fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: 'hi' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  const send = await c.next('groups.send')
  await send.answer({ groupId: 'atlas', channelId: 'd', clientMessageId: send.input.clientMessageId, messageId: 'id5', sequence: '5' })
  await (await c.next('groups.open')).answer(page(range(3, 5)))
  await waitFor(() => expect(shownSequences()).toEqual(range(1, 5).map(m => m.messageId)))
  await late.answer(page([message(2), message(3, 'late')]))
  expect(screen.queryByText('late')).toBeNull()
  expect(shownSequences()).toEqual(range(1, 5).map(m => m.messageId))
})

it('brings nothing in from a read answered after a sign-out', async () => {
  const c = computer()
  c.view()
  await (await c.next('groups.open')).answer(page(range(1, 2)))
  await waitFor(() => expect(c.scope.peek(chatKey('atlas', 'd'))).toBeDefined())
  c.hear()
  const late = await c.next('groups.open')
  forgetUnconfirmedSends()
  await late.answer(page(range(3, 4)))
  expect(text(3)).toBeNull()
  expect(cachedMessages(c.scope.peek(chatKey('atlas', 'd')))?.map(m => m.messageId)).toEqual(['id1', 'id2'])
})

it('joins saved messages to the live ones after a restart, and saves only the newest', async () => {
  const backend = memoryThreadCacheBackend()
  groupsCache(backend).scope('acct', 'node').write(chatKey('atlas', 'd'), savedChat(range(1, 100), 1))
  await new Promise(resolve => setTimeout(resolve, 0))
  const c = computer()
  const scope = groupsCache(backend).scope('acct', 'node')
  bindGroupsScope(c.request, scope)
  c.view()
  // From disk, before the read answers.
  await waitFor(() => expect(text(1)).toBeInTheDocument())
  await (await c.next('groups.open')).answer(page(range(100, 110)))
  await waitFor(() => expect(text(110)).toBeInTheDocument())
  expect(text(1)).toBeInTheDocument()
  expect(shownSequences()).toHaveLength(110)
  await waitFor(() => expect(cachedMessages(scope.peek(chatKey('atlas', 'd')))?.map(m => m.sequence)).toEqual(range(11, 110).map(m => m.sequence)))
})

it('keeps a newer read shown and the channel open when an older read is refused after it', async () => {
  const c = computer()
  c.view()
  await (await c.next('groups.open')).answer(page(range(1, 2)))
  // An older read is on its way...
  c.hear()
  const older = await c.next('groups.open')
  // ...while a send's newer read answers first.
  fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: 'hi' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  const send = await c.next('groups.send')
  await send.answer({ groupId: 'atlas', channelId: 'd', clientMessageId: send.input.clientMessageId, messageId: 'id3', sequence: '3' })
  await (await c.next('groups.open')).answer(page(range(1, 3)))
  await waitFor(() => expect(shownSequences()).toEqual(['id1', 'id2', 'id3']))
  await older.refuse('access_denied')
  expect(shownSequences()).toEqual(['id1', 'id2', 'id3'])
  expect(screen.queryByText(/You can’t post here any more/)).toBeNull()
  expect(screen.getByRole('textbox', { name: 'Message' })).toBeInTheDocument()
  await waitFor(() => expect(cachedMessages(c.scope.peek(chatKey('atlas', 'd')))?.map(m => m.messageId)).toEqual(['id1', 'id2', 'id3']))
})

it('keeps the newest 240 messages on screen, as the desktop', async () => {
  const joined = joinHistory(range(1, 200), page(range(150, 300)))!.messages
  expect(SHOWN_MESSAGES).toBe(240)
  expect(joined).toHaveLength(240)
  expect(joined[0]!.sequence).toBe('61')
  expect(joined.at(-1)!.sequence).toBe('300')
  const c = computer()
  c.view()
  await (await c.next('groups.open')).answer(page(range(1, 200)))
  c.hear()
  await (await c.next('groups.open')).answer(page(range(150, 300)))
  await waitFor(() => expect(text(300)).toBeInTheDocument())
  expect(shownSequences()).toEqual(range(61, 300).map(m => m.messageId))
})

it('shows one message once when a page has it at another sequence than what is shown, and only the newest page', async () => {
  const c = computer()
  c.view()
  await (await c.next('groups.open')).answer(page([{ ...message(1), messageId: 'A' }, { ...message(2), messageId: 'B' }]))
  c.hear()
  await (await c.next('groups.open')).answer(page([{ ...message(3), messageId: 'B' }, { ...message(4), messageId: 'C' }]))
  await (await c.next('groups.history')).answer(page([{ ...message(1), messageId: 'A' }, { ...message(2), messageId: 'B' }], { head: '4' }))
  await waitFor(() => expect(shownSequences()).toEqual(['B', 'C']))
})

it('settles a bot’s question on a joined list when what became of it comes on the next page', async () => {
  const c = computer()
  const ask: Message = { messageId: 'q1', sequence: '1', memberId: 'mina', botId: 'notes', text: groupQuestionText({ question: 'Which colour?', choices: [{ label: 'Blue' }, { label: 'Red' }], other: false }, 'Sure.') }
  c.view()
  await (await c.next('groups.open')).answer(page([ask, message(2)]))
  const card = await screen.findByRole('region', { name: 'Question from Notes' })
  expect(within(card).getByText('Red')).toBeInTheDocument()
  c.hear()
  await (await c.next('groups.open')).answer(page([
    { messageId: 'a1', sequence: '3', memberId: 'jo', mentions: ['notes'], text: '> Which colour?\n\nRed' },
    { messageId: 's1', sequence: '4', memberId: 'mina', botId: 'notes', text: '> Which colour?\n\nAnswered by Jo: Red' },
  ]))
  expect(await within(screen.getByRole('region', { name: 'Question from Notes' })).findByText('Answered by Jo: Red')).toBeInTheDocument()
  expect(document.querySelector('[data-message-id="s1"]')).toBeNull()
})

it('leaves out what retention removed', async () => {
  const c = computer()
  c.view()
  await (await c.next('groups.open')).answer(page(range(1, 3)))
  c.hear()
  await (await c.next('groups.open')).answer(page(range(4, 4), { floor: '2' }))
  await waitFor(() => expect(shownSequences()).toEqual(['id3', 'id4']))
})

it('keeps a bot’s question, a sent message and one not sent working on a joined list', async () => {
  const c = computer()
  const ask: Message = { messageId: 'q1', sequence: '1', memberId: 'mina', botId: 'notes', text: groupQuestionText({ question: 'Which colour?', choices: [{ label: 'Blue' }], other: false }, 'Sure.') }
  c.view()
  await (await c.next('groups.open')).answer(page([ask, message(2)]))
  expect(await screen.findByRole('region', { name: 'Question from Notes' })).toBeInTheDocument()
  fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: 'Mine' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  const send = await c.next('groups.send')
  await send.answer({ groupId: 'atlas', channelId: 'd', clientMessageId: send.input.clientMessageId, messageId: 'id4', sequence: '4' })
  await (await c.next('groups.open')).answer(page([message(3), { messageId: 'id4', sequence: '4', memberId: 'mina', text: 'Mine' }]))
  await waitFor(() => expect(shownSequences()).toEqual(['q1', 'id2', 'id3', 'id4']))
  expect(screen.getAllByText('Mine', { selector: '.mg-msg__text' })).toHaveLength(1)
  expect(within(screen.getByRole('region', { name: 'Question from Notes' })).getByText('Blue')).toBeInTheDocument()
  // A send with no answer stays with Retry under the joined list.
  fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: 'Later' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await (await c.next('groups.send')).refuse('timeout')
  expect(await screen.findByRole('button', { name: 'Retry' })).toBeInTheDocument()
  expect(shownSequences()).toEqual(['q1', 'id2', 'id3', 'id4', expect.stringMatching(/^local:/)])
  expect(screen.getByText('Later', { selector: '.mg-msg__text' })).toBeInTheDocument()
})

it('joins only runs with no gap that agree on every message', () => {
  expect(joinHistory(range(1, 2), page(range(3, 4)))?.messages).toEqual(range(1, 4))
  expect(joinHistory(range(1, 2), page(range(4, 5)))).toBeNull()
  expect(joinHistory(range(1, 3), page([message(3, 'other'), message(4)].map(m => ({ ...m, messageId: m.sequence === '3' ? 'x' : m.messageId }))))).toBeNull()
  // Past the newer head: a server restored from a backup.
  expect(joinHistory(range(1, 5), page(range(2, 3)))?.messages).toEqual(range(1, 3))
  expect(joinHistory([{ ...message(1), sequence: 'x' }], page(range(2, 3)))).toBeNull()
  // The same message at another sequence is another history too.
  expect(joinHistory([{ ...message(1), messageId: 'A' }, { ...message(2), messageId: 'B' }],
    page([{ ...message(3), messageId: 'B' }, { ...message(4), messageId: 'C' }]))).toBeNull()
})

// Filling the gap with older pages, as the desktop (`groups.history`, at most four pages, one at a time).
const older = (messages: Message[], extra: { floor?: string } = {}) => page(messages, { head: '200', ...extra })
const saved = (c: ReturnType<typeof computer>, channelId = 'd') => cachedMessages(c.scope.peek(chatKey('atlas', channelId)))?.map(m => m.messageId)
const historyAsked = (c: ReturnType<typeof computer>) => c.asked.filter(a => a.method === 'groups.history').length
const settle = () => act(() => new Promise(resolve => setTimeout(resolve, 20)))
/** Shows `known`, then a read told of a message answers with `newest`, which does not connect to it. */
async function gap(c: ReturnType<typeof computer>, known: Message[], newest: Message[]) {
  const view = c.view()
  await (await c.next('groups.open')).answer(page(known))
  await waitFor(() => expect(shownSequences()).toEqual(known.map(m => m.messageId)))
  c.hear()
  await (await c.next('groups.open')).answer(page(newest))
  // What the person is reading stays in place while older pages are read, as on the desktop.
  await settle()
  expect(shownSequences()).toEqual(known.map(m => m.messageId))
  return view
}
/** The next page of history, after checking that no other was asked for at the same time. */
async function nextPage(c: ReturnType<typeof computer>) {
  const asked = await c.next('groups.history')
  await settle()
  expect(historyAsked(c)).toBe(0)
  return asked
}

it('closes a gap with up to four older pages, one at a time, and saves only the newest 100', async () => {
  const c = computer()
  await gap(c, range(1, 100), range(149, 160))
  for (const [before, from] of [[149, 137], [137, 125], [125, 113], [113, 101]] as const) {
    const asked = await nextPage(c)
    expect(asked.input).toEqual({ groupId: 'atlas', channelId: 'd', before: String(before), includeMeta: true })
    expect(shownSequences()).toEqual(range(1, 100).map(m => m.messageId))
    await asked.answer(older(range(from, before - 1)))
  }
  await waitFor(() => expect(shownSequences()).toEqual(range(1, 160).map(m => m.messageId)))
  await settle()
  expect(historyAsked(c)).toBe(0)
  expect(saved(c)).toEqual(range(61, 160).map(m => m.messageId))
})

it('shows the newest page alone when four older pages do not reach what was shown', async () => {
  const c = computer()
  await gap(c, range(1, 10), range(100, 105))
  for (const before of [100, 88, 76, 64]) {
    const asked = await nextPage(c)
    expect(asked.input.before).toBe(String(before))
    await asked.answer(older(range(before - 12, before - 1)))
  }
  await settle()
  expect(historyAsked(c)).toBe(0)
  expect(shownSequences()).toEqual(range(100, 105).map(m => m.messageId))
  expect(saved(c)).toEqual(range(100, 105).map(m => m.messageId))
})

it('stops at what retention removed, and at an empty page', async () => {
  const c = computer()
  await gap(c, range(1, 10), range(30, 35))
  // Retention removed everything up to 24: the older messages shown are gone, and nothing older is asked for.
  await (await nextPage(c)).answer(older(range(25, 29), { floor: '24' }))
  await waitFor(() => expect(shownSequences()).toEqual(range(25, 35).map(m => m.messageId)))
  await settle()
  expect(historyAsked(c)).toBe(0)
  cleanup(); forgetUnconfirmedSends()

  const d = computer()
  await gap(d, range(1, 10), range(30, 35))
  await (await nextPage(d)).answer(older([]))
  await settle()
  expect(historyAsked(d)).toBe(0)
  expect(shownSequences()).toEqual(range(30, 35).map(m => m.messageId))
})

it('brings nothing in from an older page answered after a sign-out', async () => {
  const c = computer()
  await gap(c, range(1, 10), range(30, 35))
  const late = await nextPage(c)
  forgetUnconfirmedSends()
  await late.answer(older(range(11, 29)))
  await settle()
  expect(historyAsked(c)).toBe(0)
  expect(shownSequences()).toEqual(range(1, 10).map(m => m.messageId))
  expect(saved(c)).toEqual(range(30, 35).map(m => m.messageId))
})

it('brings nothing in from an older page answered after another channel opened', async () => {
  const c = computer()
  const view = await gap(c, range(1, 10), range(30, 35))
  const late = await nextPage(c)
  const group = atlas()
  // A channel opens in a chat of its own, as the app keys each one.
  view.rerender(<ChannelChat key="g" group={group} channel={{ ...design(group), channelId: 'g', name: 'general' }} request={c.request} writable />)
  await late.answer(older(range(11, 29)))
  await settle()
  expect(historyAsked(c)).toBe(0)
  expect(shownSequences()).toEqual([])
  expect(saved(c)).toEqual(range(30, 35).map(m => m.messageId))
})

it('reads the channel again when an older page is refused, and drops everything once that read is refused too', async () => {
  const c = computer()
  c.view()
  await (await c.next('groups.open')).answer(page(range(1, 10)))
  fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: 'my words' } })
  c.hear()
  await (await c.next('groups.open')).answer(page(range(30, 35)))
  await (await nextPage(c)).refuse('access_denied')
  // The older page decides nothing by itself: the fill ends with the newest page alone, and a read of the channel decides.
  await waitFor(() => expect(shownSequences()).toEqual(range(30, 35).map(m => m.messageId)))
  expect(screen.queryByText(/You can’t post here any more/)).toBeNull()
  await (await c.next('groups.open')).refuse('access_denied')
  expect(await screen.findByText(/You can’t post here any more/)).toBeInTheDocument()
  expect(shownSequences()).toEqual([])
  expect(screen.getByRole('textbox', { name: 'What you wrote' })).toHaveValue('my words')
  await waitFor(() => expect(c.scope.peek(chatKey('atlas', 'd'))).toBeUndefined())
  expect(historyAsked(c)).toBe(0)
})

it('keeps the newest page and forgets nothing when older pages cannot be read', async () => {
  // `unknown_operation` included: no build answers an unknown method with it (native says `unsupported`, Plus
  // `invalid_request`); for these it only means an unknown operation ID, which says nothing about access.
  for (const code of ['unsupported', 'invalid_request', 'busy', 'offline', 'timeout', 'unknown_operation', 'something_new']) {
    const c = computer()
    await gap(c, range(1, 10), range(30, 35))
    await (await nextPage(c)).refuse(code)
    await settle()
    expect(historyAsked(c)).toBe(0)
    expect(shownSequences()).toEqual(range(30, 35).map(m => m.messageId))
    expect(screen.queryByText(/You can’t post here any more/)).toBeNull()
    expect(screen.getByRole('textbox', { name: 'Message' })).toBeInTheDocument()
    expect(saved(c)).toEqual(range(30, 35).map(m => m.messageId))
    // Not a refusal: the channel is not read again for it.
    expect(c.asked.some(a => a.method === 'groups.open')).toBe(false)
    cleanup(); forgetUnconfirmedSends()
  }
})

it('asks for no older page when the read failed or the pages already connect', async () => {
  for (const code of ['timeout', 'access_denied']) {
    const c = computer()
    c.view()
    await (await c.next('groups.open')).answer(page(range(1, 10)))
    c.hear()
    await (await c.next('groups.open')).refuse(code)
    await settle()
    expect(c.request).not.toHaveBeenCalledWith('groups.history', expect.anything())
    cleanup(); forgetUnconfirmedSends()
  }
  const c = computer()
  c.view()
  await (await c.next('groups.open')).answer(page(range(1, 10)))
  c.hear()
  await (await c.next('groups.open')).answer(page(range(8, 12)))
  await waitFor(() => expect(shownSequences()).toEqual(range(1, 12).map(m => m.messageId)))
  await settle()
  expect(c.request).not.toHaveBeenCalledWith('groups.history', expect.anything())
})

it('shows a message that comes while older pages are read at once, and still closes the gap', async () => {
  const c = computer()
  await gap(c, range(1, 10), range(30, 35))
  const held = await nextPage(c)
  // Told of a new message while the older page is on its way: it is read and shown now.
  c.hear()
  await (await c.next('groups.open')).answer(page(range(30, 36)))
  await waitFor(() => expect(shownSequences()).toEqual(range(30, 36).map(m => m.messageId)))
  expect(historyAsked(c)).toBe(0)
  await held.answer(older(range(18, 29)))
  const last = await nextPage(c)
  expect(last.input.before).toBe('18')
  await last.answer(older(range(6, 17)))
  await waitFor(() => expect(shownSequences()).toEqual(range(1, 36).map(m => m.messageId)))
  expect(saved(c)).toEqual(range(1, 36).map(m => m.messageId))
})

it('keeps filling the same gap when a send is read meanwhile, with one older page asked at a time', async () => {
  const c = computer()
  await gap(c, range(1, 10), range(30, 35))
  const held = await nextPage(c)
  fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: 'm36' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  const send = await c.next('groups.send')
  await send.answer({ groupId: 'atlas', channelId: 'd', clientMessageId: send.input.clientMessageId, messageId: 'id36', sequence: '36' })
  await (await c.next('groups.open')).answer(page(range(31, 36)))
  await waitFor(() => expect(shownSequences()).toEqual(range(30, 36).map(m => m.messageId)))
  await settle()
  expect(historyAsked(c)).toBe(0)
  await held.answer(older(range(18, 29)))
  await (await nextPage(c)).answer(older(range(6, 17)))
  await waitFor(() => expect(shownSequences()).toEqual(range(1, 36).map(m => m.messageId)))
})

it('goes on from a newer page that does not connect, without a second request at the same time', async () => {
  const c = computer()
  await gap(c, range(1, 10), range(30, 35))
  const held = await nextPage(c)
  c.hear()
  await (await c.next('groups.open')).answer(page(range(50, 55)))
  await waitFor(() => expect(shownSequences()).toEqual(range(50, 55).map(m => m.messageId)))
  await settle()
  expect(historyAsked(c)).toBe(0)
  // The page for the old newest end is of no use now: the next is below the new one.
  await held.answer(older(range(18, 29)))
  const next = await nextPage(c)
  expect(next.input.before).toBe('50')
  await next.refuse('unsupported')
  await settle()
  expect(shownSequences()).toEqual(range(50, 55).map(m => m.messageId))
})

it('applies retention that moved up, also from an older page with no messages', async () => {
  const c = computer()
  await gap(c, range(1, 10), range(30, 35))
  await (await nextPage(c)).answer(older([], { floor: '32' }))
  await waitFor(() => expect(shownSequences()).toEqual(range(33, 35).map(m => m.messageId)))
  expect(saved(c)).toEqual(range(33, 35).map(m => m.messageId))
  await settle()
  expect(historyAsked(c)).toBe(0)
})

it('joins no older page with a gap inside it, out of order, or with one message twice', async () => {
  for (const bad of [[message(11), message(29)], [message(29), message(28)], [message(28), { ...message(29), messageId: 'id28' }]]) {
    const c = computer()
    await gap(c, range(1, 10), range(30, 35))
    await (await nextPage(c)).answer(older(bad))
    await waitFor(() => expect(shownSequences()).toEqual(range(30, 35).map(m => m.messageId)))
    await settle()
    expect(historyAsked(c)).toBe(0)
    cleanup(); forgetUnconfirmedSends()
  }
})

it('gives up on older pages after a while and shows the newest page alone', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    const c = computer()
    await gap(c, range(1, 10), range(30, 35))
    const held = await nextPage(c)
    await act(async () => { vi.advanceTimersByTime(GAP_MS) })
    await waitFor(() => expect(shownSequences()).toEqual(range(30, 35).map(m => m.messageId)))
    await held.answer(older(range(11, 29)))
    await settle()
    expect(shownSequences()).toEqual(range(30, 35).map(m => m.messageId))
    expect(historyAsked(c)).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})

it('shows the newest page at once when the chat just opened on saved messages, then fills the gap', async () => {
  const backend = memoryThreadCacheBackend()
  groupsCache(backend).scope('acct', 'node').write(chatKey('atlas', 'd'), savedChat(range(1, 20), 1))
  await new Promise(resolve => setTimeout(resolve, 0))
  const c = computer()
  const scope = groupsCache(backend).scope('acct', 'node')
  bindGroupsScope(c.request, scope)
  c.view()
  await waitFor(() => expect(text(1)).toBeInTheDocument())
  await (await c.next('groups.open')).answer(page(range(30, 35)))
  await waitFor(() => expect(shownSequences()).toEqual(range(30, 35).map(m => m.messageId)))
  await (await nextPage(c)).answer(older(range(18, 29)))
  await waitFor(() => expect(shownSequences()).toEqual(range(1, 35).map(m => m.messageId)))
})

it('keeps the channel when an older page is refused after a newer read allowed it, once the read again allows it', async () => {
  const c = computer()
  await gap(c, range(1, 10), range(30, 35))
  const held = await nextPage(c)
  c.hear()
  await (await c.next('groups.open')).answer(page(range(30, 36)))
  await waitFor(() => expect(shownSequences()).toEqual(range(30, 36).map(m => m.messageId)))
  await held.refuse('access_denied')
  await (await c.next('groups.open')).answer(page(range(30, 36)))
  await settle()
  expect(screen.queryByText(/You can’t post here any more/)).toBeNull()
  expect(screen.getByRole('textbox', { name: 'Message' })).toBeInTheDocument()
  expect(shownSequences()).toEqual(range(30, 36).map(m => m.messageId))
  expect(saved(c)).toEqual(range(30, 36).map(m => m.messageId))
  expect(historyAsked(c)).toBe(0)
})

it('reads the channel again for an older page refused after time was up, and drops it once that read is refused', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    const c = computer()
    await gap(c, range(1, 10), range(30, 35))
    const held = await nextPage(c)
    await act(async () => { vi.advanceTimersByTime(GAP_MS) })
    await waitFor(() => expect(shownSequences()).toEqual(range(30, 35).map(m => m.messageId)))
    await held.refuse('access_denied')
    await (await c.next('groups.open')).refuse('access_denied')
    expect(await screen.findByText(/You can’t post here any more/)).toBeInTheDocument()
    expect(shownSequences()).toEqual([])
    await waitFor(() => expect(c.scope.peek(chatKey('atlas', 'd'))).toBeUndefined())
  } finally {
    vi.useRealTimers()
  }
})

it('takes away what retention removed at once, also while an older page is on its way', async () => {
  const c = computer()
  c.view()
  await (await c.next('groups.open')).answer(page(range(1, 10)))
  c.hear()
  await (await c.next('groups.open')).answer(page(range(30, 35), { floor: '5' }))
  await waitFor(() => expect(shownSequences()).toEqual(range(6, 10).map(m => m.messageId)))
  // An older page moves it on: what was read before goes as far as it says, while the next page is on its way.
  await (await nextPage(c)).answer(older(range(18, 29), { floor: '7' }))
  await waitFor(() => expect(shownSequences()).toEqual(range(8, 10).map(m => m.messageId)))
  expect(saved(c)).toEqual(range(30, 35).map(m => m.messageId))
  const last = await nextPage(c)
  expect(last.input.before).toBe('18')
  await last.answer(older(range(8, 17), { floor: '7' }))
  await waitFor(() => expect(shownSequences()).toEqual(range(8, 35).map(m => m.messageId)))
})

it('ends the fill with the newest page alone when an older page has a row that is not a message', async () => {
  const c = computer()
  await gap(c, range(1, 10), range(30, 35))
  await (await nextPage(c)).answer(older([null as unknown as Message, message(29)]))
  await waitFor(() => expect(shownSequences()).toEqual(range(30, 35).map(m => m.messageId)))
  // The fill is over: a newer read joins as usual and asks for no older page.
  c.hear()
  await (await c.next('groups.open')).answer(page(range(30, 36)))
  await waitFor(() => expect(shownSequences()).toEqual(range(30, 36).map(m => m.messageId)))
  await settle()
  expect(historyAsked(c)).toBe(0)
})

it('asks for no older page while a read of the channel is on its way', async () => {
  const c = computer()
  await gap(c, range(1, 10), range(30, 35))
  const first = await nextPage(c)
  c.hear()
  const reading = await c.next('groups.open')
  await first.answer(older(range(18, 29)))
  await settle()
  expect(historyAsked(c)).toBe(0)
  await reading.answer(page(range(30, 35)))
  expect((await nextPage(c)).input.before).toBe('18')
})

it('waits for a read on its way no longer than the fill may take, then shows the newest page alone', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    const c = computer()
    await gap(c, range(1, 10), range(30, 35))
    const first = await nextPage(c)
    c.hear()
    await c.next('groups.open') // never answers
    await first.answer(older(range(18, 29)))
    await settle()
    expect(historyAsked(c)).toBe(0)
    await act(async () => { vi.advanceTimersByTime(GAP_MS) })
    await waitFor(() => expect(shownSequences()).toEqual(range(30, 35).map(m => m.messageId)))
    expect(historyAsked(c)).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})

it('joins no older page with a row that lacks words or has a field of the wrong kind', async () => {
  const missingText = { messageId: 'id29', sequence: '29', memberId: 'jo' } as Message
  const wrongKind = { ...message(29), memberId: 7 } as unknown as Message
  for (const row of [missingText, wrongKind]) {
    const c = computer()
    await gap(c, range(1, 10), range(30, 35))
    await (await nextPage(c)).answer(older([message(28), row]))
    await waitFor(() => expect(shownSequences()).toEqual(range(30, 35).map(m => m.messageId)))
    await settle()
    expect(historyAsked(c)).toBe(0)
    cleanup(); forgetUnconfirmedSends()
  }
})

it('reads the channel again after a refused older page only once the read on its way ended', async () => {
  const c = computer()
  await gap(c, range(1, 10), range(30, 35))
  const first = await nextPage(c)
  c.hear()
  const reading = await c.next('groups.open')
  await first.refuse('access_denied')
  await waitFor(() => expect(shownSequences()).toEqual(range(30, 35).map(m => m.messageId)))
  await settle()
  expect(c.asked.filter(a => a.method === 'groups.open')).toHaveLength(0)
  await reading.answer(page(range(30, 35)))
  await (await c.next('groups.open')).answer(page(range(30, 35)))
  await settle()
  expect(c.asked.filter(a => a.method === 'groups.open')).toHaveLength(0)
  expect(screen.queryByText(/You can’t post here any more/)).toBeNull()
})

// What the person read stays on screen only briefly while a gap fills: each older page goes over the network.
async function withFakeTimers(test: () => Promise<void>) {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try { await test() } finally { vi.useRealTimers() }
}
const ahead = (ms: number) => act(async () => { vi.advanceTimersByTime(ms) })
const ids = (from: number, to: number) => range(from, to).map(m => m.messageId)

it('shows the newest page once the fill takes longer than a moment, and the joined list once the pages connect', () => withFakeTimers(async () => {
  const c = computer()
  await gap(c, range(1, 10), range(30, 35))
  const first = await nextPage(c)
  await ahead(GAP_SHOW_MS)
  await waitFor(() => expect(shownSequences()).toEqual(ids(30, 35)))
  await first.answer(older(range(18, 29)))
  await (await nextPage(c)).answer(older(range(6, 17)))
  await waitFor(() => expect(shownSequences()).toEqual(ids(1, 35)))
}))

it('shows the joined list straight away when the fill ends within that moment, never the newest page alone', () => withFakeTimers(async () => {
  const c = computer()
  await gap(c, range(1, 10), range(30, 35))
  const seen: string[][] = []
  const observer = new MutationObserver(() => { seen.push(shownSequences() as string[]) })
  observer.observe(document.body, { childList: true, subtree: true })
  await (await nextPage(c)).answer(older(range(18, 29)))
  await (await nextPage(c)).answer(older(range(6, 17)))
  await waitFor(() => expect(shownSequences()).toEqual(ids(1, 35)))
  await ahead(GAP_SHOW_MS)
  observer.disconnect()
  expect(seen.some(list => list.join() === ids(30, 35).join())).toBe(false)
  expect(shownSequences()).toEqual(ids(1, 35))
}))

it('reads the channel again for an older page refused once the newest page shows', () => withFakeTimers(async () => {
  const c = computer()
  await gap(c, range(1, 10), range(30, 35))
  const first = await nextPage(c)
  await ahead(GAP_SHOW_MS)
  await waitFor(() => expect(shownSequences()).toEqual(ids(30, 35)))
  await first.refuse('access_denied')
  await (await c.next('groups.open')).refuse('access_denied')
  expect(await screen.findByText(/You can’t post here any more/)).toBeInTheDocument()
  expect(shownSequences()).toEqual([])
}))

it('keeps the newest page alone once time is up after it showed, and nothing late lands', () => withFakeTimers(async () => {
  const c = computer()
  await gap(c, range(1, 10), range(30, 35))
  const first = await nextPage(c)
  await ahead(GAP_SHOW_MS)
  await waitFor(() => expect(shownSequences()).toEqual(ids(30, 35)))
  await ahead(GAP_MS)
  await first.answer(older(range(11, 29)))
  await settle()
  expect(shownSequences()).toEqual(ids(30, 35))
  expect(historyAsked(c)).toBe(0)
}))

it('shows a message that comes after the newest page showed, with it', () => withFakeTimers(async () => {
  const c = computer()
  await gap(c, range(1, 10), range(30, 35))
  await nextPage(c)
  await ahead(GAP_SHOW_MS)
  await waitFor(() => expect(shownSequences()).toEqual(ids(30, 35)))
  c.hear()
  await (await c.next('groups.open')).answer(page(range(30, 36)))
  await waitFor(() => expect(shownSequences()).toEqual(ids(30, 36)))
}))

/** Whether the timer that shows the newest page after a moment was set, and cleared since. */
function displayTimer() {
  const set = vi.spyOn(globalThis, 'setTimeout')
  const clear = vi.spyOn(globalThis, 'clearTimeout')
  return {
    cleared() {
      const index = set.mock.calls.findIndex(call => call[1] === GAP_SHOW_MS)
      expect(index).toBeGreaterThanOrEqual(0)
      const id = set.mock.results[index]!.value
      return clear.mock.calls.some(call => call[0] === id)
    },
    restore() { set.mockRestore(); clear.mockRestore() },
  }
}

it('clears the moment’s timer when the chat closes during it', async () => {
  const timer = displayTimer()
  try {
    const c = computer()
    const view = await gap(c, range(1, 10), range(30, 35))
    await nextPage(c)
    view.unmount()
    expect(timer.cleared()).toBe(true)
  } finally { timer.restore() }
})

it('clears the moment’s timer on a sign-out during it', async () => {
  const timer = displayTimer()
  try {
    const c = computer()
    await gap(c, range(1, 10), range(30, 35))
    await nextPage(c)
    forgetUnconfirmedSends()
    expect(timer.cleared()).toBe(true)
  } finally { timer.restore() }
})

it('clears the moment’s timer when the pages connect before it ends', async () => {
  const timer = displayTimer()
  try {
    const c = computer()
    await gap(c, range(1, 10), range(30, 35))
    await (await nextPage(c)).answer(older(range(18, 29)))
    await (await nextPage(c)).answer(older(range(6, 17)))
    await waitFor(() => expect(shownSequences()).toEqual(range(1, 35).map(m => m.messageId)))
    expect(timer.cleared()).toBe(true)
  } finally { timer.restore() }
})

/** The directory gives the chat a new `request` for the same sign-in, as a refresh does. */
function refresh(c: ReturnType<typeof computer>, view: ReturnType<typeof render>) {
  const swapped = vi.fn((method: string, input: unknown) => c.request(method as never, input as never)) as unknown as Request
  bindGroupsScope(swapped, c.scope)
  const group = atlas()
  view.rerender(<ChannelChat group={group} channel={design(group)} request={swapped} writable />)
}

it('keeps filling the same gap when the directory gives the chat a new request before the newest page shows', async () => {
  const c = computer()
  const view = await gap(c, range(1, 10), range(30, 35))
  const held = await nextPage(c)
  refresh(c, view)
  await (await c.next('groups.open')).answer(page(range(30, 35)))
  await settle()
  expect(historyAsked(c)).toBe(0)
  await held.answer(older(range(18, 29)))
  const last = await nextPage(c)
  expect(last.input.before).toBe('18')
  await last.answer(older(range(6, 17)))
  await waitFor(() => expect(shownSequences()).toEqual(range(1, 35).map(m => m.messageId)))
})

it('keeps filling the same gap when the directory gives the chat a new request after the newest page showed', () => withFakeTimers(async () => {
  const c = computer()
  const view = await gap(c, range(1, 10), range(30, 35))
  const held = await nextPage(c)
  await ahead(GAP_SHOW_MS)
  await waitFor(() => expect(shownSequences()).toEqual(ids(30, 35)))
  refresh(c, view)
  await (await c.next('groups.open')).answer(page(range(30, 35)))
  await settle()
  expect(historyAsked(c)).toBe(0)
  await held.answer(older(range(18, 29)))
  const last = await nextPage(c)
  expect(last.input.before).toBe('18')
  await last.answer(older(range(6, 17)))
  await waitFor(() => expect(shownSequences()).toEqual(ids(1, 35)))
}))

// A page of the channel with something in it that is not a message. Drawn, a row without words takes the whole chat down;
// counted as an answer, it could allow a refused channel again or replace what was saved. It is a failed read instead.
// Inputs: a row without words, with a field of the wrong kind or null, alone and among good rows, and no list of rows.
const { text: _words, ...wordless } = message(3)
const NOT_PAGES: [string, unknown][] = [
  ['a row without words', page([wordless as Message])],
  ['words of the wrong kind', page([{ ...message(3), text: 7 } as unknown as Message])],
  ['a sequence of the wrong kind', page([{ ...message(3), sequence: 3 } as unknown as Message])],
  ['a null row', { ...page([]), head: '3', messages: [null] }],
  ['good rows around one without words', { ...page(range(2, 4)), messages: [message(2), wordless, message(4)] }],
  ['no rows at all', { groupId: 'atlas', channelId: 'd', head: '3' }],
  ['something else than a list of rows', { groupId: 'atlas', channelId: 'd', head: '3', messages: { 0: message(3) } }],
]
const reload = () => fireEvent.click(screen.getByRole('button', { name: 'Reload messages' }))

it.each(NOT_PAGES)('says a first page with %s could not be read, saves none of it, and shows the next good one', async (_what, bad) => {
  const c = computer()
  c.view()
  await (await c.next('groups.open')).answer(bad)
  expect(screen.getByText('Could not load messages.')).toBeInTheDocument()
  expect(shownSequences()).toEqual([])
  expect(saved(c)).toBeUndefined()
  reload()
  await (await c.next('groups.open')).answer(page(range(1, 3)))
  expect(shownSequences()).toEqual(['id1', 'id2', 'id3'])
  expect(screen.queryByText('Could not load messages.')).toBeNull()
  await waitFor(() => expect(saved(c)).toEqual(['id1', 'id2', 'id3']))
})

it.each(NOT_PAGES)('keeps what is shown, saved and being written when a later page has %s', async (_what, bad) => {
  const c = computer()
  c.view()
  await (await c.next('groups.open')).answer(page(range(1, 2)))
  await waitFor(() => expect(saved(c)).toEqual(['id1', 'id2']))
  fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: 'My draft' } })
  const answered = vi.fn(), stop = onGroupAnswered(answered)
  try {
    c.hear()
    await (await c.next('groups.open')).answer(bad)
    expect(shownSequences()).toEqual(['id1', 'id2'])
    expect(saved(c)).toEqual(['id1', 'id2'])
    expect(answered).not.toHaveBeenCalled()
    expect(c.asked.map(a => a.method)).toEqual([])
    reload()
    await (await c.next('groups.open')).answer(page(range(2, 4)))
    expect(shownSequences()).toEqual(['id1', 'id2', 'id3', 'id4'])
    expect(answered).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('My draft')
  } finally { stop() }
})

it.each(NOT_PAGES)('allows a refused channel again only for a good page, not for one with %s', async (_what, bad) => {
  const c = computer()
  c.view()
  await (await c.next('groups.open')).answer(page(range(1, 2)))
  fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: 'My draft' } })
  c.hear()
  await (await c.next('groups.open')).refuse('access_denied')
  c.hear()
  await (await c.next('groups.open')).answer(bad)
  expect(isLost('atlas', 'd')).toBe(true)
  expect(screen.getByRole('textbox', { name: 'What you wrote' })).toHaveValue('My draft')
  expect(shownSequences()).toEqual([])
  expect(saved(c)).toBeUndefined()
  c.hear()
  await (await c.next('groups.open')).answer(page(range(1, 3)))
  expect(isLost('atlas', 'd')).toBe(false)
  expect(shownSequences()).toEqual(['id1', 'id2', 'id3'])
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('My draft')
})

it('goes on closing a gap when a page read meanwhile has a row without words', async () => {
  const c = computer()
  c.view()
  await (await c.next('groups.open')).answer(page(range(1, 2)))
  c.hear()
  await (await c.next('groups.open')).answer(page(range(7, 8)))
  const older = await c.next('groups.history')
  c.hear()
  await (await c.next('groups.open')).answer({ ...page([message(8)]), head: '9', messages: [message(8), { ...wordless, sequence: '9' }] })
  await older.answer(page(range(3, 6)))
  await waitFor(() => expect(shownSequences()).toEqual(range(1, 8).map(m => m.messageId)))
})

it('keeps a message just sent, once and without Retry, when the page read after it has a row without words', async () => {
  const c = computer()
  c.view()
  await (await c.next('groups.open')).answer(page(range(1, 2)))
  fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: 'm3' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  const send = await c.next('groups.send')
  await send.answer({ groupId: 'atlas', channelId: 'd', clientMessageId: send.input.clientMessageId, messageId: 'id3', sequence: '3' })
  await (await c.next('groups.open')).answer(page([message(2), wordless as Message]))
  expect(screen.getAllByText('m3', { selector: '.mg-msg__text' })).toHaveLength(1)
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
  reload()
  await (await c.next('groups.open')).answer(page(range(1, 3)))
  expect(shownSequences()).toEqual(['id1', 'id2', 'id3'])
})

it('takes an empty page as a good one', async () => {
  const c = computer()
  c.view()
  await (await c.next('groups.open')).answer(page([]))
  expect(screen.getByText('No messages yet.')).toBeInTheDocument()
  expect(screen.queryByText('Could not load messages.')).toBeNull()
  await waitFor(() => expect(saved(c)).toEqual([]))
})

// After a restart the saved messages are in the phone's storage, and the computer may answer before they are read.
const CHAT = chatKey('atlas', 'd')

/** An app just started on a phone that saved `saved`, whose storage gives a chat's messages only when `release` is called. */
async function restarted(saved: Message[]) {
  const disk = memoryThreadCacheBackend()
  const before = groupsCache(disk)
  before.scope('acct', 'node').write(CHAT, savedChat(saved, 1))
  await before.settle()
  const reads: string[] = []
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  // What a read finds is what was there when it was asked, as in IndexedDB.
  const cache = groupsCache({ ...disk, get: async key => {
    const found = await disk.get(key)
    if (key.includes('chat')) {
      reads.push(key)
      await held
    }
    return found
  } })
  const c = computer()
  const scope = cache.scope('acct', 'node')
  bindGroupsScope(c.request, scope)
  return {
    ...c, scope, cache, disk, reads,
    release: () => act(async () => {
      release()
      await new Promise(resolve => setTimeout(resolve, 0))
    }),
    savedNow: () => cachedMessages(scope.peek(CHAT))?.map(m => m.messageId),
    /** What the next start of the app finds in the phone's storage. */
    afterRestart: async () => {
      await cache.settle()
      return cachedMessages(await groupsCache(disk).scope('acct', 'node').read(CHAT))?.map(m => m.messageId)
    },
  }
}

it('shows the live messages at once after a restart, then joins the saved ones that come after them, and keeps both', async () => {
  const c = await restarted(range(1, 5))
  c.view()
  await (await c.next('groups.open')).answer(page(range(5, 7)))
  expect(shownSequences()).toEqual(ids(5, 7))
  await c.release()
  expect(shownSequences()).toEqual(ids(1, 7))
  expect(c.savedNow()).toEqual(ids(1, 7))
  expect(await c.afterRestart()).toEqual(ids(1, 7))
  expect(c.reads).toHaveLength(1)
  expect(c.asked).toEqual([])
})

it('reads the phone’s storage once when the saved messages come first, and keeps both after another restart', async () => {
  const c = await restarted(range(1, 5))
  c.view()
  await c.release()
  expect(shownSequences()).toEqual(ids(1, 5))
  await (await c.next('groups.open')).answer(page(range(5, 7)))
  c.hear()
  await (await c.next('groups.open')).answer(page(range(8, 8)))
  expect(shownSequences()).toEqual(ids(1, 8))
  expect(await c.afterRestart()).toEqual(ids(1, 8))
  expect(c.reads).toHaveLength(1)
})

it('shows the saved messages when the computer could not be reached before they came', async () => {
  const c = await restarted(range(1, 5))
  c.view()
  await (await c.next('groups.open')).refuse('timeout')
  await c.release()
  expect(shownSequences()).toEqual(ids(1, 5))
  expect(screen.getByRole('button', { name: 'Reload messages' })).toBeInTheDocument()
})

it('joins the saved messages under a good page when a broken one came first', async () => {
  const c = await restarted(range(1, 5))
  c.view()
  await (await c.next('groups.open')).answer({ ...page([]), messages: [message(6), null] })
  expect(shownSequences()).toEqual([])
  fireEvent.click(screen.getByRole('button', { name: 'Reload messages' }))
  await (await c.next('groups.open')).answer(page(range(6, 7)))
  await c.release()
  expect(shownSequences()).toEqual(ids(1, 7))
})

it('stays open and joins the saved messages when an older read is refused while they are awaited', async () => {
  const c = await restarted(range(1, 5))
  c.view()
  const older = await c.next('groups.open')
  c.hear()
  await (await c.next('groups.open')).answer(page(range(5, 7)))
  await older.refuse('access_denied')
  expect(isLost('atlas', 'd')).toBe(false)
  expect(screen.getByRole('textbox', { name: 'Message' })).toBeInTheDocument()
  await c.release()
  expect(shownSequences()).toEqual(ids(1, 7))
  expect(await c.afterRestart()).toEqual(ids(1, 7))
})

it('brings no saved message back after a newer read is refused while they are awaited, also once allowed again', async () => {
  const c = await restarted(range(1, 5))
  c.view()
  await (await c.next('groups.open')).answer(page(range(5, 7)))
  c.hear()
  await (await c.next('groups.open')).refuse('access_denied')
  c.hear()
  await (await c.next('groups.open')).answer(page(range(6, 8)))
  await c.release()
  expect(shownSequences()).toEqual(ids(6, 8))
  expect(await c.afterRestart()).toEqual(ids(6, 8))
})

it.each([['before', false], ['after', true]])('brings no saved message back when the channel is lost elsewhere %s the live messages', async (_when, answeredFirst) => {
  const c = await restarted(range(1, 5))
  c.view()
  const first = await c.next('groups.open')
  if (answeredFirst) await first.answer(page(range(5, 7)))
  act(() => loseChannel('atlas', 'd'))
  if (!answeredFirst) await first.answer(page(range(5, 7)))
  expect(shownSequences()).toEqual([])
  // Allowed again before the saved messages come: they are from before the loss.
  c.hear()
  await (await c.next('groups.open')).answer(page(range(6, 8)))
  await c.release()
  expect(shownSequences()).toEqual(ids(6, 8))
})

it('shows no saved message after a sign-out before the computer answered', async () => {
  const c = await restarted(range(1, 5))
  c.view()
  const first = await c.next('groups.open')
  act(() => forgetUnconfirmedSends())
  await c.release()
  await first.answer(page(range(5, 7)))
  expect(shownSequences()).toEqual([])
})

it.each([['a sign-out', forgetUnconfirmedSends], ['the channel was lost', () => loseChannel('atlas', 'd')]])('saves nothing for a chat that closed before %s while the saved messages were awaited', async (_what, ends) => {
  const c = await restarted(range(1, 5))
  const view = c.view()
  await (await c.next('groups.open')).answer(page(range(5, 7)))
  view.unmount()
  ends()
  await c.release()
  expect(c.savedNow()).toEqual(ids(5, 7))
})

it.each([['the chat is told', false], ['the saved copy is cleared too', true]])('brings no saved message in after a sign-out while they are awaited: %s', async (_how, cleared) => {
  const c = await restarted(range(1, 5))
  c.view()
  await (await c.next('groups.open')).answer(page(range(5, 7)))
  await act(async () => {
    if (cleared) void forgetGroups('acct', c.cache)
    forgetUnconfirmedSends()
  })
  await c.release()
  expect(shownSequences()).toEqual(ids(5, 7))
  expect(await c.afterRestart()).toEqual(cleared ? undefined : ids(5, 7))
  // Nothing of it for the next person on this phone.
  expect(await c.cache.scope('acct', 'other').read(CHAT)).toBeUndefined()
  if (cleared) expect(c.disk.index.size).toBe(0)
})

it('joins the saved messages under all that was read while they were awaited, without what retention removed', async () => {
  const c = await restarted(range(1, 5))
  c.view()
  await (await c.next('groups.open')).answer(page(range(5, 6)))
  c.hear()
  await (await c.next('groups.open')).answer(page(range(6, 7), { floor: '2' }))
  c.hear()
  // A page that says less of what was removed brings nothing back.
  await (await c.next('groups.open')).answer(page(range(8, 8)))
  await c.release()
  expect(shownSequences()).toEqual(ids(3, 8))
  expect(await c.afterRestart()).toEqual(ids(3, 8))
})

it('closes the gap to saved messages that come after live ones they do not connect to', async () => {
  const c = await restarted(range(1, 3))
  c.view()
  await (await c.next('groups.open')).answer(page(range(7, 8)))
  await c.release()
  expect(shownSequences()).toEqual(ids(7, 8))
  const older = await c.next('groups.history')
  expect(older.input.before).toBe('7')
  await older.answer(page(range(4, 6), { head: '8' }))
  expect(shownSequences()).toEqual(ids(1, 8))
  expect(await c.afterRestart()).toEqual(ids(1, 8))
})

it('joins saved messages that come while a gap between live ones is being closed', async () => {
  const c = await restarted(range(1, 3))
  c.view()
  await (await c.next('groups.open')).answer(page(range(4, 5)))
  c.hear()
  await (await c.next('groups.open')).answer(page(range(8, 9)))
  const older = await c.next('groups.history')
  await c.release()
  expect(shownSequences()).toEqual(ids(1, 5))
  await older.answer(page(range(6, 7), { head: '9' }))
  expect(shownSequences()).toEqual(ids(1, 9))
  expect(await c.afterRestart()).toEqual(ids(1, 9))
})

it('saves the joined messages also when the chat closed before the saved ones came', async () => {
  const c = await restarted(range(1, 5))
  const view = c.view()
  await (await c.next('groups.open')).answer(page(range(5, 7)))
  view.unmount()
  await c.release()
  expect(await c.afterRestart()).toEqual(ids(1, 7))
})

it.each([['before', false], ['after', true]])('waits for the same storage read when the chat is opened again, the saved messages coming %s its live ones', async (_when, answeredFirst) => {
  const c = await restarted(range(1, 5))
  const view = c.view()
  await (await c.next('groups.open')).answer(page(range(5, 7)))
  view.unmount()
  c.view()
  expect(shownSequences()).toEqual(ids(5, 7))
  const again = await c.next('groups.open')
  if (answeredFirst) await again.answer(page(range(7, 8)))
  await c.release()
  expect(shownSequences()).toEqual(ids(1, answeredFirst ? 8 : 7))
  if (!answeredFirst) await again.answer(page(range(7, 8)))
  expect(shownSequences()).toEqual(ids(1, 8))
  expect(await c.afterRestart()).toEqual(ids(1, 8))
  expect(c.reads).toHaveLength(1)
})

// What the computer says while the saved messages are awaited also counts for a chat of the channel opened later.
it.each([
  ['before the next page', undefined, 7],
  ['after a page with the same floor', { floor: '3' }, 8],
  ['after a page that says no floor', {}, 8],
])('keeps what retention removed away from a chat opened again, the saved messages coming %s', async (_when, extra, last) => {
  const c = await restarted(range(1, 5))
  const view = c.view()
  await (await c.next('groups.open')).answer(page(range(4, 7), { floor: '3' }))
  view.unmount()
  c.view()
  const again = await c.next('groups.open')
  if (extra) await again.answer(page(range(7, 8), extra))
  await c.release()
  expect(shownSequences()).toEqual(ids(4, last))
  expect(await c.afterRestart()).toEqual(ids(4, last))
  expect(c.reads).toHaveLength(1)
})

it('keeps it away also after the app was left and opened again, with one read of the phone’s storage', async () => {
  const c = await restarted(range(1, 5))
  const view = c.view()
  await (await c.next('groups.open')).answer(page(range(5, 7), { floor: '3' }))
  view.unmount()
  // The sign-in is checked anew then, which opens the same person's saved Groups again.
  bindGroupsScope(c.request, c.cache.scope('acct', 'node'))
  c.view()
  await (await c.next('groups.open')).refuse('timeout')
  await c.release()
  expect(shownSequences()).toEqual(ids(4, 7))
  expect(await c.afterRestart()).toEqual(ids(4, 7))
  expect(c.reads).toHaveLength(1)
})

it('takes the floor an older page says for the saved messages too', async () => {
  const c = await restarted(range(1, 5))
  c.view()
  await (await c.next('groups.open')).answer(page(range(4, 5)))
  c.hear()
  await (await c.next('groups.open')).answer(page(range(8, 9)))
  await (await c.next('groups.history')).answer(page(range(6, 7), { head: '9', floor: '2' }))
  expect(shownSequences()).toEqual(ids(4, 9))
  await c.release()
  expect(shownSequences()).toEqual(ids(3, 9))
  expect(await c.afterRestart()).toEqual(ids(3, 9))
})

it.each([
  ['the same chat', false, false], ['the same chat, after new messages', false, true],
  ['a chat opened again', true, false], ['a chat opened again, after new messages', true, true],
])('brings no saved message back once the computer said the channel is empty: %s', async (_which, reopened, advanced) => {
  const c = await restarted(range(1, 5))
  const view = c.view()
  await (await c.next('groups.open')).answer(page([], { head: '0' }))
  if (reopened) {
    view.unmount()
    c.view()
  } else c.hear()
  const later = await c.next('groups.open')
  if (advanced) await later.answer(page(range(6, 8)))
  else await later.refuse('timeout')
  await c.release()
  expect(shownSequences()).toEqual(advanced ? ids(6, 8) : [])
  expect(await c.afterRestart()).toEqual(advanced ? ids(6, 8) : [])
})

it.each([['the same chat', false], ['a chat opened again', true]])('keeps only the saved messages a server restored from a backup still has: %s', async (_which, reopened) => {
  const c = await restarted(range(1, 5))
  const view = c.view()
  await (await c.next('groups.open')).answer(page(range(3, 3)))
  if (reopened) {
    view.unmount()
    c.view()
  } else c.hear()
  // New messages took the place of 4 and 5.
  await (await c.next('groups.open')).answer(page([message(4, 'new 4'), message(5, 'new 5')].map(m => ({ ...m, messageId: `new${m.sequence}` }))))
  await c.release()
  expect(shownSequences()).toEqual([...ids(1, 3), 'new4', 'new5'])
  expect(await c.afterRestart()).toEqual([...ids(1, 3), 'new4', 'new5'])
})

it('does not join saved messages past a restored server’s head to later ones they only seem to touch', async () => {
  const c = await restarted(range(1, 5))
  c.view()
  await (await c.next('groups.open')).answer(page(range(3, 3)))
  c.hear()
  await (await c.next('groups.open')).answer(page(range(6, 8)))
  // The gap from 3 to 6 stays open, and the newest messages show alone.
  await (await c.next('groups.history')).answer(page([], { head: '8' }))
  expect(shownSequences()).toEqual(ids(6, 8))
  await c.release()
  await (await c.next('groups.history')).answer(page([], { head: '8' }))
  expect(shownSequences()).toEqual(ids(6, 8))
  expect(await c.afterRestart()).toEqual(ids(6, 8))
})

it('brings no saved message back when the channel was lost and allowed again with no chat open', async () => {
  const c = await restarted(range(1, 5))
  const view = c.view()
  await (await c.next('groups.open')).answer(page(range(5, 7)))
  view.unmount()
  loseChannel('atlas', 'd')
  const second = c.view()
  await (await c.next('groups.open')).answer(page(range(6, 8)))
  second.unmount()
  c.view()
  await (await c.next('groups.open')).refuse('timeout')
  await c.release()
  expect(shownSequences()).toEqual(ids(6, 8))
  expect(await c.afterRestart()).toEqual(ids(6, 8))
})

const opensAsked = (c: ReturnType<typeof computer>) => c.asked.filter(a => a.method === 'groups.open').length
/** A chat that shows 1 to 2, was told of three messages, and whose read of the first gets no answer. */
async function stalled(c: ReturnType<typeof computer>) {
  const view = c.view()
  await (await c.next('groups.open')).answer(page(range(1, 2)))
  c.hear()
  const read = await c.next('groups.open')
  c.hear()
  c.hear()
  return { view, read }
}

it('reads what came during a read that never answers, once and by itself', () => withFakeTimers(async () => {
  const c = computer()
  await stalled(c)
  await ahead(READ_MS - 1_000)
  expect(opensAsked(c)).toBe(0)
  await ahead(1_000)
  const next = await c.next('groups.open')
  expect(shownSequences()).toEqual(ids(1, 2))
  await next.answer(page(range(2, 5)))
  expect(shownSequences()).toEqual(ids(1, 5))
  expect(screen.queryByText('Could not load messages.')).toBeNull()
  await ahead(READ_MS)
  expect(opensAsked(c)).toBe(0)
  // And the queue goes on as before.
  c.hear()
  await (await c.next('groups.open')).answer(page(range(5, 6)))
  expect(shownSequences()).toEqual(ids(1, 6))
}))

it('says when a read never answered, and shows its answer should it come after all', () => withFakeTimers(async () => {
  const c = computer()
  c.view()
  const read = await c.next('groups.open')
  await ahead(READ_MS)
  expect(screen.getByText('Could not load messages.')).toBeInTheDocument()
  await read.answer(page(range(1, 2)))
  expect(shownSequences()).toEqual(ids(1, 2))
  expect(screen.queryByText('Could not load messages.')).toBeNull()
}))

it('changes nothing for the late answer or refusal of a read given up on, once a newer read answered', () => withFakeTimers(async () => {
  for (const end of ['answer', 'refuse'] as const) {
    const c = computer()
    const { read } = await stalled(c)
    await ahead(READ_MS)
    await (await c.next('groups.open')).answer(page(range(2, 5)))
    await (end === 'answer' ? read.answer(page(range(1, 3))) : read.refuse('access_denied'))
    expect(shownSequences()).toEqual(ids(1, 5))
    expect(isLost('atlas', 'd')).toBe(false)
    cleanup(); forgetUnconfirmedSends()
  }
}))

it('takes the history away on the late refusal of a read given up on, until a read after it allows the channel', () => withFakeTimers(async () => {
  const c = computer()
  const { read } = await stalled(c)
  await ahead(READ_MS)
  const newer = await c.next('groups.open')
  await read.refuse('access_denied')
  expect(shownSequences()).toEqual([])
  expect(isLost('atlas', 'd')).toBe(true)
  // Begun before the refusal, so it brings nothing back by itself.
  await newer.answer(page(range(4, 5)))
  expect(shownSequences()).toEqual([])
  await (await c.next('groups.open')).answer(page(range(4, 5)))
  expect(shownSequences()).toEqual(ids(4, 5))
  expect(isLost('atlas', 'd')).toBe(false)
  // A channel allowed again is read once more, as always, and that is all.
  await (await c.next('groups.open')).answer(page(range(4, 5)))
  await settle()
  expect(opensAsked(c)).toBe(0)
}))

it('reads the channel again after a refused older page, also when the read on its way never answers', () => withFakeTimers(async () => {
  const c = computer()
  await gap(c, range(1, 10), range(30, 35))
  const first = await nextPage(c)
  c.hear()
  await c.next('groups.open') // never answers
  await first.refuse('access_denied')
  await ahead(READ_MS)
  await (await c.next('groups.open')).refuse('access_denied')
  expect(shownSequences()).toEqual([])
  expect(isLost('atlas', 'd')).toBe(true)
}))

it('closes a gap after a read that never answered', () => withFakeTimers(async () => {
  const c = computer()
  await stalled(c)
  await ahead(READ_MS)
  await (await c.next('groups.open')).answer(page(range(5, 6)))
  await (await nextPage(c)).answer(older(range(3, 4)))
  expect(shownSequences()).toEqual(ids(1, 6))
}))

it('leaves no read and no timer behind when the chat closes during a read that never answers', () => withFakeTimers(async () => {
  const c = computer()
  const { view, read } = await stalled(c)
  view.unmount()
  await ahead(READ_MS)
  expect(opensAsked(c)).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
  forgetUnconfirmedSends()
  await read.answer(page(range(1, 9)))
  expect(cachedMessages(c.scope.peek(chatKey('atlas', 'd')))?.map(m => m.messageId)).toEqual(ids(1, 2))
}))

it('shows nothing of a read given up on that answers after a sign-out', () => withFakeTimers(async () => {
  const c = computer()
  const { read } = await stalled(c)
  await ahead(READ_MS)
  const newer = await c.next('groups.open')
  forgetUnconfirmedSends()
  await read.answer(page(range(3, 4)))
  await newer.answer(page(range(3, 5)))
  expect(shownSequences()).toEqual(ids(1, 2))
}))
