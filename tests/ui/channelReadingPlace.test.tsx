import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { forgetUnconfirmedSends } from '../../src/ui/groups/ChannelChat'
import { worldChat } from './worldChat'

vi.mock('../../src/ui/groups/groupOutbox', () => import('./impatientOutbox'))

/**
 * Where a person reads. What decides it: where they are (at the end, scrolled up, back at the end), what is selected, what
 * comes (a message, older ones, one above that changes its height, a name over the message itself), live updates that begin anew further on, and what is
 * gone for good (retention, a restored server, a refusal).
 */

const LINE = 50, VIEW = 300
// jsdom lays nothing out: each line of a message is 50 high, in a view of 300 that scrolls no further than its end, as a
// browser does.
let at = 0
const own = (name: string, of: PropertyDescriptor) => {
  const before = Object.getOwnPropertyDescriptor(HTMLElement.prototype, name)
  Object.defineProperty(HTMLElement.prototype, name, { configurable: true, ...of })
  return () => { if (before) Object.defineProperty(HTMLElement.prototype, name, before); else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[name] }
}
let undo: (() => void)[] = []
/** The heights of the line with who wrote a message, and of the one with its replies. Looked for only where a test has them: a long chat asks often. */
let name = 0, replies = 0
const isBox = (element: Element) => element.classList.contains('mg-chat__timeline')
const rows = () => [...document.querySelectorAll<HTMLElement>('.mg-chat__timeline .mg-msg')]
const named = (row: HTMLElement) => (name && row.querySelector('.mg-msg__by') ? name : 0)
const tall = (row: HTMLElement) => named(row) + LINE * (row.querySelector('.mg-msg__text')?.textContent?.split('\n').length ?? 1) + (replies && row.querySelector('.mg-replies') ? replies : 0)
const height = (all = rows()) => all.reduce((sum, row) => sum + tall(row), 0)
const topOf = (row: HTMLElement) => { const all = rows(); return height(all.slice(0, all.indexOf(row))) }
const most = () => Math.max(0, height() - VIEW)
beforeEach(() => {
  at = name = replies = 0
  undo = [
    own('scrollHeight', { get(this: HTMLElement) { return isBox(this) ? height() : 0 } }),
    own('clientHeight', { get(this: HTMLElement) { return isBox(this) ? VIEW : 0 } }),
    own('scrollTop', { get(this: HTMLElement) { return isBox(this) ? Math.min(at, most()) : 0 }, set(this: HTMLElement, to: number) { if (isBox(this)) at = Math.max(0, Math.min(to, most())) } }),
    own('getBoundingClientRect', { value(this: HTMLElement) {
      const row = this.closest<HTMLElement>('.mg-msg')
      if (!row || !row.closest('.mg-chat__timeline')) return new DOMRect(0, 0, 100, isBox(this) ? VIEW : 0)
      const over = this === row ? 0 : named(row)
      return new DOMRect(0, topOf(row) - Math.min(at, most()) + over, 100, tall(row) - over)
    } }),
  ]
  // Select text measures the words it starts with: they are where their row is.
  Object.assign(Range.prototype, {
    getBoundingClientRect(this: Range) { return this.startContainer.parentElement!.getBoundingClientRect() },
    getClientRects: () => [],
  })
  undo.push(() => { for (const name of ['getBoundingClientRect', 'getClientRects'] as const) delete (Range.prototype as Partial<Range>)[name] })
})
afterEach(() => {
  cleanup()
  forgetUnconfirmedSends()
  for (const back of undo) back()
})

const ids = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `id${from + i}`)
const numbers = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i)
const shown = () => rows().map(row => row.dataset.messageId)
const box = () => document.querySelector<HTMLElement>('.mg-chat__timeline')!
/** Where a message is in the view, from its top; undefined when it is not drawn. */
const place = (n: number) => {
  const row = rows().find(one => one.dataset.messageId === `id${n}`)
  return row && topOf(row) - box().scrollTop
}
const scrollTo = (top: number) => act(async () => { box().scrollTop = top; fireEvent.scroll(box()) })
const atEnd = () => box().scrollTop === most()
const letGo = () => act(async () => { fireEvent.keyDown(window, { key: 'Escape' }) })

