import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { base64ToBytes, bytesToBase64 } from '../../src/connection/speech'
import { sha256 } from '../../src/net/crypto'
import { FileViewerHost } from '../../src/ui/components/FileViewer'
import { LONG_PRESS_MS } from '../../src/ui/components/MessageSelection'
import { ChannelChat, forgetUnconfirmedSends, loseChannel } from '../../src/ui/groups/ChannelChat'
import { FILE_PIECE, type Changed, type Message, type Request } from '../../src/ui/groups/contract'
import { RouterProvider } from '../../src/ui/state/router'
import { ToastHost } from '../../src/ui/toast/ToastHost'
import { resetToasts } from '../../src/ui/toast/toastStore'
import { jpegWithGps } from '../fixtures/jpegWithGps'
import { atlas, design } from './atlas'

vi.mock('../../src/ui/groups/groupOutbox', () => import('./impatientOutbox'))

const hashOf = (bytes: Uint8Array) => Array.from(sha256(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
const bytesOf = (size: number, first = 0) => Uint8Array.from({ length: size }, (_, i) => (i + first) % 251)

// A Group's server: it takes a file piece by piece, goes on where one stopped, and gives those of its messages back.
let server: ReturnType<typeof keeps>
function keeps() {
  const messages: Message[] = [{ messageId: 'm1', sequence: '1', memberId: 'jo', text: 'Hello' }]
  const stored = new Map<string, Uint8Array>()
  const uploads = new Map<string, { name: string; type: string; size: number; sha256: string; had: Uint8Array }>()
  /** Jo writes a message with these files; without words it has the line for apps that show none. */
  const write = (text: string, ...files: { name: string; type: string; bytes?: Uint8Array; size?: number }[]) => {
    const messageId = `m${messages.length + 1}`
    messages.push({
      messageId, sequence: String(messages.length + 1), memberId: 'jo', text: text || 'Sent a file. Update Mousse to see it.', ...(text ? {} : { fallback: true }),
      files: files.map(({ name, type, bytes = bytesOf(10), size = bytes.length }, index) => { stored.set(`${messageId}/${index}`, bytes); return { index, name, type, size: String(size), sha256: hashOf(bytes) } }),
    })
    return messageId
  }
  /** What the next calls of a method do instead of answering, one each; answering all the same when it gives nothing. */
  const next = new Map<string, (() => Promise<unknown>)[]>()
  const place = { groupId: 'atlas', channelId: 'd' }
  const upTo = (uploadId: string) => { const { had, size } = uploads.get(uploadId)!; return { uploadId, offset: String(had.length), complete: had.length === size } }
  const request = vi.fn(async (method: string, input: any): Promise<unknown> => {
    await next.get(method)?.shift()?.()
    if (method === 'groups.open') return { ...place, head: String(messages.length), messages: messages.slice() }
    if (method === 'groups.files.begin') {
      const [same] = [...uploads].find(([, one]) => one.sha256 === input.sha256 && one.name === input.name) ?? []
      const uploadId = same ?? `u${uploads.size + 1}`
      if (!same) uploads.set(uploadId, { ...input, size: Number(input.size), had: new Uint8Array() })
      return upTo(uploadId)
    }
    if (method === 'groups.files.part') {
      const one = uploads.get(input.uploadId)!, bytes = base64ToBytes(input.data)
      if (input.offset !== String(one.had.length)) throw { code: 'invalid_request' }
      one.had = Uint8Array.from([...one.had, ...bytes])
      return upTo(input.uploadId)
    }
    if (method === 'groups.files.read') {
      const file = messages.find(message => message.messageId === input.messageId)!.files![input.index]!
      const bytes = stored.get(`${input.messageId}/${input.index}`)!, at = Number(input.offset)
      return { offset: input.offset, size: file.size, sha256: file.sha256, data: bytesToBase64(bytes.subarray(at, at + FILE_PIECE)), more: at + FILE_PIECE < bytes.length }
    }
    if (method === 'groups.send') {
      const messageId = `m${messages.length + 1}`, sequence = String(messages.length + 1)
      messages.push({ messageId, sequence, memberId: 'mina', text: input.text || 'Sent a file. Update Mousse to see it.', ...(input.text ? {} : { fallback: true }), mentions: input.mentions,
        ...(input.files ? { files: input.files.map((id: string, index: number) => { const { name, type, size, sha256, had } = uploads.get(id)!; stored.set(`${messageId}/${index}`, had); return { index, name, type, size: String(size), sha256 } }) } : {}) })
      return { ...place, clientMessageId: input.clientMessageId, messageId, sequence }
    }
    throw { code: 'unavailable' }
  })
  const refuse = (method: string, ...codes: (string | undefined)[]) => next.set(method, codes.map(code => async () => { if (code) throw { code } }))
  /** The next call of a method waits until this is called. */
  const holdBack = (method: string) => { let go!: () => void; const until = new Promise<void>(done => { go = done }); next.set(method, [() => until]); return () => act(async () => go()) }
  return { messages, uploads, write, refuse, holdBack, request, methods: () => request.mock.calls.map(([method]) => method), asked: (method: string) => request.mock.calls.filter(([m]) => m === method).map(([, input]) => input) }
}

const urls = new Map<string, Blob>()
beforeEach(() => {
  server = keeps()
  urls.clear()
  let made = 0
  URL.createObjectURL = vi.fn((blob: Blob) => { const url = `blob:${++made}`; urls.set(url, blob); return url })
  URL.revokeObjectURL = vi.fn((url: string) => { urls.delete(url) })
})
afterEach(() => { cleanup(); forgetUnconfirmedSends(); resetToasts(); vi.useRealTimers(); vi.restoreAllMocks() })

let tell: (event?: Omit<Changed, 'groupId'>) => Promise<void>
function open({ takesFiles = true, writable = true } = {}) {
  const group = atlas()
  let heard!: (event?: Changed) => void
  tell = event => act(async () => heard({ groupId: 'atlas', channelId: 'd', ...event }))
  const shown = (can = writable) => <RouterProvider><ChannelChat group={group} channel={design(group)} request={server.request as unknown as Request} takesFiles={takesFiles} writable={can}
    hear={(_group, _channel, on) => { heard = on; return () => {} }} /><FileViewerHost /><ToastHost /></RouterProvider>
  const view = render(shown())
  return { ...view, allow: (can: boolean) => view.rerender(shown(can)) }
}
const row = (id: string) => document.querySelector<HTMLElement>(`[data-message-id="${id}"]`)!
const last = () => [...document.querySelectorAll<HTMLElement>('[data-message-id]')].at(-1)!
const words = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' })
const send = async () => { fireEvent.click(screen.getByRole('button', { name: 'Send' })); await act(async () => {}) }
const write = (text: string) => fireEvent.change(words(), { target: { value: text } })
const photo = (size = 1000, name = 'boats.png') => new File([bytesOf(size)], name, { type: 'image/png' })
const pdf = (size = 1000, name = 'Prices.pdf') => new File([bytesOf(size, 7)], name, { type: 'application/pdf' })
const pick = (...files: File[]) => act(async () => { fireEvent.change(screen.getByTestId('composer-file-input'), { target: { files } }) })
const tiles = () => screen.queryAllByRole('button', { name: /^Remove / }).map(button => button.getAttribute('aria-label')!.slice(7))
/** Every file in the box is up. */
const up = () => waitFor(() => { expect(screen.queryByRole('progressbar')).toBeNull(); expect(screen.queryByLabelText(/^Waiting to send/)).toBeNull() })
function hold(element: Element) {
  vi.useFakeTimers()
  fireEvent.touchStart(element, { touches: [{ identifier: 0, clientX: 80, clientY: 80 }] })
  act(() => { vi.advanceTimersByTime(LONG_PRESS_MS + 10) })
  fireEvent.touchEnd(element, { touches: [], changedTouches: [{ identifier: 0 }] })
  fireEvent.click(element, { detail: 1 })
  vi.useRealTimers()
}

// ---- Reading ----

it('shows a message’s pictures in it and opens one over the whole screen, and none is read before the messages are there', async () => {
  const id = server.write('Both posters', { name: 'boats.png', type: 'image/png', bytes: bytesOf(FILE_PIECE + 5) }, { name: 'letters.png', type: 'image/png', bytes: bytesOf(20, 3) })
  const answer = server.holdBack('groups.open')
  open()
  expect(server.methods()).toEqual(['groups.open'])
  await answer()
  expect(screen.getByText('Both posters')).toBeInTheDocument()
  fireEvent.click(await screen.findByRole('button', { name: 'Open boats.png' }))
  const viewer = screen.getByRole('dialog', { name: 'boats.png' })
  expect(within(viewer).getByText('1 / 2')).toBeInTheDocument()
  const src = within(viewer).getByRole('img', { name: 'boats.png' }).getAttribute('src')!
  expect([urls.get(src)!.size, urls.get(src)!.type]).toEqual([FILE_PIECE + 5, 'image/png'])
  // One at a time, each once, in the pieces the server gives.
  expect(server.asked('groups.files.read').map(({ messageId, index, offset }) => [messageId, index, offset]).sort()).toEqual([[id, 0, '0'], [id, 0, String(FILE_PIECE)], [id, 1, '0']])
})

it('asks for nothing more when a channel without files opens', async () => {
  open()
  await screen.findByText('Hello')
  await act(async () => {})
  expect(server.methods()).toEqual(['groups.open'])
})

it('reads a large picture only when it is asked for', async () => {
  server.write('', { name: 'big.png', type: 'image/png', size: 12 * 1024 * 1024 })
  open()
  const ask = await screen.findByRole('button', { name: 'Show picture · 12.0 MB' })
  expect(server.asked('groups.files.read')).toEqual([])
  fireEvent.click(ask)
  await waitFor(() => expect(server.asked('groups.files.read')).toHaveLength(1))
})

it('says that a picture did not load, and reads it again when asked or when the channel answers again', async () => {
  server.write('', { name: 'boats.png', type: 'image/png' })
  server.refuse('groups.files.read', 'offline', 'timeout')
  open()
  fireEvent.click(await screen.findByRole('button', { name: 'Couldn’t load it. Try again' }))
  await waitFor(() => expect(server.asked('groups.files.read')).toHaveLength(2))
  await screen.findByRole('button', { name: 'Couldn’t load it. Try again' })
  await tell()
  expect(await screen.findByRole('button', { name: 'Open boats.png' })).toBeInTheDocument()
})

it('says why a picture never comes, with nothing to try', async () => {
  server.write('', { name: 'boats.png', type: 'image/png' })
  server.refuse('groups.files.read', 'gone')
  open()
  expect(await screen.findByText('No longer there')).toBeInTheDocument()
  await tell()
  expect(server.asked('groups.files.read')).toHaveLength(1)
})

it('shows a picture that can’t be drawn as a file', async () => {
  const id = server.write('', { name: 'boats.png', type: 'image/png' })
  open()
  fireEvent.error((await screen.findByRole('button', { name: 'Open boats.png' })).querySelector('img')!)
  expect(within(row(id)).getByText(/Can’t be shown/)).toBeInTheDocument()
})

it('shows any other file as its name and size, reads it when tapped, and opens it', async () => {
  server.write('The prices', { name: 'Notes.txt', type: 'text/plain', bytes: new TextEncoder().encode('Twenty posters') }, { name: 'logo.svg', type: 'image/svg+xml' })
  open()
  const line = await screen.findByRole('button', { name: 'Open Notes.txt, 14 B' })
  // An SVG can hold more than a picture: it is a file like any other.
  expect(screen.getByRole('button', { name: 'Open logo.svg, 10 B' })).toBeInTheDocument()
  expect(server.asked('groups.files.read')).toEqual([])
  await act(async () => { fireEvent.click(line) })
  expect(await screen.findByRole('dialog', { name: 'Notes.txt' })).toBeInTheDocument()
  expect(server.asked('groups.files.read')).toHaveLength(1)
})

it('says that a file did not load, and reads it again with a tap', async () => {
  server.write('', { name: 'Notes.txt', type: 'text/plain' })
  server.refuse('groups.files.read', 'timeout')
  open()
  fireEvent.click(await screen.findByRole('button', { name: /^Open Notes.txt/ }))
  expect(await screen.findByText(/Couldn’t load it/)).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: /^Load Notes.txt again/ }))
  expect(await screen.findByRole('dialog', { name: 'Notes.txt' })).toBeInTheDocument()
})

