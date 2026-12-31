import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { bindGroupsScope, chatKey, groupsCache } from '../../src/connection/groupsCache'
import { memoryThreadCacheBackend } from '../../src/connection/threadCache'
import { ChannelChat, forgetUnconfirmedSends, loseChannel } from '../../src/ui/groups/ChannelChat'
import type { Changed, Message, Request } from '../../src/ui/groups/contract'
import { atlas, design } from './atlas'
import { cutOff, savedMessages, whole, wholePage } from './whole'

vi.mock('../../src/ui/groups/groupOutbox', () => import('./impatientOutbox'))

/**
 * A send whose answer was lost, once the channel is read. The Group's client says which message of a page it is, by its
 * own record: the chat asks it, takes its word, and never goes by who wrote what.
 */

afterEach(() => { cleanup(); forgetUnconfirmedSends() })

const message = (n: number, text = `m${n}`, memberId = 'jo'): Message => ({ messageId: `id${n}`, sequence: String(n), memberId, text })
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => message(from + i))
/** The server's copy of a message of this person ('mina'), from any device; `sent`: the client's word that it is this send. */
const own = (n: number, text = 'Ship it', sent?: string) => ({ ...message(n, text, 'mina'), ...(sent ? { clientMessageId: sent } : {}) })
const page = (messages: Message[], extra: { head?: string; floor?: string } = {}) =>
  wholePage({ groupId: 'atlas', channelId: 'd', head: messages.at(-1)?.sequence ?? '0', messages, ...extra })
const rows = () => [...document.querySelectorAll<HTMLElement>('[data-message-id]')]
const shown = () => rows().map(row => row.dataset.messageId!.replace(/^local:.*/, 'local'))
const row = (id: string) => rows().find(one => one.dataset.messageId === id)!
const retry = () => screen.queryByRole('button', { name: 'Retry' })
const clock = () => screen.queryByRole('img', { name: 'Sending' })

type Asked = { method: string; input: Record<string, unknown>; resolve(value: unknown): void; reject(reason: unknown): void }
function computer() {
  const asked: Asked[] = []
  const request = vi.fn((method: string, input: Record<string, unknown>) =>
    new Promise((resolve, reject) => { asked.push({ method, input, resolve, reject }) })) as unknown as Request
  const scope = groupsCache(memoryThreadCacheBackend()).scope('acct', `node${Math.random()}`)
  bindGroupsScope(request, scope)
  let heard!: (event: Changed) => void
  const group = atlas()
  const next = async (method: string) => {
    let found: Asked | undefined
    await waitFor(() => { found = asked.find(a => a.method === method); expect(found).toBeDefined() })
    asked.splice(asked.indexOf(found!), 1)
    const { input } = found!
    return {
      input, id: input.clientMessageId as string, ids: input.clientMessageIds as string[] | undefined,
      answer: (value: unknown) => act(async () => found!.resolve(value)),
      refuse: (code: string) => act(async () => found!.reject({ code })),
      receipt: (n: number, extra = {}) => act(async () => found!.resolve({ groupId: 'atlas', channelId: 'd', clientMessageId: input.clientMessageId, messageId: `id${n}`, sequence: String(n), ...extra })),
    }
  }
  return {
    asked, next, scope,
    /** The channel is read again. */
    hear: () => heard(cutOff()),
    view: () => render(<ChannelChat group={group} channel={design(group)} request={request} writable hear={(_g, _c, on) => { heard = on; return () => {} }} />),
    async write(text = 'Ship it') {
      fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: text } })
      fireEvent.click(screen.getByRole('button', { name: 'Send' }))
      return next('groups.send')
    },
    saved: () => savedMessages(scope.peek(chatKey('atlas', 'd'))),
  }
}
/** A chat with messages 1 and 2, and a send whose answer was lost. */
async function lost(code = 'timeout') {
  const c = computer()
  c.view()
  const first = await c.next('groups.open')
  expect(first.ids).toBeUndefined()
  await first.answer(page(range(1, 2)))
  const send = await c.write()
  await send.refuse(code)
  expect(retry()).toBeInTheDocument()
  return { ...c, send, id: send.id }
}