/** 1 to `count` shown and kept up to date, scrolled to `top`: with 250, message 6 is at the top of the view. */
async function reading(top = 250, count = 20) {
  const c = worldChat({ count, most: Math.max(20, count) })
  await c.open()
  await c.live()
  expect(shown()).toEqual(ids(1, count))
  expect(atEnd()).toBe(true)
  await scrollTo(top)
  return c
}

it('moves nothing for a person who reads further up: not for a new message, nor for one above that gets longer or shorter', async () => {
  const c = await reading()
  await c.say(21)
  expect([place(6), shown().length]).toEqual([0, 21])
  await scrollTo(330)
  expect(place(7)).toBe(-30)
  await c.does(() => c.world.by('Sam', c.where, 'edit', { messageId: 'id2', text: 'm2\nand a second line\nand a third' }))
  expect([place(7), box().scrollTop]).toEqual([-30, 430])
  await c.does(() => c.world.by('Sam', c.where, 'remove', { messageId: 'id2' }))
  expect(shown()).not.toContain('id2')
  expect(place(7)).toBe(-30)
})

it.each(['words', 'picture'])('keeps %s where they are as the first reply to the message above, just out of sight, shows a name over them', async what => {
  [name, replies] = [20, 30]
  const c = worldChat({ count: 5 })
  const picture = { text: '', fallback: true, files: [{ index: 0, name: 'a.png', type: 'image/png', size: '3', sha256: 'a'.repeat(64) }] }
  c.world.say('Sam', c.where, { messageId: 'id6', ...(what === 'words' ? { text: 'm6' } : picture) })
  await c.say(...numbers(7, 20))
  await c.open()
  await c.live()
  const seen = () => rows()[5]!.querySelector(what === 'words' ? '.mg-msg__text' : '.mg-files')!.getBoundingClientRect().top
  await scrollTo(290)
  expect([seen(), named(rows()[5]!)]).toEqual([-20, 0])
  await c.does(() => c.world.say('Lee', c.where, { text: 'Me too', parentId: 'id5' }))
  expect([seen(), named(rows()[5]!), named(rows()[6]!)]).toEqual([-20, 20, 0])
})

it('keeps the end in sight as the newest message gets longer', async () => {
  const c = await reading(700)
  await c.does(() => c.world.by('Sam', c.where, 'edit', { messageId: 'id20', text: 'm20\nand a second line' }))
  expect([atEnd(), box().scrollTop]).toEqual([true, 750])
})

it('follows new messages at the end, and again once the person came back to it', async () => {
  const c = await reading(700)
  await c.say(21)
  expect(atEnd()).toBe(true)
  await scrollTo(400)
  await c.say(22)
  expect(place(9)).toBe(0)
  await scrollTo(most())
  await c.say(23)
  expect(atEnd()).toBe(true)
})

it('keeps the message a person reads where it is while the channel begins anew far below it, and shows all of it once it is read', async () => {
  const c = await reading()
  c.cut()
  await c.say(...numbers(21, 90))
  c.held.add('groups.history')
  await c.live()
  // The newest page alone would take away what they read.
  expect([place(6), shown().length]).toEqual([0, 20])
  expect(c.waiting[0]!.input).toMatchObject({ after: '0' })
  // They read on meanwhile.
  await scrollTo(330)
  while (c.waiting.length) await c.waiting.shift()!.answer()
  await waitFor(() => expect(shown()).toEqual(ids(1, 90)))
  expect(place(7)).toBe(-30)
  await c.say(91)
  expect(place(7)).toBe(-30)
})

it('shows the newest messages alone when the channel begins anew for somebody at its end', async () => {
  const c = await reading(700)
  c.cut()
  await c.say(...numbers(21, 90))
  await c.live()
  expect(shown()).toEqual(ids(71, 90))
  expect(atEnd()).toBe(true)
})

it('keeps what is selected, by a long press or for its words, until the person lets go', async () => {
  const c = await reading(700)
  fireEvent.click(rows()[17]!.querySelector('button')!)
  expect(rows()[17]!.className).toMatch(/selected/)
  c.cut()
  await c.say(...numbers(21, 60))
  await c.live()
  await waitFor(() => expect(shown()).toEqual(ids(1, 60)))
  expect(rows()[17]!.className).toMatch(/selected/)
  expect(place(18)).toBe(150)
  fireEvent.click(screen.getByRole('button', { name: 'More' }))
  fireEvent.click(screen.getByRole('button', { name: /select text/i }))
  await waitFor(() => expect(String(getSelection())).toBe('m18'))
  await c.say(61)
  expect(place(18)).toBe(150)
  expect(String(getSelection())).toBe('m18')
})

