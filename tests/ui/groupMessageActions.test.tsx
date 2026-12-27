import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ChannelChat, forgetUnconfirmedSends } from '../../src/ui/groups/ChannelChat'
import { readAloud } from '../../src/ui/speech/readAloud'
import { LONG_PRESS_MS } from '../../src/ui/components/MessageSelection'
import type { Request } from '../../src/ui/groups/contract'
import { atlas, design } from './atlas'

afterEach(() => { cleanup(); forgetUnconfirmedSends(); window.getSelection()?.removeAllRanges(); vi.restoreAllMocks() })

const rect = (top: number, left = 20, width = 120, height = 20) => ({ top, left, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) })
beforeEach(() => {
  // jsdom lays nothing out: a selection sits on one line near the top of a tall timeline.
  Range.prototype.getClientRects = function getClientRects() { return [rect(100)] as unknown as DOMRectList }
  Range.prototype.getBoundingClientRect = function getBoundingClientRect() { return rect(100) as DOMRect }
  const box = Element.prototype.getBoundingClientRect
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    return this.classList.contains('mg-chat__timeline') ? rect(0, 0, 400, 800) as DOMRect : box.call(this)
  })
})

/** Picks `words` in a message, as Select text and the handles would. */
function select(container: HTMLElement, words: string) {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const at = node.textContent!.indexOf(words)
    if (at < 0) continue
    const range = document.createRange()
    range.setStart(node, at)
    range.setEnd(node, at + words.length)
    window.getSelection()!.removeAllRanges()
    window.getSelection()!.addRange(range)
    act(() => { document.dispatchEvent(new Event('selectionchange')) })
    return
  }
  throw new Error(`"${words}" is not on screen`)
}

const page = (head = '2') => ({ groupId: 'atlas', channelId: 'd', head, messages: [
  { messageId: 'm1', sequence: '1', memberId: 'jo', text: 'Ship it\nafter lunch' },
  { messageId: 'm2', sequence: '2', memberId: 'mina', text: 'Mine' },
] })
const row = (id: string) => document.querySelector<HTMLElement>(`[data-message-id="${id}"]`)!
const bar = () => screen.getByRole('toolbar', { name: 'Selected messages' })

function longPress(target: Element) {
  vi.useFakeTimers()
  fireEvent.touchStart(target, { touches: [{ identifier: 0, clientX: 80, clientY: 80 }] })
  act(() => { vi.advanceTimersByTime(LONG_PRESS_MS + 10) })
  fireEvent.touchEnd(target, { touches: [], changedTouches: [{ identifier: 0 }] })
  fireEvent.click(target, { detail: 1 })
  vi.useRealTimers()
}

function open(request: ReturnType<typeof vi.fn>, role: 'owner' | 'member' = 'owner', adminsOnly = false) {
  const group = { ...atlas(), role }
  render(<ChannelChat group={group} channel={{ ...design(group), adminsOnly }} request={request as unknown as Request} writable />)
}

it('selects a message on a long press and offers Reply, Copy, Share and Read aloud for someone else\'s', async () => {
  open(vi.fn().mockResolvedValue(page()))
  longPress(await screen.findByText(/Ship it/))
  expect(row('m1')).toHaveClass('is-selected')
  for (const name of ['Reply', 'Copy', 'Share', 'Read aloud']) expect(within(bar()).getByRole('button', { name })).toBeInTheDocument()
})

it('offers no Read aloud for one\'s own message', async () => {
  open(vi.fn().mockResolvedValue(page()))
  longPress(await screen.findByText('Mine'))
  expect(within(bar()).getByRole('button', { name: 'Copy' })).toBeInTheDocument()
  expect(within(bar()).queryByRole('button', { name: 'Read aloud' })).toBeNull()
})

