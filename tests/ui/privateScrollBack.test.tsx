import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { forgetUnconfirmedSends } from '../../src/ui/groups/ChannelChat'
import { ChannelScreen } from '../../src/ui/groups/ChannelScreen'
import type { GroupSummary, Message } from '../../src/ui/groups/contract'
import type { Directory } from '../../src/ui/groups/useGroups'
import { atlasChat } from './atlasChat'
import { atlasPrivate } from './atlasPrivate'

/**
 * A private conversation reads older messages as the person scrolls up to them, as a channel does (#565): one page at a
 * time, keeping what is read in place, up to its start, and after a failure only with Retry. Answers that come too late
 * (the conversation closed, access changed, a refusal) show nothing. New messages move the view only at the end.
 */

const ROW = 50, VIEW = 300
// jsdom lays nothing out: in the private conversation each row is 50 high, in a view of 300 that scrolls no further
// than its end, as a browser does. The channel under it is left alone.
let at = 0
const own = (name: string, of: PropertyDescriptor) => {
  const before = Object.getOwnPropertyDescriptor(HTMLElement.prototype, name)
  Object.defineProperty(HTMLElement.prototype, name, { configurable: true, ...of })
  return () => { if (before) Object.defineProperty(HTMLElement.prototype, name, before); else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[name] }
}
let undo: (() => void)[] = []
const conversation = () => document.querySelector<HTMLElement>('[aria-label="Private conversation"] .mg-chat__timeline')
const isBox = (element: Element) => element === conversation()
const rows = () => [...conversation()?.querySelectorAll<HTMLElement>('.mg-msg') ?? []]
const most = () => Math.max(0, rows().length * ROW - VIEW)
beforeEach(() => {
  at = 0
  undo = [
    own('scrollHeight', { get(this: HTMLElement) { return isBox(this) ? rows().length * ROW : 0 } }),
    own('clientHeight', { get(this: HTMLElement) { return isBox(this) ? VIEW : 0 } }),
    own('scrollTop', { get(this: HTMLElement) { return isBox(this) ? Math.min(at, most()) : 0 }, set(this: HTMLElement, to: number) { if (isBox(this)) at = Math.max(0, Math.min(to, most())) } }),
    own('getBoundingClientRect', { value(this: HTMLElement) {
      const row = this.closest<HTMLElement>('.mg-msg')
      if (!row || !conversation()?.contains(row)) return new DOMRect(0, 0, 100, isBox(this) ? VIEW : 0)
      return new DOMRect(0, rows().indexOf(row) * ROW - Math.min(at, most()), 100, ROW)
    } }),
  ]
})
afterEach(() => {
  cleanup()
  forgetUnconfirmedSends()
  for (const back of undo) back()
})

const message = (n: number): Message => ({ messageId: `p1-${n}`, sequence: String(n), memberId: 'jo', text: `m${n}` })
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => message(from + i))
const box = () => conversation()!
const shown = () => rows().map(row => row.dataset.messageId)
/** Where a message is in the view, from its top; undefined when it is not drawn. */
const place = (n: number) => {
  const index = shown().indexOf(`p1-${n}`)
  return index < 0 ? undefined : index * ROW - box().scrollTop
}
/** The person scrolls to `top`. */
const scrollTo = (top: number) => act(async () => { box().scrollTop = top; fireEvent.scroll(box()) })
/** The browser tells of a move the chat made itself, as when a page came in above what is read. */
const moved = () => act(async () => { fireEvent.scroll(box()) })

type Page = { before: string; resolve(value: unknown): void; reject(reason: unknown): void }
/** A conversation of 300 messages; opening it gives the newest 20, and each older page waits for the test's answer. */
async function opened() {
  const sample = atlasPrivate(atlasChat({ readers: 'told' }))
  const { group, session } = sample
  const all = range(1, 300)
  const pages: Page[] = []
  const served = session.request
  session.request = (async (method, input) => {
    if (method === 'groups.private.open') return { groupId: group.groupId, channelId: 'd', head: all.at(-1)!.sequence, messages: structuredClone(all.slice(-20)) }
    if (method === 'groups.private.history') return new Promise((resolve, reject) => { pages.push({ before: (input as { before: string }).before, resolve, reject }) })
    return served(method, input)
  }) as typeof served
  const directory = (more: object = {}): Directory => ({
    session, sessionVersion: 1, signInCheck: 1, version: 1, groups: [group as GroupSummary], status: 'ready',
    current: () => true, canWrite: () => true, refresh: () => {}, revalidate: async () => undefined, ...more,
  } as Directory)
  const element = (more?: object) => <ChannelScreen directory={directory(more)} summary={group} target={{ groupId: 'atlas', channelId: 'd' }} show={() => {}} reload={() => {}} />
  const view = render(element())
  const open = async () => {
    fireEvent.click(await screen.findByRole('button', { name: /private repl/ }))
    await within(await screen.findByRole('dialog', { name: 'Private conversation' })).findByText('m300')
  }
  await open()
  /** The older page asked for before `before`, answered with `from` to `to` (none when `from` is past `to`). */
  const answer = async (from: number, to: number) => {
    const asked = pages.shift()!
    await act(async () => { asked.resolve({ groupId: group.groupId, channelId: 'd', head: '300', messages: from > to ? [] : range(from, to) }) })
    return asked.before
  }
  return { all, pages, open, answer, update: (more: object) => act(async () => { view.rerender(element(more)) }) }
}
const line = () => document.querySelector('[aria-label="Private conversation"] .mg-earlier')