it.each(['timeout', 'unavailable', 'unknown'])('shows a message once, as sent, when its answer was lost (%s) and the channel is opened again', async code => {
  const c = await lost(code)
  cleanup()
  c.view()
  const open = await c.next('groups.open')
  expect(open.input).toEqual({ groupId: 'atlas', channelId: 'd', clientMessageIds: [c.id] })
  await open.answer(page([...range(1, 2), own(3, 'Ship it', c.id)]))
  expect(shown()).toEqual(['id1', 'id2', 'id3'])
  expect(retry()).toBeNull()
  expect(clock()).toBeNull()
  // What the client said is not saved, shown or asked again.
  expect(c.saved()).toEqual([...range(1, 2), own(3)].map(whole))
  c.hear()
  expect((await c.next('groups.open')).ids).toBeUndefined()
  // The next message can go.
  expect((await c.write('Next')).id).not.toBe(c.id)
})

it('keeps a message whose request was lost, and Retry sends it under the same ID', async () => {
  const c = await lost()
  cleanup()
  c.view()
  await (await c.next('groups.open')).answer(page(range(1, 3)))
  expect(shown()).toEqual(['id1', 'id2', 'id3', 'local'])
  fireEvent.click(retry()!)
  const again = await c.next('groups.send')
  expect(again.input).toEqual(c.send.input)
  await again.receipt(4)
  await (await c.next('groups.open')).answer(page([...range(1, 3), own(4)]))
  expect(shown()).toEqual(['id1', 'id2', 'id3', 'id4'])
  expect(retry()).toBeNull()
})

it('shows when a message was written until the server took it, then the server\'s time, which is saved', async () => {
  const c = computer(), before = Date.now()
  c.view()
  await (await c.next('groups.open')).answer(page([{ ...message(1), committed: before - 3_600_000 }]))
  const time = () => Date.parse(rows().at(-1)!.querySelector('time')!.dateTime)
  const send = await c.write()
  expect(clock()).toBeInTheDocument()
  expect(time()).toBeGreaterThanOrEqual(before)
  const committed = before + 120_000
  expect(time()).toBeLessThan(committed)
  await send.receipt(2, { committed })
  expect(clock()).toBeNull()
  expect(time()).toBe(committed)
  await (await c.next('groups.open')).answer(page([message(1), { ...own(2), committed }]))
  expect(time()).toBe(committed)
  expect(c.saved()!.at(-1)!.committed).toBe(committed)
})

it('keeps the same words from another device apart, with and without its own on the page', async () => {
  const c = await lost()
  c.hear()
  // Only the other device's came: this one may still not have gone.
  await (await c.next('groups.open')).answer(page([...range(1, 2), own(3)]))
  expect(shown()).toEqual(['id1', 'id2', 'id3', 'local'])
  expect(retry()).toBeInTheDocument()
  c.hear()
  await (await c.next('groups.open')).answer(page([...range(1, 2), own(3), own(4, 'Ship it', c.id), own(5)]))
  expect(shown()).toEqual(['id1', 'id2', 'id3', 'id4', 'id5'])
  expect(retry()).toBeNull()
})

it('does not take a name not asked about for the send', async () => {
  const c = await lost()
  c.hear()
  await (await c.next('groups.open')).answer(page([...range(1, 2), own(3, 'Ship it', 'other')]))
  expect(retry()).toBeInTheDocument()
  expect(shown().filter(id => id === 'local')).toHaveLength(1)
  expect(JSON.stringify(c.saved())).not.toContain('clientMessageId')
})

it('stays sent when the send, or its Retry, fails after a page had it', async () => {
  const c = await lost()
  fireEvent.click(retry()!)
  const again = await c.next('groups.send')
  c.hear()
  const open = await c.next('groups.open')
  expect(open.ids).toEqual([c.id])
  await open.answer(page([...range(1, 2), own(3, 'Ship it', c.id)]))
  expect(shown()).toEqual(['id1', 'id2', 'id3'])
  await again.refuse('timeout')
  expect(shown()).toEqual(['id1', 'id2', 'id3'])
  expect(retry()).toBeNull()
  // Nor does a late receipt add it.
  const next = await c.write('Two')
  c.hear()
  await (await c.next('groups.open')).answer(page([...range(1, 2), own(3), own(4, 'Two', next.id)]))
  await next.receipt(4)
  expect(shown()).toEqual(['id1', 'id2', 'id3', 'id4'])
  expect(c.asked).toHaveLength(0)
})