it('replies as the desktop does: the message quoted with who wrote it, before the words written', async () => {
  const request = vi.fn().mockResolvedValueOnce(page())
    .mockImplementationOnce(async (_: string, input: { clientMessageId: string }) => ({ groupId: 'atlas', channelId: 'd', clientMessageId: input.clientMessageId, messageId: 'm3', sequence: '3' }))
    .mockResolvedValue(page('3'))
  open(request)
  longPress(await screen.findByText(/Ship it/))
  fireEvent.click(within(bar()).getByRole('button', { name: 'Reply' }))
  const box = screen.getByRole('textbox', { name: 'Message' })
  await waitFor(() => expect(box).toHaveValue('> Jo: Ship it\n> after lunch\n\n'))
  expect(box).toHaveFocus()
  fireEvent.change(box, { target: { value: '> Jo: Ship it\n> after lunch\n\nAgreed' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await waitFor(() => expect(request.mock.calls[1]).toEqual(['groups.send', expect.objectContaining({ text: '> Jo: Ship it\n> after lunch\n\nAgreed' })]))
})

it('offers no Reply where the person may not post', async () => {
  open(vi.fn().mockResolvedValue(page()), 'member', true)
  longPress(await screen.findByText(/Ship it/))
  expect(within(bar()).getByRole('button', { name: 'Copy' })).toBeInTheDocument()
  expect(within(bar()).queryByRole('button', { name: 'Reply' })).toBeNull()
})

it('never selects a message still on its way', async () => {
  const request = vi.fn().mockResolvedValueOnce(page()).mockReturnValueOnce(new Promise(() => {}))
  open(request)
  const box = await screen.findByRole('textbox', { name: 'Message' })
  fireEvent.change(box, { target: { value: 'Pending' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  longPress(await screen.findByText('Pending', { selector: '.mg-msg__text' }))
  expect(screen.queryByRole('toolbar', { name: 'Selected messages' })).toBeNull()
})

it('keeps a reply\'s quote with the draft when the person leaves the channel and comes back', async () => {
  open(vi.fn().mockResolvedValue(page()))
  longPress(await screen.findByText(/Ship it/))
  fireEvent.click(within(bar()).getByRole('button', { name: 'Reply' }))
  const box = screen.getByRole('textbox', { name: 'Message' })
  await waitFor(() => expect(box).toHaveValue('> Jo: Ship it\n> after lunch\n\n'))
  fireEvent.change(box, { target: { value: '> Jo: Ship it\n> after lunch\n\nYes' } })
  cleanup()
  open(vi.fn().mockResolvedValue(page()))
  expect(await screen.findByRole('textbox', { name: 'Message' })).toHaveValue('> Jo: Ship it\n> after lunch\n\nYes')
})

it('counts a reply\'s quote toward the message\'s length, and says so before Send', async () => {
  const long = { messageId: 'm9', sequence: '9', memberId: 'jo', text: 'x'.repeat(16 * 1024 - 4) }
  open(vi.fn().mockResolvedValue({ ...page(), messages: [long] }))
  longPress(await screen.findByText(/^x+$/))
  fireEvent.click(within(bar()).getByRole('button', { name: 'Reply' }))
  expect(await screen.findByText('Shorten your message to send it.')).toBeInTheDocument()
})

it('copies the selected message', async () => {
  const writeText = vi.fn(async () => {})
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  open(vi.fn().mockResolvedValue(page()))
  longPress(await screen.findByText(/Ship it/))
  fireEvent.click(within(bar()).getByRole('button', { name: 'Copy' }))
  await waitFor(() => expect(writeText).toHaveBeenCalledWith('Ship it\nafter lunch'))
})

it('stops reading aloud when the channel can no longer be read', async () => {
  const stop = vi.spyOn(readAloud, 'stop')
  let heard!: () => void
  const request = vi.fn().mockResolvedValueOnce(page()).mockRejectedValueOnce({ code: 'access_denied' })
  const group = atlas()
  render(<ChannelChat group={group} channel={design(group)} request={request as unknown as Request} writable
    hear={(_g, _c, on) => { heard = on; return () => {} }} />)
  await screen.findByText(/Ship it/)
  stop.mockClear()
  await act(async () => heard())
  expect(await screen.findByText(/You can’t post here any more/)).toBeInTheDocument()
  expect(stop).toHaveBeenCalled()
})

it('selects a message from the keyboard or a screen reader, which have no long press', async () => {
  open(vi.fn().mockResolvedValue(page()))
  await screen.findByText(/Ship it/)
  fireEvent.click(within(row('m1')).getByRole('button', { name: 'Select message' }))
  expect(row('m1')).toHaveClass('is-selected')
  expect(within(bar()).getByRole('button', { name: 'Reply' })).toBeInTheDocument()
})

it('gives picked words Copy and Select all, Reply as the desktop quotes, and Read aloud only for someone else\'s', async () => {
  open(vi.fn().mockResolvedValue(page()))
  await screen.findByText(/Ship it/)
  select(row('m1'), 'after lunch')
  const actions = await screen.findByRole('toolbar', { name: 'Selected text' })
  expect(within(actions).getByRole('button', { name: 'Copy the selected text' })).toBeInTheDocument()
  expect(within(actions).getByRole('button', { name: 'Select all of the message' })).toBeInTheDocument()
  expect(within(actions).getByRole('button', { name: 'Read the selected text aloud' })).toBeInTheDocument()
  fireEvent.click(within(actions).getByRole('button', { name: 'Reply to the selected text' }))
  await waitFor(() => expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('> Jo: after lunch\n\n'))
  select(row('m2'), 'Mine')
  const own = await screen.findByRole('toolbar', { name: 'Selected text' })
  expect(within(own).queryByRole('button', { name: 'Read the selected text aloud' })).toBeNull()
  expect(within(own).getByRole('button', { name: 'Copy the selected text' })).toBeInTheDocument()
})

it('lets a member copy picked words where only admins post, with no Reply', async () => {
  open(vi.fn().mockResolvedValue(page()), 'member', true)
  await screen.findByText(/Ship it/)
  select(row('m1'), 'Ship it')
  const actions = await screen.findByRole('toolbar', { name: 'Selected text' })
  expect(within(actions).getByRole('button', { name: 'Copy the selected text' })).toBeInTheDocument()
  expect(within(actions).queryByRole('button', { name: 'Reply to the selected text' })).toBeNull()
})

it('takes a reply into the box once: when posting comes back, the box has the draft as edited', async () => {
  const request = vi.fn().mockResolvedValue(page())
  const group = { ...atlas(), role: 'member' as const }
  const channel = design(group)
  const view = render(<ChannelChat group={group} channel={channel} request={request as unknown as Request} writable />)
  longPress(await screen.findByText(/Ship it/))
  fireEvent.click(within(bar()).getByRole('button', { name: 'Reply' }))
  const box = screen.getByRole('textbox', { name: 'Message' })
  await waitFor(() => expect(box).toHaveValue('> Jo: Ship it\n> after lunch\n\n'))
  fireEvent.change(box, { target: { value: 'Edited instead' } })
  view.rerender(<ChannelChat group={group} channel={{ ...channel, adminsOnly: true }} request={request as unknown as Request} writable />)
  expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull()
  view.rerender(<ChannelChat group={group} channel={channel} request={request as unknown as Request} writable />)
  expect(await screen.findByRole('textbox', { name: 'Message' })).toHaveValue('Edited instead')
})

it('leaves Select text once picked words are replied to', async () => {
  open(vi.fn().mockResolvedValue(page()))
  longPress(await screen.findByText(/Ship it/))
  fireEvent.click(within(bar()).getByRole('button', { name: 'Select text' }))
  expect(await screen.findByRole('toolbar', { name: 'Select text' })).toBeInTheDocument()
  select(row('m1'), 'after lunch')
  fireEvent.click(within(await screen.findByRole('toolbar', { name: 'Selected text' })).getByRole('button', { name: 'Reply to the selected text' }))
  await waitFor(() => expect(screen.queryByRole('toolbar', { name: 'Select text' })).toBeNull())
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('> Jo: after lunch\n\n')
})

it('keeps the message replied to in sight as the keyboard comes up and the box grows', async () => {
  let resized: (() => void) | undefined
  vi.stubGlobal('ResizeObserver', class { constructor(callback: () => void) { resized = callback } observe() {} disconnect() {} })
  const shown = vi.fn()
  Element.prototype.scrollIntoView = shown
  try {
    open(vi.fn().mockResolvedValue(page()))
    const words = await screen.findByText(/Ship it/)
    // The person scrolled up to it: the chat is not following the newest message.
    const box = document.querySelector<HTMLElement>('.mg-chat__timeline')!
    Object.defineProperty(box, 'scrollHeight', { configurable: true, value: 900 })
    Object.defineProperty(box, 'clientHeight', { configurable: true, value: 300 })
    box.scrollTop = 600
    fireEvent.scroll(box)
    box.scrollTop = 0
    fireEvent.scroll(box)
    longPress(words)
    fireEvent.click(within(bar()).getByRole('button', { name: 'Reply' }))
    shown.mockClear()
    act(() => resized?.())
    expect(shown).toHaveBeenCalledWith({ block: 'nearest' })
    expect(shown.mock.contexts[0]).toBe(row('m1'))
  } finally {
    vi.unstubAllGlobals()
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView
  }
})