it('takes away at once what retention removed of what is read, and shows the nearest message left', async () => {
  const c = await reading()
  await c.does(() => c.world.expire(c.where, 4))
  expect(shown()).toEqual(ids(5, 20))
  expect(place(6)).toBe(0)
  await c.does(() => c.world.expire(c.where, 8))
  expect(shown()).toEqual(ids(9, 20))
  expect(place(9)).toBe(0)
  await c.does(() => c.world.expire(c.where, 20))
  expect(shown()).toEqual([])
  await c.say(...numbers(21, 30))
  expect(atEnd()).toBe(true)
})

it('keeps nothing of another history, as of a server restored from a backup', async () => {
  const c = await reading()
  c.world.era = 'other'
  c.channel.messages.splice(3)
  c.channel.head = 3
  await c.live('before.1.0')
  expect(shown()).toEqual(ids(1, 3))
})

it('takes everything away for a refusal while the place is kept, and begins at the end once it is allowed again', async () => {
  const c = await reading()
  c.held.add('groups.open')
  await c.live('before.1.0')
  await c.waiting.shift()!.refuse('access_denied')
  expect(await screen.findByText(/You can’t post here any more/)).toBeInTheDocument()
  expect([shown(), c.saved()]).toEqual([[], undefined])
  await c.live()
  await c.waiting.shift()!.answer()
  expect(shown()).toEqual(ids(1, 20))
  expect(atEnd()).toBe(true)
})

it('goes to the end for a message sent while scrolled up', async () => {
  const c = await reading()
  c.held.add('groups.send')
  fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: 'Mine' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  expect(shown()).toHaveLength(21)
  expect(atEnd()).toBe(true)
  await waitFor(() => expect(c.waiting).toHaveLength(1))
  await c.waiting[0]!.refuse('timeout')
  expect(await screen.findByRole('button', { name: 'Retry' })).toBeInTheDocument()
  expect(atEnd()).toBe(true)
})

// Once the desktop's 240: a chat drops no message for a new one.
const LONG = 240
// Drawing that many takes about 3 s on a fast computer, and more than the usual 5 s on GitHub's.
const LONG_MS = 30_000

it('keeps the oldest message where it is while it is read, as a new one comes in a long chat', async () => {
  const c = await reading(10, LONG)
  await c.say(LONG + 1)
  expect(place(1)).toBe(-10)
  expect(shown()).toEqual(ids(1, LONG + 1))
}, LONG_MS)

it('keeps a selected message that is out of sight as a new one comes in a long chat', async () => {
  const c = await reading(0, LONG)
  fireEvent.click(rows()[0]!.querySelector('button')!)
  await scrollTo(500)
  await c.say(LONG + 1)
  expect(place(11)).toBe(0)
  expect(rows()[0]!.dataset.messageId).toBe('id1')
  expect(rows()[0]!.className).toMatch(/selected/)
  await letGo()
  expect(place(11)).toBe(0)
}, LONG_MS)

it.each([20, 3])('keeps the place of someone who scrolled up only %i px', async up => {
  const c = await reading(700 - up)
  await c.say(21)
  expect(place(15)).toBe(up)
  // Back at the end, the next is followed.
  await scrollTo(most())
  await c.say(22)
  expect(atEnd()).toBe(true)
})

it('takes a rounding of the scroll position for the end, and a slow scroll away from it for leaving', async () => {
  const c = await reading(699)
  await c.say(21)
  expect(atEnd()).toBe(true)
  for (const up of [1, 2, 3, 4]) await scrollTo(most() - up)
  const before = place(17)
  await c.say(22)
  expect(place(17)).toBe(before)
})

it('follows the end again once a selection made there ended and the person scrolled back to it', async () => {
  const c = await reading(700)
  fireEvent.click(rows()[17]!.querySelector('button')!)
  await c.say(21)
  // Who selects reads: the new one is below.
  expect([place(18), atEnd()]).toEqual([150, false])
  await letGo()
  await scrollTo(most())
  await c.say(22)
  expect(atEnd()).toBe(true)
})
