import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { bindGroupsScope, cachedMessages, chatKey, groupsCache } from '../../src/connection/groupsCache'
import { memoryThreadCacheBackend } from '../../src/connection/threadCache'
import { ChannelChat, forgetUnconfirmedSends } from '../../src/ui/groups/ChannelChat'
import type { Message, Request } from '../../src/ui/groups/contract'
import { GAP_MS, GAP_SHOW_MS, SHOWN_MESSAGES } from '../../src/ui/groups/history'
import { atlas, design } from './atlas'

/**
 * Where a person reads while a chat closes a gap. What decides it: where they are (at the end, scrolled up, back at the
 * end, scrolling meanwhile), what is selected, what comes (a new message, the moment's end, pages that connect or never
 * do), and what is gone for good (retention, a restored server, a refusal, a sign-out).
 */

const ROW = 50, VIEW = 300
let view = VIEW
// jsdom lays nothing out: each row is 50 high, in a view of 300 (unless a test resizes it) that scrolls no further than its end, as a browser does.
let at = 0
const own = (name: string, of: PropertyDescriptor) => {
  const before = Object.getOwnPropertyDescriptor(HTMLElement.prototype, name)
  Object.defineProperty(HTMLElement.prototype, name, { configurable: true, ...of })
  return () => { if (before) Object.defineProperty(HTMLElement.prototype, name, before); else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[name] }
}
let undo: (() => void)[] = []
const isBox = (element: Element) => element.classList.contains('mg-chat__timeline')
const rows = () => [...document.querySelectorAll<HTMLElement>('.mg-chat__timeline .mg-msg')]
const most = () => Math.max(0, rows().length * ROW - view)
beforeEach(() => {
  at = 0
  view = VIEW
  undo = [
    own('scrollHeight', { get(this: HTMLElement) { return isBox(this) ? rows().length * ROW : 0 } }),
    own('clientHeight', { get(this: HTMLElement) { return isBox(this) ? view : 0 } }),
    own('scrollTop', { get(this: HTMLElement) { return isBox(this) ? Math.min(at, most()) : 0 }, set(this: HTMLElement, to: number) { if (isBox(this)) at = Math.max(0, Math.min(to, most())) } }),
    own('getBoundingClientRect', { value(this: HTMLElement) {
      const row = this.closest<HTMLElement>('.mg-msg')
      if (!row || !row.closest('.mg-chat__timeline')) return new DOMRect(0, 0, 100, isBox(this) ? view : 0)
      return new DOMRect(0, rows().indexOf(row) * ROW - Math.min(at, most()), 100, ROW)
    } }),
  ]
  // Select text measures the words it starts with: they are where their row is.
  Object.assign(Range.prototype, {
    getBoundingClientRect(this: Range) { return this.startContainer.parentElement!.getBoundingClientRect() },
    getClientRects: () => [],
  })
  undo.push(() => { for (const name of ['getBoundingClientRect', 'getClientRects'] as const) delete (Range.prototype as Partial<Range>)[name] })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], shouldAdvanceTime: true })
})
afterEach(() => {
  cleanup()
  forgetUnconfirmedSends()
  vi.useRealTimers()
  for (const back of undo) back()
})

const message = (n: number): Message => ({ messageId: `id${n}`, sequence: String(n), memberId: 'jo', text: `m${n}` })
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => message(from + i))
const page = (messages: Message[], extra: { head?: string; floor?: string } = {}) =>
  ({ groupId: 'atlas', channelId: 'd', head: messages.at(-1)?.sequence ?? '0', messages, ...extra })
const ids = (from: number, to: number) => range(from, to).map(m => m.messageId)
const shown = () => rows().map(row => row.dataset.messageId)
const box = () => document.querySelector<HTMLElement>('.mg-chat__timeline')!
/** Where a message is in the view, from its top; undefined when it is not drawn. */
const place = (n: number) => {
  const index = shown().indexOf(`id${n}`)
  return index < 0 ? undefined : index * ROW - box().scrollTop
}
const scrollTo = (top: number) => act(async () => { box().scrollTop = top; fireEvent.scroll(box()) })
const atEnd = () => box().scrollTop === most()
const ahead = (ms: number) => act(async () => { vi.advanceTimersByTime(ms) })