it('reads the channel anew when a send a page had is refused after all, and takes it away only if that read is', async () => {
  const c = await lost()
  fireEvent.click(retry()!)
  const again = await c.next('groups.send')
  c.hear()
  await (await c.next('groups.open')).answer(page([...range(1, 2), own(3, 'Ship it', c.id)]))
  await again.refuse('access_denied')
  expect(shown()).toEqual(['id1', 'id2', 'id3'])
  await (await c.next('groups.open')).refuse('access_denied')
  expect(shown()).toEqual([])
  expect(c.saved()).toBeUndefined()
  expect(screen.queryByText(/may not have been sent/)).toBeNull()
})

it.each(['refused too', 'allowed'])('has the chat open now read the channel anew when the Retry of a chat closed since is refused: %s', async what => {
  const c = await lost()
  fireEvent.click(retry()!)
  const again = await c.next('groups.send')
  cleanup()
  c.view()
  await (await c.next('groups.open')).answer(page([...range(1, 2), own(3, 'Ship it', c.id)]))
  await again.refuse('access_denied')
  expect(shown()).toEqual(['id1', 'id2', 'id3'])
  const read = await c.next('groups.open')
  if (what === 'allowed') await read.answer(page([...range(1, 2), own(3), message(4)]))
  else await read.refuse('access_denied')
  expect(shown()).toEqual(what === 'allowed' ? ['id1', 'id2', 'id3', 'id4'] : [])
  expect(c.saved()?.length).toBe(what === 'allowed' ? 4 : undefined)
  expect(screen.queryByText(/may not have been sent/i)).toBeNull()
  expect(c.asked).toHaveLength(0)
})

it('reads nothing for the next person when a send of the one who signed out is refused', async () => {
  const c = await lost()
  fireEvent.click(retry()!)
  const again = await c.next('groups.send')
  cleanup()
  c.view()
  await (await c.next('groups.open')).answer(page([...range(1, 2), own(3, 'Ship it', c.id)]))
  cleanup()
  forgetUnconfirmedSends()
  const other = computer()
  other.view()
  await (await other.next('groups.open')).answer(page(range(1, 4)))
  await again.refuse('access_denied')
  expect(other.asked).toHaveLength(0)
  expect(shown()).toEqual(['id1', 'id2', 'id3', 'id4'])
  expect(other.saved()).toHaveLength(4)
})

it('finds a send that began, and lost its answer, while an older read was on its way, before it shows that page', async () => {
  const c = computer()
  c.view()
  await (await c.next('groups.open')).answer(page(range(1, 2)))
  c.hear()
  const older = await c.next('groups.open')
  expect(older.ids).toBeUndefined()
  const send = await c.write()
  await send.refuse('timeout')
  await older.answer(page([...range(1, 2), own(3)]))
  // One of this person's that the chat did not know: it could be that send, or another device's.
  expect(shown()).toEqual(['id1', 'id2', 'local'])
  const again = await c.next('groups.history')
  expect(again.input).toEqual({ groupId: 'atlas', channelId: 'd', before: '4', clientMessageIds: [send.id] })
  await again.answer(page([...range(1, 2), own(3, 'Ship it', send.id)]))
  expect(shown()).toEqual(['id1', 'id2', 'id3'])
  expect(retry()).toBeNull()
  expect(c.asked).toHaveLength(0)
})

it('shows a page that came while the send is still on its way, once it asked about it with one more read', async () => {
  const c = computer()
  c.view()
  const first = await c.next('groups.open')
  const send = await c.write()
  await first.answer(page([message(1), own(2)]))
  const again = await c.next('groups.history')
  expect(again.ids).toEqual([send.id])
  // The page does not wait for the send.
  await again.answer(page([message(1), own(2, 'Ship it', send.id)]))
  expect(shown()).toEqual(['id1', 'id2'])
  await send.refuse('timeout')
  expect(shown()).toEqual(['id1', 'id2'])
  // With nothing of this person's that is new on it, a page is read once.
  await c.write('Two')
  expect(c.asked).toHaveLength(0)
})

it('finds it on an older page the person scrolls to, and shows it once in its place', async () => {
  const c = await lost()
  cleanup()
  c.view()
  await (await c.next('groups.open')).answer(page(range(20, 31)))
  expect(shown()).toEqual([...range(20, 31).map(m => m.messageId), 'local'])
  fireEvent.click(screen.getByRole('button', { name: 'Load earlier messages' }))
  const older = await c.next('groups.history')
  expect(older.input).toEqual({ groupId: 'atlas', channelId: 'd', before: '20', clientMessageIds: [c.id] })
  await older.answer(page([own(8, 'Ship it', c.id), ...range(9, 19)], { head: '31' }))
  expect(shown()).toEqual(range(8, 31).map(m => m.messageId))
  expect(retry()).toBeNull()
  expect(JSON.stringify(c.saved())).not.toContain('clientMessageId')
})