it('takes no file that is not the one the message names', async () => {
  const id = server.write('', { name: 'boats.png', type: 'image/png' })
  server.request.mockImplementation(async (method: string) => (method === 'groups.open'
    ? { groupId: 'atlas', channelId: 'd', head: '2', messages: server.messages.slice() }
    : { offset: '0', size: '10', sha256: 'f'.repeat(64), data: bytesToBase64(bytesOf(10)), more: false }))
  open()
  expect(await within(await waitFor(() => { if (!row(id)) throw 0; return row(id) })).findByText('This file is damaged')).toBeInTheDocument()
})

it('names the files of a message without words, instead of the line for apps that show none', async () => {
  server.write('', { name: 'boats\u202egnp.png', type: 'image/png' }, { name: 'Prices.pdf', type: 'application/pdf' })
  open()
  await screen.findByRole('button', { name: /^Open Prices.pdf/ })
  expect(screen.queryByText(/Update Mousse/)).toBeNull()
  // Held on the file itself, it is the message that is held.
  hold(screen.getByRole('button', { name: /^Open Prices.pdf/ }))
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.click(within(screen.getByRole('toolbar', { name: 'Message actions' })).getByRole('button', { name: 'More' }))
  const sheet = screen.getByRole('dialog', { name: 'boatsgnp.png, Prices.pdf' })
  // Two files are not one thing to share, and names are no words to pick from.
  expect(within(sheet).queryByRole('button', { name: 'Share' })).toBeNull()
  expect(within(sheet).queryByRole('button', { name: 'Select text' })).toBeNull()
  fireEvent.click(within(sheet).getByRole('button', { name: 'Reply' }))
  expect(within(await screen.findByRole('list', { name: 'Replying to' })).getByRole('listitem')).toHaveTextContent('Jo: boatsgnp.png, Prices.pdf')
})

