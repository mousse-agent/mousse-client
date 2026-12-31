import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { bindGroupsScope, cachedMessages, chatKey, GROUPS_CACHE_MESSAGES, groupsCache } from '../../src/connection/groupsCache'
import { memoryThreadCacheBackend } from '../../src/connection/threadCache'
import { LONG_PRESS_MS } from '../../src/ui/components/MessageSelection'
import { ChannelChat, forgetUnconfirmedSends, loseChannel } from '../../src/ui/groups/ChannelChat'
import type { Message, Request } from '../../src/ui/groups/contract'
import { atlas, design } from './atlas'

/**
 * A chat reads older messages as the person scrolls up to them, a page at a time, with no cap on how many show (#437).
 * What decides it: the person's scroll (never the chat's own move), one page at a time, where the channel starts or
 * retention ends it, and answers that come too late (a failure, a refusal, a sign-out, another channel, the app left).
 */

const ROW = 50, VIEW = 300
// jsdom lays nothing out: each row is 50 high, in a view of 300 that scrolls no further than its end, as a browser does.
let at = 0
const own = (name: string, of: PropertyDescriptor) => {
  const before = Object.getOwnPropertyDescriptor(HTMLElement.prototype, name)
  Object.defineProperty(HTMLElement.prototype, name, { configurable: true, ...of })
  return () => { if (before) Object.defineProperty(HTMLElement.prototype, name, before); else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[name] }
}
let undo: (() => void)[] = []
const isBox = (element: Element) => element.classList.contains('mg-chat__timeline')
const rows = () => [...document.querySelectorAll<HTMLElement>('.mg-chat__timeline .mg-msg')]
const most = () => Math.max(0, rows().length * ROW - VIEW)
beforeEach(() => {
  at = 0
  undo = [
    own('scrollHeight', { get(this: HTMLElement) { return isBox(this) ? rows().length * ROW : 0 } }),
    own('clientHeight', { get(this: HTMLElement) { return isBox(this) ? VIEW : 0 } }),
    own('scrollTop', { get(this: HTMLElement) { return isBox(this) ? Math.min(at, most()) : 0 }, set(this: HTMLElement, to: number) { if (isBox(this)) at = Math.max(0, Math.min(to, most())) } }),
    own('getBoundingClientRect', { value(this: HTMLElement) {
      const row = this.closest<HTMLElement>('.mg-msg')
      if (!row || !row.closest('.mg-chat__timeline')) return new DOMRect(0, 0, 100, isBox(this) ? VIEW : 0)
      return new DOMRect(0, rows().indexOf(row) * ROW - Math.min(at, most()), 100, ROW)
    } }),
  ]
})
afterEach(() => {
  cleanup()
  forgetUnconfirmedSends()
  for (const back of undo) back()
  visible(true)
})

const message = (n: number): Message => ({ messageId: `id${n}`, sequence: String(n), memberId: 'jo', text: `m${n}` })
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => message(from + i))
const page = (messages: Message[], extra: { head?: string; floor?: string; channelId?: string } = {}) =>
  ({ groupId: 'atlas', channelId: 'd', head: messages.at(-1)?.sequence ?? '0', messages, ...extra })
/** An older page, from a computer whose newest message is 300. */
const older = (from: number, to: number, extra = {}) => page(range(from, to), { head: '300', ...extra })
const ids = (from: number, to: number) => range(from, to).map(m => m.messageId)
const shown = () => rows().map(row => row.dataset.messageId)
const box = () => document.querySelector<HTMLElement>('.mg-chat__timeline')!
/** Where a message is in the view, from its top; undefined when it is not drawn. */
const place = (n: number) => {
  const index = shown().indexOf(`id${n}`)
  return index < 0 ? undefined : index * ROW - box().scrollTop
}
/** The person scrolls to `top`. */
const scrollTo = (top: number) => act(async () => { box().scrollTop = top; fireEvent.scroll(box()) })
/** The browser tells of a move the chat made itself, as when a page came in above what is read. */
const moved = () => act(async () => { fireEvent.scroll(box()) })
const settle = () => act(() => new Promise(resolve => setTimeout(resolve, 20)))
function visible(on: boolean) {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (on ? 'visible' : 'hidden') })
  document.dispatchEvent(new Event('visibilitychange'))
}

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
  const view = render(<ChannelChat group={group} channel={design(group)} request={request} writable hear={(_g, _c, on) => { heard = on; return () => {} }} />)
  const next = async (method: string) => {
    let found: Asked | undefined
    await waitFor(() => { found = asked.find(a => a.method === method); expect(found).toBeDefined() })
    asked.splice(asked.indexOf(found!), 1)
    return { input: found!.input, answer: (value: unknown) => act(async () => found!.resolve(value)), refuse: (code: string) => act(async () => found!.reject({ code })) }
  }
  return {
    next, request, view, group,
    pages: () => asked.filter(a => a.method === 'groups.history').length,
    /** The chat hears of a message, and its read gives this page. */
    async read(messages: Message[], extra = {}) { heard(); await (await next('groups.open')).answer(page(messages, extra)) },
    saved: () => cachedMessages(scope.peek(chatKey('atlas', 'd')))?.map(m => m.messageId),
  }
}
/** A chat open on 251 to 300, at its end. */
async function opened(extra: { floor?: string } = {}) {
  const c = chat()
  await (await c.next('groups.open')).answer(page(range(251, 300), extra))
  await waitFor(() => expect(shown()).toEqual(ids(251, 300)))
  await settle()
  expect(c.pages()).toBe(0)
  return c
}
/** The person scrolls up to the top, and the chat asks for the page before `before`. */
async function toTop(c: ReturnType<typeof chat>, before: number) {
  await scrollTo(0)
  const asked = await c.next('groups.history')
  expect(asked.input).toEqual({ groupId: 'atlas', channelId: 'd', before: String(before), includeMeta: true })
  return asked
}