type Asked = { method: string; input: Record<string, unknown>; resolve(value: unknown): void; reject(reason: unknown): void }
/** A chat whose every answer the test gives by hand. */
function chat() {
  const asked: Asked[] = []
  const request = vi.fn((method: string, input: Record<string, unknown>) =>
    new Promise((resolve, reject) => { asked.push({ method, input, resolve, reject }) })) as unknown as Request
  const scope = groupsCache(memoryThreadCacheBackend()).scope('acct', `node${Math.random()}`)
  bindGroupsScope(request, scope)
  let heard!: () => void
  const group = atlas()
  render(<ChannelChat group={group} channel={design(group)} request={request} writable hear={(_g, _c, on) => { heard = on; return () => {} }} />)
  const next = async (method: string) => {
    let found: Asked | undefined
    await waitFor(() => { found = asked.find(a => a.method === method); expect(found).toBeDefined() })
    asked.splice(asked.indexOf(found!), 1)
    return { input: found!.input, answer: (value: unknown) => act(async () => found!.resolve(value)), refuse: (code: string) => act(async () => found!.reject({ code })) }
  }
  return {
    next,
    /** The chat hears of a message, and its read gives this page. */
    async read(messages: Message[], extra = {}) { heard(); await (await next('groups.open')).answer(page(messages, extra)) },
    saved: () => cachedMessages(scope.peek(chatKey('atlas', 'd')))?.map(m => m.messageId),
  }
}
/** 1 to 20 shown, message 6 at the top of the view, and a gap to 60–65 being filled. */
async function reading(top = 250) {
  const c = chat()
  await (await c.next('groups.open')).answer(page(range(1, 20)))
  await waitFor(() => expect(shown()).toHaveLength(20))
  expect(atEnd()).toBe(true)
  await scrollTo(top)
  await c.read(range(60, 65))
  return c
}
const older = (from: number, to: number, extra = {}) => page(range(from, to), { head: '65', ...extra })

it('keeps the message a person reads where it is through a new message, the moment’s end and the pages that connect', async () => {
  const c = await reading()
  const first = await c.next('groups.history')
  expect(place(6)).toBe(0)
  await c.read(range(60, 66))
  expect(place(6)).toBe(0)
  await ahead(GAP_SHOW_MS)
  expect(place(6)).toBe(0)
  // Nothing says the two are one conversation yet.
  expect(shown()).toEqual(ids(1, 20))
  // They read on meanwhile.
  await scrollTo(330)
  expect(place(7)).toBe(-30)
  await first.answer(older(40, 59))
  await (await c.next('groups.history')).answer(older(19, 39))
  await waitFor(() => expect(shown()).toEqual(ids(1, 66)))
  expect(place(7)).toBe(-30)
  expect(c.saved()).toEqual(ids(1, 66))
  // And an ordinary new message after it.
  await c.read(range(60, 67))
  expect(shown()).toHaveLength(67)
  expect(place(7)).toBe(-30)
})

it('keeps the place when older messages come in above it', async () => {
  const c = chat()
  // The newest page shows alone while the gap to what was shown is filled; the person scrolls up in it.
  await (await c.next('groups.open')).answer(page(range(1, 5)))
  await c.read(range(50, 65))
  const first = await c.next('groups.history')
  await ahead(GAP_SHOW_MS)
  expect(shown()).toEqual(ids(50, 65))
  await scrollTo(120)
  expect(place(53)).toBe(30)
  await first.answer(older(6, 49))
  await waitFor(() => expect(shown()).toEqual(ids(1, 65)))
  expect(place(53)).toBe(30)
})

it('follows new messages at the end, and again once the person came back to it', async () => {
  const c = await reading(700)
  const first = await c.next('groups.history')
  await c.read(range(60, 66))
  expect(shown()).toEqual(ids(60, 66))
  expect(atEnd()).toBe(true)
  await first.answer(older(5, 59))
  await waitFor(() => expect(shown()).toEqual(ids(1, 66)))
  expect(atEnd()).toBe(true)
  await scrollTo(1000)
  await c.read(range(60, 67))
  expect(place(21)).toBe(0)
  await scrollTo(most())
  await c.read(range(60, 68))
  expect(atEnd()).toBe(true)
})

it('shows the newest messages once the person reaches the end of what they read, never the two as one', async () => {
  const c = await reading()
  await c.next('groups.history')
  await ahead(GAP_SHOW_MS)
  await scrollTo(500)
  expect(shown()).toEqual(ids(1, 20))
  await scrollTo(most())
  expect(shown()).toEqual(ids(60, 65))
  expect(atEnd()).toBe(true)
})

it('keeps the place also when the pages never connect, and reads on from the newest', async () => {
  const c = await reading()
  const first = await c.next('groups.history')
  await ahead(GAP_MS)
  await first.answer(older(40, 59))
  expect(shown()).toEqual(ids(1, 20))
  expect(place(6)).toBe(0)
  expect(c.saved()).toEqual(ids(60, 65))
  await c.read(range(62, 66))
  expect(place(6)).toBe(0)
  expect(c.saved()).toEqual(ids(60, 66))
  await scrollTo(most())
  expect(shown()).toEqual(ids(60, 66))
})