it('shares the file itself of a message that is only one', async () => {
  server.write('', { name: 'Notes.txt', type: 'text/plain', bytes: new TextEncoder().encode('Twenty posters') })
  const saved: string[] = []
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { saved.push(this.download) })
  open()
  hold(await screen.findByRole('button', { name: /^Open Notes.txt/ }))
  fireEvent.click(within(screen.getByRole('toolbar', { name: 'Message actions' })).getByRole('button', { name: 'More' }))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Share' })) })
  await waitFor(() => expect(saved).toEqual(['Notes.txt']))
})

it('shows nothing of a channel’s files after it may no longer be read', async () => {
  server.write('', { name: 'boats.png', type: 'image/png' })
  server.write('', { name: 'Notes.txt', type: 'text/plain' })
  open()
  await screen.findByRole('button', { name: 'Open boats.png' })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Open Notes.txt/ })) })
  await screen.findByRole('dialog', { name: 'Notes.txt' })
  await pick(photo(20, 'mine.png'))
  expect(urls.size).toBeGreaterThan(0)
  await act(async () => loseChannel('atlas', 'd'))
  expect(document.body.textContent).not.toMatch(/Notes|boats/)
  expect(document.querySelector('img')).toBeNull()
  expect(urls.size).toBe(0)
})