it('shows all 300 messages, a page of 50 at a time as the person scrolls up, without moving what they read', async () => {
  const c = await opened()
  for (let before = 251; before > 1; before -= 50) {
    const asked = await toTop(c, before)
    expect(await screen.findByText('Loading earlier messages…')).toBeInTheDocument()
    // One page at a time: scrolling on asks for no other.
    await scrollTo(50)
    await scrollTo(0)
    await settle()
    expect(c.pages()).toBe(0)
    expect(place(before)).toBe(0)
    await asked.answer(older(before - 50, before - 1))
    await waitFor(() => expect(shown()).toEqual(ids(before - 50, 300)))
    // What they read stays where it was: the page came in above it.
    expect(place(before)).toBe(0)
    expect(screen.queryByText('Loading earlier messages…')).toBeNull()
    // The browser tells of the chat's own move: that asks for nothing.
    await moved()
    await settle()
    expect(c.pages()).toBe(0)
  }
  expect(shown()).toHaveLength(300)
  // The channel starts at 1: nothing older is asked for, and nothing says messages were removed.
  await scrollTo(0)
  await settle()
  expect(c.pages()).toBe(0)
  expect(screen.queryByText('Older messages were removed.')).toBeNull()
  // The saved copy is only a cache: it keeps the newest messages, however far the person scrolled back.
  expect(GROUPS_CACHE_MESSAGES).toBe(100)
  expect(c.saved()).toEqual(ids(201, 300))
}, 30_000)

it('asks for no older page before the computer answered, nor away from the top', async () => {
  const c = chat()
  // Only saved messages, or none, until the computer answers.
  await scrollTo(0)
  await settle()
  expect(c.pages()).toBe(0)
  await (await c.next('groups.open')).answer(page(range(251, 300)))
  await waitFor(() => expect(shown()).toEqual(ids(251, 300)))
  // A scroll up far from the top asks nothing yet; one down near it neither (above, after each page).
  await scrollTo(1500)
  await settle()
  expect(c.pages()).toBe(0)
})

it('keeps everything shown when a page fails, and asks again only on Retry', async () => {
  const c = await opened()
  await (await toTop(c, 251)).refuse('unavailable')
  expect(await screen.findByText('Couldn’t load earlier messages')).toBeInTheDocument()
  expect(shown()).toEqual(ids(251, 300))
  // Scrolling on says nothing more and asks nothing.
  await scrollTo(100)
  await scrollTo(0)
  await settle()
  expect(c.pages()).toBe(0)
  expect(screen.getAllByText('Couldn’t load earlier messages')).toHaveLength(1)
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  const again = await c.next('groups.history')
  expect(again.input.before).toBe('251')
  expect(screen.getByText('Loading earlier messages…')).toBeInTheDocument()
  await again.answer(older(201, 250))
  await waitFor(() => expect(shown()).toEqual(ids(201, 300)))
  expect(screen.queryByText('Couldn’t load earlier messages')).toBeNull()
})

it('shows no page that does not join what is shown with no gap, and says it could not load', async () => {
  const c = await opened()
  // 190 to 240 leaves 241 to 250 out.
  await (await toTop(c, 251)).answer(older(190, 240))
  expect(await screen.findByText('Couldn’t load earlier messages')).toBeInTheDocument()
  expect(shown()).toEqual(ids(251, 300))
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  // Nor one from another channel.
  await (await c.next('groups.history')).answer(page(range(201, 250), { head: '300', channelId: 'g' }))
  expect(await screen.findByText('Couldn’t load earlier messages')).toBeInTheDocument()
  expect(shown()).toEqual(ids(251, 300))
})