it('keeps what is selected, by a long press or for its words, until the person lets go', async () => {
  const c = await reading(700)
  const first = await c.next('groups.history')
  fireEvent.click(rows()[17]!.querySelector('button')!)
  expect(rows()[17]!.className).toMatch(/selected/)
  await c.read(range(60, 66))
  await ahead(GAP_SHOW_MS)
  expect(rows()[17]!.dataset.messageId).toBe('id18')
  expect(rows()[17]!.className).toMatch(/selected/)
  const before = place(18)
  fireEvent.click(screen.getByRole('button', { name: /select text/i }))
  await waitFor(() => expect(String(getSelection())).toBe('m18'))
  await first.answer(older(18, 59))
  await waitFor(() => expect(shown()).toEqual(ids(1, 66)))
  expect(place(18)).toBe(before)
  expect(String(getSelection())).toBe('m18')
})

it('goes to the end once a selection made there ends with the pages still missing', async () => {
  const c = await reading(700)
  await c.next('groups.history')
  fireEvent.click(rows()[17]!.querySelector('button')!)
  await c.read(range(60, 66))
  expect(shown()).toEqual(ids(1, 20))
  await act(async () => { fireEvent.keyDown(window, { key: 'Escape' }) })
  expect(shown()).toEqual(ids(60, 66))
  expect(atEnd()).toBe(true)
})

it('takes away at once what retention removed of what is read, and shows the nearest message left', async () => {
  const c = await reading()
  await c.next('groups.history')
  await ahead(GAP_SHOW_MS)
  await c.read(range(60, 66), { floor: '4' })
  expect(shown()).toEqual(ids(5, 20))
  expect(place(6)).toBe(0)
  await c.read(range(60, 67), { floor: '8' })
  expect(shown()).toEqual(ids(9, 20))
  expect(place(9)).toBe(0)
  await c.read(range(60, 68), { floor: '30' })
  expect(shown()).toEqual(ids(60, 68))
  expect(atEnd()).toBe(true)
})

it('keeps nothing of another history: a server restored from a backup, or another message in its place', async () => {
  const c = await reading()
  await c.next('groups.history')
  await ahead(GAP_SHOW_MS)
  await c.read([], { head: '0' })
  expect(shown()).not.toContain('id6')
  cleanup(); forgetUnconfirmedSends()
  const d = await reading()
  const first = await d.next('groups.history')
  await ahead(GAP_SHOW_MS)
  await first.answer(page([{ ...message(3), messageId: 'other' }, ...range(4, 59)], { head: '65' }))
  expect(shown()).not.toContain('id6')
})

it('takes everything away for a refusal while the place is kept, and brings none of it back', async () => {
  const c = await reading()
  const first = await c.next('groups.history')
  await ahead(GAP_SHOW_MS)
  expect(place(6)).toBe(0)
  await first.refuse('access_denied')
  await (await c.next('groups.open')).refuse('access_denied')
  expect(await screen.findByText(/You can’t post here any more/)).toBeInTheDocument()
  expect(shown()).toEqual([])
  expect(c.saved()).toBeUndefined()
  // Allowed again: the newest messages, at their end.
  await c.read(range(60, 70))
  expect(shown()).toEqual(ids(60, 70))
  expect(atEnd()).toBe(true)
})

it('goes to the end for a message sent while scrolled up, with the newest messages above it', async () => {
  const c = await reading()
  await c.next('groups.history')
  await ahead(GAP_SHOW_MS)
  fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: 'Mine' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  expect(shown().slice(0, 6)).toEqual(ids(60, 65))
  expect(shown()).toHaveLength(7)
  expect(atEnd()).toBe(true)
  await (await c.next('groups.send')).refuse('timeout')
  expect(await screen.findByRole('button', { name: 'Retry' })).toBeInTheDocument()
  expect(atEnd()).toBe(true)
})

it('keeps the oldest message while it is read, also when a full chat makes room for a new one', async () => {
  const c = chat()
  await (await c.next('groups.open')).answer(page(range(1, SHOWN_MESSAGES)))
  await waitFor(() => expect(shown()).toHaveLength(SHOWN_MESSAGES))
  await scrollTo(10)
  await c.read(range(200, SHOWN_MESSAGES + 1))
  expect(place(1)).toBe(-10)
  // Past it, the new one is there without a move.
  await scrollTo(120)
  expect(shown()).toEqual(ids(2, SHOWN_MESSAGES + 1))
  expect(place(3)).toBe(-20)
})

