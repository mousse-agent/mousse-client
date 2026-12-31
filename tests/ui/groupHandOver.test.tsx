import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { Capacitor } from '@capacitor/core'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { bytesToBase64 } from '../../src/connection/speech'
import { LONG_PRESS_MS } from '../../src/ui/components/MessageSelection'
import { ChannelChat, forgetUnconfirmedSends } from '../../src/ui/groups/ChannelChat'
import { FILE_PIECE, type Message, type Request } from '../../src/ui/groups/contract'
import { resetReplyFiles } from '../../src/ui/lib/replyFiles'
import { RouterProvider } from '../../src/ui/state/router'
import { ToastHost } from '../../src/ui/toast/ToastHost'
import { resetToasts } from '../../src/ui/toast/toastStore'
import { atlas, design } from './atlas'
import { wholePage } from './whole'

/**
 * What leaves the app from a channel: a picture saved among the phone's own or shared, and a message shared with its
 * files. Inputs: Android and iPhone, two quick taps, a phone that takes no pictures, files not here yet, one that
 * is gone, a share sheet that is closed.
 */

// The phone: its disk, by folder, and its share sheet.
const phone = vi.hoisted(() => ({
  disk: new Map<string, string>(), /** Name, type and bytes. */ pictures: [] as string[][], shared: [] as { title?: string; text?: string; files?: string[] }[], sheet: undefined as undefined | string,
  takes: true,
}))
vi.mock('@capacitor/filesystem', () => {
  const at = (directory: string, path: string) => `file:///${directory}/${path}`
  return {
    Directory: { Cache: 'cache' },
    Filesystem: {
      rmdir: async ({ path, directory }: any) => { for (const key of [...phone.disk.keys()]) if (key.startsWith(at(directory, path) + '/')) phone.disk.delete(key) },
      deleteFile: async ({ path, directory }: any) => { phone.disk.delete(at(directory, path)) },
      writeFile: async ({ path, directory, data }: any) => { phone.disk.set(at(directory, path), atob(data)) },
      appendFile: async ({ path, directory, data }: any) => { phone.disk.set(at(directory, path), phone.disk.get(at(directory, path)) + atob(data)) },
      getUri: async ({ path, directory }: any) => ({ uri: at(directory, path) }),
    },
  }
})
vi.mock('@capacitor/core', async original => {
  const real = await original<typeof import('@capacitor/core')>()
  const files = { savePicture: async ({ uri, name, mimeType }: any) => {
    if (!phone.takes) throw new Error('unsupported')
    phone.pictures.push([name, mimeType, phone.disk.get(uri)!])
  } }
  return { ...real, registerPlugin: (name: string, ...rest: []) => (name === 'MousseFiles' ? files : real.registerPlugin(name, ...rest)) }
})
vi.mock('@capacitor/share', () => ({ Share: { share: async (what: { files?: string[] }) => {
  // What the sheet is given is there as it opens.
  for (const file of what.files ?? []) if (!phone.disk.has(file)) throw new Error('no such file')
  phone.shared.push(what)
  if (phone.sheet) throw new Error(phone.sheet)
} } }))

