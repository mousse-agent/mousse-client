// The preview of a linked video, reel or post: above the message being written, and in the message once sent.
import { beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { installMatchMedia, renderApp } from './helpers'
import type { FakeMousseConnection } from '../../src/ui/dev/fakeConnection'
import { quotePlaceOf } from '../../src/ui/lib/quotePlace'

const copied = vi.fn(async (_text: string) => undefined)
beforeAll(() => import('../../src/ui/bots/BotChat'))
beforeEach(() => {
  installMatchMedia()
  copied.mockClear()
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: copied }, configurable: true })
})

const places = [
  ['a bot chat', { name: 'bot' as const, nodeId: 'node-studio', botId: 'bot-inbox' }],
  ['a thread', { name: 'thread' as const, nodeId: 'node-studio', threadId: 't-voices' }],
] as const

async function open(route: (typeof places)[number][1]) {
  const { connection } = renderApp({ signedIn: true, routes: [{ name: 'home' }, route] })
  const box = await screen.findByRole('textbox', { name: /^Message/ })
  await waitFor(() => expect(box).toBeEnabled())
  return { box, asked: () => (connection as FakeMousseConnection).lastSession!.linkPreviews.asked }
}
const send = async (box: HTMLElement) => {
  const button = await screen.findByRole('button', { name: /^Send/ })
  await waitFor(() => expect(button).toBeEnabled())
  fireEvent.click(button)
  await waitFor(() => expect(box).toHaveValue(''))
}
// The strip waits until the link has stayed the same for a moment, and a busy computer is slower still.
const strip = (name: RegExp) => screen.findByRole('group', { name }, { timeout: 4000 })
const link = (name: string | RegExp) => screen.findByRole('link', { name }, { timeout: 4000 })

it.each(places)('%s: a pasted reel shows above the text, then in the message instead of its address', async (_place, route) => {
  const { box, asked } = await open(route)
  const reel = `https://www.instagram.com/reel/${route.name}Paste1/?igsh=abc`
  fireEvent.change(box, { target: { value: `Look at this ${reel}` } })
  expect(await strip(/^Link preview: Rain on the tin roof/)).toBeInTheDocument()
  await send(box)
  expect(screen.queryByRole('group', { name: /^Link preview/ })).not.toBeInTheDocument()
  const card = await link(/^Rain on the tin roof.*instagram\.com$/)
  // A tap opens the link as it was sent; its address is nowhere in the words.
  expect(card).toHaveAttribute('href', reel)
  const words = await screen.findByText('Look at this')
  // A quote's place in it is counted over its words, not the card's.
  const range = document.createRange()
  range.setStart(words.firstChild!, 8)
  range.setEnd(words.firstChild!, 12)
  expect(quotePlaceOf(range, 'this')).toEqual({ part: 0, start: 8, end: 12, before: 'Look at ', after: '' })
  expect(screen.queryByText(new RegExp(`${route.name}Paste1`))).not.toBeInTheDocument()
  // One question in all, about the reel alone: nothing else of the draft, nor its tracking tag.
  expect(asked()).toEqual([`https://www.instagram.com/reel/${route.name}Paste1/`])
})

it.each(places)('%s: a dismissed preview stays away once sent, and Copy gives the message as typed', async (_place, route) => {
  const { box } = await open(route)
  const video = `https://youtu.be/${route.name.padEnd(6, '_')}Dism1`
  fireEvent.change(box, { target: { value: `Watch ${video}` } })
  fireEvent.click(within(await strip(/^Link preview/)).getByRole('button', { name: 'Remove preview' }))
  expect(screen.queryByRole('group', { name: /^Link preview/ })).not.toBeInTheDocument()
  expect(box).toHaveValue(`Watch ${video}`)
  await send(box)
  const plain = await link(video)
  expect(plain).toHaveTextContent(video)
  expect(plain.closest('p, div')!.textContent).not.toMatch(/[<>]/)
  expect(screen.queryByRole('link', { name: /^Planting a balcony garden/ })).not.toBeInTheDocument()
  const row = plain.closest<HTMLElement>('[class*="bot-you"], .m-tl-user')!.closest<HTMLElement>('article, .m-tl-turn, .m-tl-row') ?? document.body
  fireEvent.click((await within(row).findAllByRole('button', { name: /^Copy/ })).at(-1)!)
  await waitFor(() => expect(copied).toHaveBeenCalledWith(`Watch ${video}`))
})

it('a link without a preview stays the link it was', async () => {
  const { box } = await open(places[0][1])
  const gone = 'https://www.instagram.com/reel/gonePost1/'
  fireEvent.change(box, { target: { value: gone } })
  await send(box)
  expect(await link(gone)).toHaveAttribute('href', gone)
})