it('still shows a send its receipt confirmed when the page does not have it yet', async () => {
  const c = await lost()
  fireEvent.click(retry()!)
  await (await c.next('groups.send')).receipt(3)
  await (await c.next('groups.open')).answer(page(range(1, 2)))
  expect(shown()).toEqual(['id1', 'id2', 'local'])
  expect(retry()).toBeNull()
})

it('keeps the row the message was written in when the page has it, and what is selected', async () => {
  const c = await lost()
  const written = rows().at(-1)!
  expect(written.dataset.messageId).toMatch(/^local:/)
  fireEvent.click(row('id1').querySelector('button')!)
  expect(row('id1').className).toMatch(/selected/)
  c.hear()
  await (await c.next('groups.open')).answer(page([...range(1, 2), own(3, 'Ship it', c.id), message(4)]))
  expect(row('id3')).toBe(written)
  expect(row('id1').className).toMatch(/selected/)
  // By a receipt too, and it stays that row from then on.
  fireEvent.keyDown(window, { key: 'Escape' })
  const send = await c.write('Two')
  const two = rows().at(-1)!
  await send.receipt(5)
  c.hear()
  await (await c.next('groups.open')).answer(page([...range(1, 2), own(3), message(4), own(5, 'Two')]))
  expect(row('id5')).toBe(two)
  c.hear()
  await (await c.next('groups.open')).answer(page([...range(1, 2), own(3), message(4), own(5, 'Two'), message(6)]))
  expect(row('id5')).toBe(two)
  expect(row('id3')).toBe(written)
})

it('says nothing of a send the person removed, or of one of another channel', async () => {
  const c = await lost()
  c.hear()
  const open = await c.next('groups.open')
  fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
  const next = await c.write()
  await next.refuse('timeout')
  await open.answer(page([...range(1, 2), own(3, 'Ship it', c.id)]))
  // The removed one arrived. The one written since is another message, whatever its words.
  const again = await c.next('groups.history')
  expect(again.ids).toEqual([next.id])
  await again.answer(page([...range(1, 2), own(3)]))
  expect(shown()).toEqual(['id1', 'id2', 'id3', 'local'])
  expect(retry()).toBeInTheDocument()
  c.hear()
  await (await c.next('groups.open')).answer({ ...page([own(4, 'Ship it', next.id)]), channelId: 'other' })
  expect(retry()).toBeInTheDocument()
})

it.each(['signed out', 'lost'])('takes no word from a read that began before the person %s', async what => {
  const c = await lost()
  c.hear()
  const open = await c.next('groups.open')
  await act(async () => { if (what === 'lost') loseChannel('atlas', 'd'); else forgetUnconfirmedSends() })
  await open.answer(page([...range(1, 2), own(3, 'Ship it', c.id)]))
  expect(shown()).not.toContain('id3')
  if (what === 'lost') {
    // What was written stays, as what may not have been sent, until a read that is allowed says otherwise.
    expect(screen.getByLabelText('What you wrote')).toHaveValue('Ship it')
    c.hear()
    const allowed = await c.next('groups.open')
    expect(allowed.ids).toEqual([c.id])
    await allowed.answer(page([...range(1, 2), own(3, 'Ship it', c.id)]))
    expect(shown()).toEqual(['id1', 'id2', 'id3'])
    expect(retry()).toBeNull()
  } else {
    // Another person signs in and opens the channel: nothing of the last one's send is asked for.
    cleanup()
    c.view()
    const other = await c.next('groups.open')
    expect(other.ids).toBeUndefined()
    await other.answer(page([...range(1, 2), message(3, 'Ship it', 'sam')]))
    expect(shown()).toEqual(['id1', 'id2', 'id3'])
  }
})

it('takes no word from a refused read', async () => {
  const c = await lost()
  c.hear()
  await (await c.next('groups.open')).refuse('access_denied')
  expect(shown()).toEqual([])
  expect(screen.getByLabelText('What you wrote')).toHaveValue('Ship it')
  expect(screen.getByText('This message may not have been sent.')).toBeInTheDocument()
})