const text = (bytes: Uint8Array) => Array.from(bytes, byte => String.fromCharCode(byte)).join('')
const bytesOf = (size: number, of = 1) => Uint8Array.from({ length: size }, (_, index) => (index * of) % 251)
const BOATS = bytesOf(FILE_PIECE + 5), LETTERS = bytesOf(30, 3), PRICES = bytesOf(40, 7)
const refusing = new Map<string, string>()
const reads = vi.fn()
async function open(messages: { text: string; files?: { name: string; type: string; bytes: Uint8Array }[] }[]) {
  const list: Message[] = messages.map(({ text, files }, index) => ({
    messageId: `m${index + 1}`, sequence: String(index + 1), memberId: 'jo', text: text || 'Sent a file. Update Mousse to see it.', ...(text ? {} : { fallback: true }),
    ...(files ? { files: files.map(({ name, type, bytes }, at) => ({ index: at, name, type, size: String(bytes.length), sha256: `${index}-${at}` })) } : {}),
  }))
  const request = (async (method: string, input: any) => {
    if (method === 'groups.open') return wholePage({ groupId: 'atlas', channelId: 'd', head: String(list.length), messages: list })
    if (method !== 'groups.files.read') throw { code: 'unavailable' }
    const { name, bytes } = messages[Number(input.messageId.slice(1)) - 1]!.files![input.index]!, from = Number(input.offset)
    reads(name)
    if (refusing.has(name)) throw { code: refusing.get(name) }
    return { offset: input.offset, size: String(bytes.length), sha256: `${Number(input.messageId.slice(1)) - 1}-${input.index}`, data: bytesToBase64(bytes.subarray(from, from + FILE_PIECE)), more: from + FILE_PIECE < bytes.length }
  }) as unknown as Request
  const group = atlas()
  render(<RouterProvider><ChannelChat group={group} channel={design(group)} request={request} writable /><ToastHost /></RouterProvider>)
}
const PICTURES = [{ name: 'boats.png', type: 'image/png', bytes: BOATS }, { name: 'letters', type: 'image/jpeg', bytes: LETTERS }]
/** The picture over the whole screen, drawn. */
async function full(name: string) {
  fireEvent.click(await screen.findByLabelText(`Open ${name}`))
  return screen.getByRole('dialog', { name })
}
const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })) })

let platform: 'android' | 'ios'
beforeEach(() => {
  platform = 'android'
  phone.disk.clear(); phone.pictures.length = 0; phone.shared.length = 0; phone.sheet = undefined; phone.takes = true
  refusing.clear(); reads.mockClear()
  vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true)
  vi.spyOn(Capacitor, 'getPlatform').mockImplementation(() => platform)
  let made = 0
  URL.createObjectURL = vi.fn(() => `blob:${++made}`)
  URL.revokeObjectURL = vi.fn()
  // Every picture is drawn at once.
  vi.spyOn(HTMLImageElement.prototype, 'complete', 'get').mockReturnValue(true)
  vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(800)
})
afterEach(() => { cleanup(); forgetUnconfirmedSends(); resetReplyFiles(); resetToasts(); vi.restoreAllMocks() })

it('saves the picture on screen among the phone’s own, without reading it from the server again', async () => {
  await open([{ text: 'Both', files: PICTURES }])
  await screen.findByLabelText('Open letters')
  await full('boats.png')
  reads.mockClear()
  await press('Save')
  await waitFor(() => expect(phone.pictures).toEqual([['boats.png', 'image/png', text(BOATS)]]))
  expect(await screen.findByText('Picture saved')).toBeInTheDocument()
  expect(phone.shared).toEqual([])
  // The next one, a photo with no ending to its name: its type says what it is.
  fireEvent.click(screen.getByRole('button', { name: 'Close image' }))
  await full('letters')
  await press('Save')
  await waitFor(() => expect(phone.pictures.at(-1)).toEqual(['letters', 'image/jpeg', text(LETTERS)]))
  expect(reads).not.toHaveBeenCalled()
})

it('acts on the picture stepped to, not the one that was opened', async () => {
  await open([{ text: 'Both', files: PICTURES }])
  await screen.findByLabelText('Open letters')
  await full('boats.png')
  await press('Next image')
  await press('Share')
  await waitFor(() => expect(phone.shared).toHaveLength(1))
  expect(phone.disk.get(phone.shared[0]!.files![0]!)).toBe(text(LETTERS))
})

it('saves a picture once for two quick taps', async () => {
  await open([{ text: 'Both', files: PICTURES }])
  await full('boats.png')
  const button = screen.getByRole('button', { name: 'Save' })
  await act(async () => { fireEvent.click(button); fireEvent.click(button) })
  await screen.findByText('Picture saved')
  expect(phone.pictures).toHaveLength(1)
})

it('offers the picture with the share sheet on a phone that does not take it, and does not say it is saved', async () => {
  phone.takes = false
  await open([{ text: 'Both', files: PICTURES }])
  await full('boats.png')
  await press('Save')
  await waitFor(() => expect(phone.shared).toHaveLength(1))
  expect(screen.queryByText('Picture saved')).toBeNull()
})