it('keeps nothing of a read that ends after a sign-out', async () => {
  server.write('', { name: 'boats.png', type: 'image/png' })
  const answer = server.holdBack('groups.files.read')
  const { unmount } = open()
  await waitFor(() => expect(server.asked('groups.files.read')).toHaveLength(1))
  unmount()
  forgetUnconfirmedSends()
  await answer()
  expect(urls.size).toBe(0)
})

// ---- Sending ----

it('offers to add files only where the Group takes them', async () => {
  const { unmount } = open({ takesFiles: false })
  await screen.findByText('Hello')
  expect(screen.queryByRole('button', { name: 'Attach' })).toBeNull()
  unmount()
  open()
  await screen.findByText('Hello')
  fireEvent.click(screen.getByRole('button', { name: 'Attach' }))
  const sheet = screen.getByRole('dialog', { name: 'Attach' })
  expect(within(sheet).getAllByRole('button').map(button => button.textContent)).toEqual(expect.arrayContaining([expect.stringContaining('Photos'), expect.stringContaining('Files')]))
})

it('sends picked files with the words, and shows them as the message’s own without reading them back', async () => {
  open()
  await screen.findByText('Hello')
  await pick(photo(FILE_PIECE * 2 + 1), pdf())
  expect(tiles()).toEqual(['boats.png', 'Prices.pdf'])
  // They went up before anything was sent.
  await up()
  expect([...server.uploads.values()].map(({ name, type, size, had }) => [name, type, size, had.length])).toEqual([['boats.png', 'image/png', FILE_PIECE * 2 + 1, FILE_PIECE * 2 + 1], ['Prices.pdf', 'application/pdf', 1000, 1000]])
  expect(server.asked('groups.send')).toEqual([])
  write('Here they are')
  await send()
  await waitFor(() => expect(row('m2')).toBeTruthy())
  expect(server.asked('groups.send')).toMatchObject([{ text: 'Here they are', files: ['u1', 'u2'] }])
  expect(tiles()).toEqual([])
  expect(words().value).toBe('')
  expect(within(row('m2')).getByText('Here they are')).toBeInTheDocument()
  expect(await within(row('m2')).findByRole('button', { name: 'Open boats.png' })).toBeInTheDocument()
  expect(within(row('m2')).getByRole('button', { name: 'Open Prices.pdf, 1000 B' })).toBeInTheDocument()
  expect(server.asked('groups.files.read')).toEqual([])
})