it('keeps a selected message that is out of sight, also when a full chat makes room for a new one', async () => {
  const c = chat()
  await (await c.next('groups.open')).answer(page(range(1, SHOWN_MESSAGES)))
  await waitFor(() => expect(shown()).toHaveLength(SHOWN_MESSAGES))
  await scrollTo(0)
  fireEvent.click(rows()[0]!.querySelector('button')!)
  await scrollTo(500)
  await c.read(range(200, SHOWN_MESSAGES + 1))
  expect(place(11)).toBe(0)
  expect(rows()[0]!.dataset.messageId).toBe('id1')
  expect(rows()[0]!.className).toMatch(/selected/)
  // Let go of, nothing they see is missing from the newer list: it shows without a move.
  await act(async () => { fireEvent.keyDown(window, { key: 'Escape' }) })
  expect(shown()).toEqual(ids(2, SHOWN_MESSAGES + 1))
  expect(place(11)).toBe(0)
})

/** The view gets another height, as when the keyboard goes. The browser scrolls no further than the end, and says so only if that moved it. */
function resizable() {
  const all = new Set<{ told: () => void; of: Set<Element> }>()
  vi.stubGlobal('ResizeObserver', class {
    #own
    constructor(told: () => void) { this.#own = { told, of: new Set<Element>() }; all.add(this.#own) }
    observe(element: Element) { this.#own.of.add(element) }
    disconnect() { all.delete(this.#own) }
  })
  undo.push(() => vi.unstubAllGlobals())
  return {
    to: (height: number) => act(async () => { view = height; for (const { told, of } of [...all]) if (of.has(box())) told() }),
    rowsChanged: () => act(async () => { for (const { told, of } of [...all]) if (of.has(document.querySelector('.mg-messages')!)) told() }),
  }
}

it.each([20, 3])('keeps the place of someone who scrolled up only %i px, through a gap and for an ordinary new message', async up => {
  const c = await reading(700 - up)
  const first = await c.next('groups.history')
  await c.read(range(60, 66))
  await ahead(GAP_SHOW_MS)
  expect(shown()).toEqual(ids(1, 20))
  expect(place(15)).toBe(up)
  await first.answer(older(19, 59))
  await waitFor(() => expect(shown()).toEqual(ids(1, 66)))
  expect(place(15)).toBe(up)
  // An ordinary one, from a little above the new end.
  await scrollTo(most() - up)
  expect(place(61)).toBe(up)
  await c.read(range(60, 67))
  expect(place(61)).toBe(up)
  // Back at the end, the next is followed.
  await scrollTo(most())
  await c.read(range(60, 68))
  expect(atEnd()).toBe(true)
})

it('takes a rounding of the scroll position for the end, and a slow scroll away from it for leaving', async () => {
  const c = await reading(699)
  await c.read(range(60, 66))
  expect(shown()).toEqual(ids(60, 66))
  expect(atEnd()).toBe(true)
  for (const up of [1, 2, 3, 4]) await scrollTo(most() - up)
  const before = place(62)
  await c.read(range(60, 67))
  expect(place(62)).toBe(before)
})

it('shows the newest messages at once when what retention left of what is read fits the view', async () => {
  const c = await reading(0)
  await (await c.next('groups.history')).refuse('offline')
  expect(place(1)).toBe(0)
  await c.read(range(60, 66), { floor: '18' })
  expect(shown()).toEqual(ids(60, 66))
  expect(atEnd()).toBe(true)
})

it('keeps a selected message that fits the view, and shows the newest once it is let go', async () => {
  const size = resizable()
  const c = await reading(0)
  await (await c.next('groups.history')).refuse('offline')
  fireEvent.click(rows()[19]!.querySelector('button')!)
  await c.read(range(60, 66), { floor: '18' })
  expect(shown()).toEqual(ids(19, 20))
  await size.to(200)
  await size.rowsChanged()
  expect(shown()).toEqual(ids(19, 20))
  expect(rows()[1]!.className).toMatch(/selected/)
  await act(async () => { fireEvent.keyDown(window, { key: 'Escape' }) })
  expect(shown()).toEqual(ids(60, 66))
  expect(atEnd()).toBe(true)
})

it('shows the newest messages once a taller view, or shorter rows, leave nothing to scroll to', async () => {
  const size = resizable()
  const c = await reading(0)
  await (await c.next('groups.history')).refuse('offline')
  await c.read(range(60, 66), { floor: '12' })
  // 8 rows of 50 in 300: still to be read.
  expect(shown()).toEqual(ids(13, 20))
  await size.to(350)
  expect(shown()).toEqual(ids(13, 20))
  await size.to(400)
  expect(shown()).toEqual(ids(60, 66))
  cleanup(); forgetUnconfirmedSends()
  view = VIEW
  const d = await reading(0)
  await (await d.next('groups.history')).refuse('offline')
  await d.read(range(60, 66), { floor: '12' })
  await size.rowsChanged()
  expect(shown()).toEqual(ids(13, 20))
  // A long message folded again: only the rows are shorter now.
  view = 400
  await size.rowsChanged()
  expect(shown()).toEqual(ids(60, 66))
})