it('reads the channel anew when a page is refused, and goes on once that read shows the channel is still there', async () => {
  const c = await opened()
  await (await toTop(c, 251)).refuse('access_denied')
  // The refusal decides nothing by itself: what shows stays while the channel is read anew, and no page is asked meanwhile.
  const read = await c.next('groups.open')
  expect(shown()).toEqual(ids(251, 300))
  expect(screen.queryByText(/You can’t post here any more/)).toBeNull()
  await scrollTo(100)
  await scrollTo(0)
  await settle()
  expect(c.pages()).toBe(0)
  await read.answer(page(range(251, 300)))
  await scrollTo(100)
  await (await toTop(c, 251)).answer(older(201, 250))
  await waitFor(() => expect(shown()).toEqual(ids(201, 300)))
})

it('drops everything shown when a page is refused and the read after it is refused too', async () => {
  const c = await opened()
  await (await toTop(c, 251)).refuse('access_denied')
  await (await c.next('groups.open')).refuse('access_denied')
  expect(await screen.findByText(/You can’t post here any more/)).toBeInTheDocument()
  expect(shown()).toEqual([])
  await waitFor(() => expect(c.saved()).toBeUndefined())
  expect(screen.queryByText('Loading earlier messages…')).toBeNull()
})

it('shows nothing of a page answered after a refusal of the channel came from elsewhere', async () => {
  const c = await opened()
  const late = await toTop(c, 251)
  act(() => loseChannel('atlas', 'd'))
  expect(await screen.findByText(/You can’t post here any more/)).toBeInTheDocument()
  await late.answer(older(201, 250))
  await settle()
  expect(shown()).toEqual([])
})

it('shows nothing of a page answered after a sign-out', async () => {
  const c = await opened()
  const late = await toTop(c, 251)
  act(() => forgetUnconfirmedSends())
  await late.answer(older(201, 250))
  await settle()
  expect(shown()).toEqual(ids(251, 300))
  expect(c.saved()).toEqual(ids(251, 300))
  expect(screen.queryByText('Loading earlier messages…')).toBeNull()
})

it('shows nothing of a page answered after another channel opened', async () => {
  const c = await opened()
  const late = await toTop(c, 251)
  // A channel opens in a chat of its own, as the app keys each one.
  c.view.rerender(<ChannelChat key="g" group={c.group} channel={{ ...design(c.group), channelId: 'g', name: 'general' }} request={c.request} writable />)
  await late.answer(older(201, 250))
  await settle()
  expect(shown()).toEqual([])
  expect(c.saved()).toEqual(ids(251, 300))
})

it('shows nothing of a page answered after the app left the screen, and reads it again on the next scroll', async () => {
  const c = await opened()
  const late = await toTop(c, 251)
  act(() => visible(false))
  await late.answer(older(201, 250))
  await settle()
  expect(shown()).toEqual(ids(251, 300))
  expect(screen.queryByText('Loading earlier messages…')).toBeNull()
  expect(screen.queryByText('Couldn’t load earlier messages')).toBeNull()
  act(() => visible(true))
  await scrollTo(100)
  await (await toTop(c, 251)).answer(older(201, 250))
  await waitFor(() => expect(shown()).toEqual(ids(201, 300)))
})

it('stops at what retention removed, and says so', async () => {
  const c = await opened({ floor: '220' })
  await (await toTop(c, 251)).answer(older(221, 250, { floor: '220' }))
  await waitFor(() => expect(shown()).toEqual(ids(221, 300)))
  expect(await screen.findByText('Older messages were removed.')).toBeInTheDocument()
  await moved()
  await scrollTo(0)
  await settle()
  expect(c.pages()).toBe(0)
})

it('removes at once what retention removed since, from what is shown and the saved copy', async () => {
  const c = await opened()
  await (await toTop(c, 251)).answer(older(201, 250))
  await waitFor(() => expect(shown()).toEqual(ids(201, 300)))
  await moved()
  // Retention moved up to 260 meanwhile: the page has nothing, and what it covers goes.
  await (await toTop(c, 201)).answer(older(1, 0, { floor: '260' }))
  await waitFor(() => expect(shown()).toEqual(ids(261, 300)))
  expect(screen.getByText('Older messages were removed.')).toBeInTheDocument()
  expect(c.saved()).toEqual(ids(261, 300))
})

it('stops at an empty page: the channel starts there', async () => {
  const c = await opened()
  await (await toTop(c, 251)).answer(older(1, 0))
  await settle()
  expect(shown()).toEqual(ids(251, 300))
  await scrollTo(100)
  await scrollTo(0)
  await settle()
  expect(c.pages()).toBe(0)
  expect(screen.queryByText('Older messages were removed.')).toBeNull()
})