it('sends a file without words', async () => {
  open()
  await screen.findByText('Hello')
  expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
  await pick(pdf())
  await send()
  await waitFor(() => expect(row('m2')).toBeTruthy())
  expect(server.asked('groups.send')).toMatchObject([{ text: '', files: ['u1'] }])
  expect(document.body.textContent).not.toContain('Update Mousse')
})

it('shows how far a file is, and lets go of one that is removed', async () => {
  open()
  await screen.findByText('Hello')
  server.refuse('groups.files.part', undefined)
  const answer = server.holdBack('groups.files.begin')
  await pick(photo(FILE_PIECE * 4))
  const progress = screen.getByRole('progressbar', { name: 'Sending boats.png' })
  expect(progress).toHaveAttribute('aria-valuenow', '0')
  const second = server.holdBack('groups.files.part')
  await answer()
  fireEvent.click(screen.getByRole('button', { name: 'Remove boats.png' }))
  expect(tiles()).toEqual([])
  await second()
  // The piece under way was the last.
  expect(server.asked('groups.files.part').length).toBeLessThanOrEqual(1)
  expect(urls.size).toBe(0)
  expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
})

it('goes on where a file stopped, and keeps the words', async () => {
  open()
  await screen.findByText('Hello')
  server.refuse('groups.files.part', undefined, 'timeout')
  write('Have a look')
  await pick(photo(FILE_PIECE * 3))
  const alert = await screen.findByRole('alert')
  expect(alert).toHaveTextContent('boats.png didn’t upload · Retry')
  await act(async () => { fireEvent.click(within(alert).getByRole('button', { name: 'Retry' })) })
  await up()
  expect(screen.queryByRole('alert')).toBeNull()
  expect(server.asked('groups.files.part').map(({ offset }) => Number(offset) / FILE_PIECE)).toEqual([0, 1, 1, 2])
  expect(hashOf(server.uploads.get('u1')!.had)).toBe(hashOf(bytesOf(FILE_PIECE * 3)))
  expect(words().value).toBe('Have a look')
  await send()
  await waitFor(() => expect(server.asked('groups.send')).toMatchObject([{ text: 'Have a look', files: ['u1'] }]))
})

it('goes on by itself once the channel can be written to again', async () => {
  const { allow } = open()
  await screen.findByText('Hello')
  server.refuse('groups.files.part', 'offline')
  await pick(photo())
  await screen.findByRole('alert')
  allow(false)
  await act(async () => {})
  allow(true)
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  await up()
  expect(server.uploads.get('u1')!.had).toHaveLength(1000)
})