it('has only Share on an iPhone, whose sheet saves it', async () => {
  platform = 'ios'
  await open([{ text: 'Both', files: PICTURES }])
  const viewer = await full('boats.png')
  expect(within(viewer).queryByRole('button', { name: 'Save' })).toBeNull()
  phone.sheet = 'Share canceled'
  await press('Share')
  await waitFor(() => expect(phone.shared).toHaveLength(1))
  // Closing the sheet is no failure.
  expect(screen.queryByText('Could not share')).toBeNull()
  expect(viewer).toBeInTheDocument()
})

const NOTES = [{ name: 'Prices.pdf', type: 'application/pdf', bytes: PRICES }, { name: 'boats.png', type: 'image/png', bytes: BOATS }]
function hold(element: Element) {
  vi.useFakeTimers()
  fireEvent.touchStart(element, { touches: [{ identifier: 0, clientX: 80, clientY: 80 }] })
  act(() => { vi.advanceTimersByTime(LONG_PRESS_MS + 10) })
  fireEvent.touchEnd(element, { touches: [], changedTouches: [{ identifier: 0 }] })
  vi.useRealTimers()
}
const row = (id: string) => document.querySelector(`[data-message-id="${id}"]`)!
/** By name, from the drawer over what is held. */
const share = async () => { await press('More'); await press('Share') }
/** What the share sheet was given: words, and each file's bytes. */
const given = () => phone.shared.map(({ text: words, files }) => ({ words, files: files?.map(file => phone.disk.get(file)) }))

it('shares a message’s words together with all its files', async () => {
  await open([{ text: 'The prices, and the boats', files: NOTES }])
  await screen.findByText('The prices, and the boats')
  hold(row('m1'))
  await share()
  await waitFor(() => expect(given()).toEqual([{ words: 'The prices, and the boats', files: [text(PRICES), text(BOATS)] }]))
  expect(phone.shared[0]!.files!.map(file => file.split('/').at(-1))).toEqual(['Prices.pdf', 'boats.png'])
})

it('shares only the files of a message without words, however many', async () => {
  await open([{ text: '', files: NOTES }, { text: '', files: [NOTES[0]!] }])
  await screen.findByLabelText('Open boats.png')
  hold(row('m1'))
  await share()
  await waitFor(() => expect(given()).toEqual([{ words: undefined, files: [text(PRICES), text(BOATS)] }]))
  hold(row('m2'))
  await share()
  await waitFor(() => expect(given().at(-1)).toEqual({ words: undefined, files: [text(PRICES)] }))
})

it('shares several messages with the files of each, in their order', async () => {
  await open([{ text: 'First', files: [NOTES[1]!] }, { text: '', files: [NOTES[0]!] }, { text: 'Last' }])
  await screen.findByText('First')
  hold(row('m1'))
  await press('More')
  await press('Select more')
  for (const id of ['m3', 'm2']) fireEvent.click(row(id), { detail: 1 })
  await press('Share')
  await waitFor(() => expect(given()).toEqual([{ words: 'First\n\nLast', files: [text(BOATS), text(PRICES)] }]))
})

it('shares only words with no files picked', async () => {
  const shared = vi.fn(async () => {})
  Object.defineProperty(navigator, 'share', { configurable: true, value: shared })
  try {
    await open([{ text: 'First', files: [NOTES[1]!] }, { text: 'Last' }])
    await screen.findByText('Last')
    hold(row('m2'))
    await share()
    await waitFor(() => expect(shared).toHaveBeenCalledWith({ text: 'Last' }))
    expect(phone.shared).toEqual([])
  } finally { delete (navigator as { share?: unknown }).share }
})

it('says that it could not share when a file no longer comes, and shares nothing', async () => {
  refusing.set('Prices.pdf', 'gone')
  await open([{ text: 'The prices, and the boats', files: NOTES }])
  await screen.findByText('The prices, and the boats')
  hold(row('m1'))
  await share()
  expect(await screen.findByText('Could not share')).toBeInTheDocument()
  expect(phone.shared).toEqual([])
})