it('opens at the newest message, and asks for one older page at a time as the person scrolls up', async () => {
  const c = await opened()
  expect(shown()).toEqual(range(281, 300).map(m => m.messageId))
  expect(box().scrollTop).toBe(most())
  // Far from the top is no reason to ask, nor is a move the chat made itself.
  await scrollTo(most() - 200)
  expect(c.pages).toHaveLength(0)
  await moved()
  expect(c.pages).toHaveLength(0)
  await scrollTo(100)
  expect(c.pages).toHaveLength(1)
  expect(within(line() as HTMLElement).getByRole('status').textContent).toBe('Loading earlier messages…')
  // While that page is on its way, scrolling on asks for nothing more.
  await scrollTo(50)
  await scrollTo(0)
  expect(c.pages).toHaveLength(1)
  expect(await c.answer(261, 280)).toBe('281')
  expect(shown()).toHaveLength(40)
  await scrollTo(100)
  expect(c.pages.map(p => p.before)).toEqual(['261'])
})

it('keeps the message read in place as an older page comes in above it', async () => {
  const c = await opened()
  await scrollTo(100)
  const before = place(283)
  await c.answer(261, 280)
  expect(shown()[0]).toBe('p1-261')
  expect(place(283)).toBe(before)
})

it('stops at the start of the conversation', async () => {
  const c = await opened()
  await scrollTo(100)
  await c.answer(1, 0)
  expect(line()).toBeNull()
  await scrollTo(50)
  await scrollTo(0)
  expect(c.pages).toHaveLength(0)
  expect(screen.queryByRole('button', { name: 'Load earlier messages' })).toBeNull()
})

it('after a failed page, asks again only with Retry', async () => {
  const c = await opened()
  await scrollTo(100)
  await act(async () => { c.pages.shift()!.reject({ code: 'timeout' }) })
  expect(line()?.textContent).toBe('Couldn’t load earlier messages · Retry')
  await scrollTo(50)
  await scrollTo(0)
  expect(c.pages).toHaveLength(0)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Retry' })) })
  expect(c.pages.map(p => p.before)).toEqual(['281'])
  await c.answer(261, 280)
  expect(shown()).toHaveLength(40)
  expect(screen.queryByText(/Couldn’t load earlier messages/)).toBeNull()
})

it('shows nothing of a page that answers after the conversation closed', async () => {
  const c = await opened()
  await scrollTo(100)
  fireEvent.click(within(screen.getByRole('dialog', { name: 'Private conversation' })).getByRole('button', { name: 'Back' }))
  await c.answer(261, 280)
  await c.open()
  expect(shown()).toEqual(range(281, 300).map(m => m.messageId))
  expect(line()?.textContent).not.toMatch(/Loading|Couldn’t/)
})

it('shows nothing of a page that answers after access may have changed, and reads anew on a refusal', async () => {
  const c = await opened()
  await scrollTo(100)
  await c.update({ accessHeard: 1 })
  await act(() => new Promise(resolve => setTimeout(resolve, 20)))
  await within(screen.getByRole('dialog', { name: 'Private conversation' })).findByText('m300')
  await c.answer(261, 280)
  expect(shown()).toEqual(range(281, 300).map(m => m.messageId))
  // Refused: not a failure to retry. The conversation is read anew, which shows whether it is still there.
  await scrollTo(most())
  await scrollTo(100)
  await act(async () => { c.pages.shift()!.reject({ code: 'not_available' }) })
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
  expect(screen.queryByText(/Couldn’t load earlier messages/)).toBeNull()
})

it('moves the view to a new message only at the end', async () => {
  const c = await opened()
  await scrollTo(most() - 200)
  const before = place(295)
  c.all.push(message(301))
  await c.update({ version: 2 })
  await within(box()).findByText('m301')
  expect(place(295)).toBe(before)
  await scrollTo(most())
  c.all.push(message(302))
  await c.update({ version: 3 })
  await within(box()).findByText('m302')
  expect(box().scrollTop).toBe(most())
  expect(c.pages).toHaveLength(0)
})