it('sends at once while a file still goes up: the message waits for it, and can be stopped and sent again', async () => {
  open()
  await screen.findByText('Hello')
  const answer = server.holdBack('groups.files.part')
  await pick(photo())
  write('Have a look')
  await send()
  expect(tiles()).toEqual([])
  expect(words().value).toBe('')
  expect(within(last()).getByText('Have a look')).toBeInTheDocument()
  expect(server.asked('groups.send')).toEqual([])
  await act(async () => { fireEvent.click(within(last()).getByRole('button', { name: 'Stop sending boats.png' })) })
  // It never left: there is no doubt about it.
  expect(within(last()).getByRole('alert')).toHaveTextContent('Not sent · Retry · Remove')
  await answer()
  expect(server.asked('groups.send')).toEqual([])
  await act(async () => { fireEvent.click(within(last()).getByRole('button', { name: 'Retry' })) })
  await waitFor(() => expect(row('m2')).toBeTruthy())
  expect(server.asked('groups.send')).toMatchObject([{ text: 'Have a look', files: ['u1'] }])
})

it('takes the next messages, with files too, while a picture still goes up, and they arrive in the order they were written', async () => {
  open()
  await screen.findByText('Hello')
  const answer = server.holdBack('groups.files.part')
  await pick(photo())
  write('The boats')
  await send()
  write('What do you think?')
  await send()
  await pick(pdf())
  write('And the prices')
  await send()
  const mine = () => [...document.querySelectorAll('.is-own .mg-msg__text')].map(one => one.textContent)
  expect(mine()).toEqual(['The boats', 'What do you think?', 'And the prices'])
  expect(words().value).toBe('')
  expect(tiles()).toEqual([])
  // The picture shows how far it is; the words after it only that they are on their way.
  expect(screen.getByRole('progressbar', { name: /boats\.png/ })).toBeInTheDocument()
  expect(screen.getAllByRole('img', { name: 'Sending' })).toHaveLength(3)
  expect(server.asked('groups.send')).toEqual([])
  await answer()
  await waitFor(() => expect(row('m4')).toBeTruthy())
  expect(server.messages.map(message => message.text)).toEqual(['Hello', 'The boats', 'What do you think?', 'And the prices'])
  expect(mine()).toEqual(['The boats', 'What do you think?', 'And the prices'])
  expect(screen.queryByRole('img', { name: 'Sending' })).toBeNull()
})

it('goes on with the next message when an upload fails, which stays above it with Retry and Remove', async () => {
  open()
  await screen.findByText('Hello')
  server.refuse('groups.files.part', 'offline')
  const answer = server.holdBack('groups.files.begin')
  await pick(photo())
  write('The boats')
  await send()
  write('Lunch?')
  await send()
  await answer()
  await waitFor(() => expect(row('m2')).toHaveTextContent('Lunch?'))
  const rows = [...document.querySelectorAll<HTMLElement>('[data-message-id]')]
  expect(rows.map(one => one.querySelector('.mg-msg__text')!.textContent)).toEqual(['Hello', 'The boats', 'Lunch?'])
  expect(within(rows[1]!).getByRole('alert')).toHaveTextContent('Not sent · Retry · Remove')
  await act(async () => { fireEvent.click(within(rows[1]!).getByRole('button', { name: 'Retry' })) })
  await waitFor(() => expect(row('m3')).toHaveTextContent('The boats'))
  expect(server.asked('groups.send').at(-1)).toMatchObject({ text: 'The boats', files: ['u1'] })
})

it('goes on with a picture and what was written after it while the channel is not open', async () => {
  open()
  await screen.findByText('Hello')
  const answer = server.holdBack('groups.files.part')
  await pick(photo())
  write('The boats')
  await send()
  write('Lunch?')
  await send()
  cleanup()
  await answer()
  await waitFor(() => expect(server.messages.map(message => message.text)).toEqual(['Hello', 'The boats', 'Lunch?']))
  open()
  await screen.findByText('Lunch?')
  expect(await within(row('m2')).findByLabelText('Open boats.png')).toBeInTheDocument()
  expect(screen.queryByRole('img', { name: 'Sending' })).toBeNull()
})

