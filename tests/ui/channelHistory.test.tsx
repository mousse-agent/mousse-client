import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { bindGroupsScope, cachedMessages, chatKey, groupsCache, savedChat, type GroupsCacheScope } from '../../src/connection/groupsCache'
import { memoryThreadCacheBackend } from '../../src/connection/threadCache'
import { ChannelChat, forgetUnconfirmedSends } from '../../src/ui/groups/ChannelChat'
import type { Message, Request } from '../../src/ui/groups/contract'
import { groupAnswerText, groupQuestionText, groupSettlementText } from '../../src/ui/groups/groupQuestions'
import { joinHistory, SHOWN_MESSAGES } from '../../src/ui/groups/history'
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

/** A phone's storage whose reads wait until `release`, so a live read can answer first. */
async function savedOnDisk(messages: Message[]) {
  const backend = memoryThreadCacheBackend()
  groupsCache(backend).scope('acct', 'node').write(chatKey('atlas', 'd'), savedChat(messages, 1))
  await new Promise(resolve => setTimeout(resolve, 0))
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const slow = { ...backend, get: async (key: string) => { await gate; return backend.get(key) } }
  const c = computer()
  const scope = groupsCache(slow).scope('acct', 'node')
  bindGroupsScope(c.request, scope)
  return { c, scope, release: () => act(async () => release()) }
}

it('joins saved messages after a restart also when the live read answers before they come from disk', async () => {
  const { c, scope, release } = await savedOnDisk(range(1, 100))
  c.view()
  await (await c.next('groups.open')).answer(page(range(100, 110)))
  await release()
  await waitFor(() => expect(text(110)).toBeInTheDocument())
  expect(text(1)).toBeInTheDocument()
  expect(shownSequences()).toEqual(range(1, 110).map(m => m.messageId))
  await waitFor(() => expect(cachedMessages(scope.peek(chatKey('atlas', 'd')))?.map(m => m.sequence)).toEqual(range(11, 110).map(m => m.sequence)))
})

it('brings in nothing saved or live when a sign-out comes while the saved messages are still on their way from disk', async () => {
  const { c, scope, release } = await savedOnDisk(range(1, 100))
  c.view()
  await (await c.next('groups.open')).answer(page(range(100, 110)))
  // As a sign-out does: what was being written goes, and so does what was saved.
  forgetUnconfirmedSends()
  void scope.clear()
  await release()
  expect(text(1)).toBeNull()
  expect(text(110)).toBeNull()
  expect(scope.peek(chatKey('atlas', 'd'))).toBeUndefined()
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
  await waitFor(() => expect(shownSequences()).toEqual(['B', 'C']))
})

it('settles a bot’s question on a joined list when what became of it comes on the next page', async () => {
  const c = computer()
  const ask: Message = { messageId: 'q1', sequence: '1', memberId: 'mina', botId: 'notes', text: groupQuestionText({ question: 'Which colour?', choices: [{ label: 'Blue' }, { label: 'Red' }], other: false }, 'Sure.') }
  c.view()
  await (await c.next('groups.open')).answer(page([ask, message(2)]))
  const card = await screen.findByRole('region', { name: 'Question from Notes' })
  expect(within(card).getByRole('button', { name: /Red/ })).toBeInTheDocument()
  c.hear()
  await (await c.next('groups.open')).answer(page([
    { messageId: 'a1', sequence: '3', memberId: 'jo', mentions: ['notes'], text: groupAnswerText({ question: 'Which colour?', answer: 'Red' }) },
    { messageId: 's1', sequence: '4', memberId: 'mina', botId: 'notes', text: groupSettlementText({ question: 'Which colour?', by: { name: 'Jo', answer: 'Red' } }) },
  ]))
  expect(await within(screen.getByRole('region', { name: 'Question from Notes' })).findByText('Answered by Jo: Red')).toBeInTheDocument()
  expect(within(screen.getByRole('region', { name: 'Question from Notes' })).queryByRole('button', { name: /Red/ })).toBeNull()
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
  expect(within(screen.getByRole('region', { name: 'Question from Notes' })).getByRole('button', { name: /Blue/ })).toBeInTheDocument()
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