it('joins a page under a newer message that came while it was on its way', async () => {
  const c = await opened()
  const asked = await toTop(c, 251)
  await c.read(range(251, 301))
  await waitFor(() => expect(shown()).toEqual(ids(251, 301)))
  await asked.answer(older(201, 250))
  await waitFor(() => expect(shown()).toEqual(ids(201, 301)))
  expect(c.saved()).toEqual(ids(202, 301))
})

it('lets a gap fill read older pages alone: a page on its way then shows nothing, and none is asked during the fill', async () => {
  const c = await opened()
  const asked = await toTop(c, 251)
  // A newer read does not connect: the gap fill reads its own older pages.
  await c.read(range(320, 330))
  const fill = await c.next('groups.history')
  expect(fill.input.before).toBe('320')
  await asked.answer(older(201, 250))
  await settle()
  expect(shown()).not.toContain('id201')
  await scrollTo(100)
  await scrollTo(0)
  await settle()
  expect(c.pages()).toBe(0)
  await fill.answer(page(range(301, 319), { head: '330' }))
  await waitFor(() => expect(shown()).toEqual(ids(251, 330)))
})

it('loads older messages with a keyboard or screen reader, from a button that shows only with focus', async () => {
  const c = await opened()
  const load = screen.getByRole('button', { name: 'Load earlier messages' })
  expect(load.className).toBe('mg-earlier__load')
  fireEvent.click(load)
  expect(screen.getByText('Loading earlier messages…').closest('[role="status"]')).not.toBeNull()
  await (await c.next('groups.history')).answer(older(201, 250))
  await waitFor(() => expect(shown()).toEqual(ids(201, 300)))
})

it('asks for older messages on a wheel or drag at the top of a chat too short to scroll', async () => {
  const c = chat()
  await (await c.next('groups.open')).answer(page(range(299, 300)))
  await waitFor(() => expect(shown()).toEqual(ids(299, 300)))
  fireEvent.wheel(box(), { deltaY: 40 })
  await settle()
  expect(c.pages()).toBe(0)
  fireEvent.wheel(box(), { deltaY: -40 })
  await (await c.next('groups.history')).answer(older(297, 298))
  await waitFor(() => expect(shown()).toEqual(ids(297, 300)))
  // A drag upwards is no reading back; one downwards is.
  fireEvent.touchStart(box(), { touches: [{ clientY: 140 }] })
  fireEvent.touchMove(box(), { touches: [{ clientY: 100 }] })
  await settle()
  expect(c.pages()).toBe(0)
  fireEvent.touchMove(box(), { touches: [{ clientY: 160 }] })
  expect((await c.next('groups.history')).input.before).toBe('297')
})

it('shows Go to latest once the person scrolls up, and hides it at the newest message, by a tap or by scrolling', async () => {
  const c = await opened()
  const jump = () => screen.queryByRole('button', { name: 'Go to latest' })
  expect(jump()).toBeNull()
  await scrollTo(most() - 200)
  fireEvent.click(await screen.findByRole('button', { name: 'Go to latest' }))
  expect(box().scrollTop).toBe(most())
  expect(jump()).toBeNull()
  await scrollTo(most() - 200)
  expect(jump()).not.toBeNull()
  await scrollTo(most())
  expect(jump()).toBeNull()
  // Neither shows it nor reads older pages: the newest are a scroll away from the top.
  expect(c.pages()).toBe(0)
})

it('hides Go to latest once a taller view brings the newest message into sight with no scroll to say so', async () => {
  const resized: (() => void)[] = []
  vi.stubGlobal('ResizeObserver', class { constructor(done: () => void) { resized.push(done) } observe() {} disconnect() {} })
  try {
    await opened()
    await scrollTo(most() - 200)
    expect(screen.getByRole('button', { name: 'Go to latest' })).toBeInTheDocument()
    // The keyboard closes: the browser shows the end and tells of no scroll.
    at = most()
    await act(async () => { for (const done of resized) done() })
    expect(screen.queryByRole('button', { name: 'Go to latest' })).toBeNull()
  } finally {
    vi.unstubAllGlobals()
  }
})

it('hides Go to latest while a message is held, as a tap outside it only lets go of it', async () => {
  await opened()
  await scrollTo(most() - 200)
  expect(screen.getByRole('button', { name: 'Go to latest' })).toBeInTheDocument()
  const words = screen.getByText('m293')
  vi.useFakeTimers()
  fireEvent.touchStart(words, { touches: [{ identifier: 0, clientX: 80, clientY: 80 }] })
  act(() => { vi.advanceTimersByTime(LONG_PRESS_MS + 10) })
  fireEvent.touchEnd(words, { touches: [], changedTouches: [{ identifier: 0 }] })
  vi.useRealTimers()
  expect(screen.getByRole('toolbar', { name: 'Message actions' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Go to latest' })).toBeNull()
})