it('sends a message whose file failed again with one tap, under the same ID', async () => {
  open()
  await screen.findByText('Hello')
  await pick(photo())
  await up()
  server.refuse('groups.send', 'timeout')
  write('Have a look')
  await send()
  expect(within(last()).getByRole('alert')).toHaveTextContent('May not have been sent')
  await act(async () => { fireEvent.click(within(last()).getByRole('button', { name: 'Retry' })) })
  await waitFor(() => expect(row('m2')).toBeTruthy())
  const [first, second] = server.asked('groups.send')
  expect(second).toEqual(first)
})

it('puts a file up again, once, that the server let go of before the message went', async () => {
  open()
  await screen.findByText('Hello')
  await pick(photo())
  await up()
  server.refuse('groups.send', 'gone')
  server.uploads.clear()
  await send()
  await waitFor(() => expect(row('m2')).toBeTruthy())
  expect(server.methods().filter(method => method === 'groups.files.begin' || method === 'groups.send')).toEqual(['groups.files.begin', 'groups.send', 'groups.files.begin', 'groups.send'])
})

it('keeps the files with the words when the channel is left and opened again', async () => {
  const { unmount } = open()
  await screen.findByText('Hello')
  write('Later')
  await pick(photo())
  await up()
  unmount()
  open()
  await screen.findByText('Hello')
  expect(tiles()).toEqual(['boats.png'])
  expect(words().value).toBe('Later')
  expect(server.asked('groups.files.begin')).toHaveLength(1)
})

it('says that a file can’t be read any more, and sends nothing while it is there', async () => {
  open()
  await screen.findByText('Hello')
  const lost = pdf()
  lost.slice = () => { throw new Error('NotReadableError') }
  lost.arrayBuffer = async () => { throw new Error('NotReadableError') }
  write('Have a look')
  await pick(lost)
  expect(await screen.findByRole('alert')).toHaveTextContent('Prices.pdf can’t be read any more.')
  await send()
  expect(words().value).toBe('Have a look')
  expect(server.asked('groups.send')).toEqual([])
  fireEvent.click(screen.getByRole('button', { name: 'Remove Prices.pdf' }))
  await send()
  await waitFor(() => expect(server.asked('groups.send')).toMatchObject([{ text: 'Have a look' }]))
  expect(server.asked('groups.send')[0]).not.toHaveProperty('files')
})

// Android gives a photo just picked another time of change two seconds later, and its WebView then reads no more of it.
it('reads a file as it is picked: one the phone no longer gives still shows and goes up', async () => {
  const { allow } = open({ writable: false })
  await screen.findByText('Hello')
  const picked = photo()
  await pick(picked)
  await screen.findByRole('img', { name: 'boats.png' })
  picked.slice = () => { throw new Error('NotReadableError') }
  picked.arrayBuffer = async () => { throw new Error('NotReadableError') }
  expect(server.asked('groups.files.begin')).toEqual([])
  allow(true)
  await waitFor(() => expect(server.uploads.get('u1')?.had).toEqual(bytesOf(1000)))
  await send()
  await waitFor(() => expect(row('m2')).toBeTruthy())
  // No picture on screen is the picked file itself.
  expect([...urls.values()]).not.toContain(picked)
})

it('warns of a photo whose location stays in it', async () => {
  open()
  await screen.findByText('Hello')
  await pick(new File([bytesOf(100)], 'IMG_1.heic', { type: 'image/heic' }))
  expect(await screen.findByText('Mousse can’t take the location out of IMG_1.heic. Whoever reads this message may see where it was taken.')).toBeInTheDocument()
})

it('sends a photo without where it was taken, and a name that every computer can save', async () => {
  open()
  await screen.findByText('Hello')
  const { bytes } = jpegWithGps()
  await pick(new File([bytes], '../a\u0000b/c.jpg', { type: 'image/jpeg' }), pdf(10, 'é'.repeat(200) + '.pdf'))
  await up()
  const [first, second] = [...server.uploads.values()]
  expect(first!.name).toBe('.._a_b_c.jpg')
  expect(first!.had.length).toBeLessThan(bytes.length)
  expect(first!.sha256).toBe(hashOf(first!.had))
  expect(second!.name).toBe('é'.repeat(125) + '.pdf')
})
