// What the last person started adding to a message box, and what comes back only after the phone changed hands: a
// photo from the camera, pictures from the library, a command sent from the box. None of it lands in the next person's
// box; the next person's own pictures do, and so does the same person's late result (phoneHandedOver.test.tsx has the
// saved attachments and the pictures read from a file pick).
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AccessListener } from '../../src/connection/types'
import { NetError } from '../../src/net/errors'
import { resetSendingDrafts } from '../../src/ui/components/Composer'
import { FakeMousseConnection, FakeSession } from '../../src/ui/dev/fakeConnection'
import { handOverComposers, loadDraft } from '../../src/ui/lib/composerPrefs'
import { installMatchMedia, renderApp } from './helpers'

/** The native camera and library: Android hands its camera's file to `keepCapturedPhoto`, iOS goes through the plugin. */
const native = vi.hoisted(() => ({ platform: 'android' as 'android' | 'ios', takePhoto: vi.fn(), pickPhotos: vi.fn(), keepCapturedPhoto: vi.fn() }))
vi.mock('../../src/ui/lib/nativePhotos', async (original) => ({
  ...(await original<typeof import('../../src/ui/lib/nativePhotos')>()),
  nativePhotoSources: () => ({ camera: native.platform === 'ios', library: native.platform === 'ios', videoChoice: native.platform === 'android' }),
  takePhoto: native.takePhoto,
  pickPhotos: native.pickPhotos,
  keepCapturedPhoto: native.keepCapturedPhoto,
  releaseCameraFiles: async () => undefined,
}))

/** Pictures picked are read as they are, unless a test holds them back. */
const pictureReads = vi.hoisted(() => ({ waiting: undefined as Promise<void> | undefined }))
vi.mock('../../src/ui/lib/images', async (original) => {
  const real = await original<typeof import('../../src/ui/lib/images')>()
  return { ...real, readImage: async (file: File) => { await pictureReads.waiting; return real.readImage(file) } }
})

const phone = FakeMousseConnection.prototype as { onComputerAccessChange?: unknown }
beforeEach(() => {
  pictureReads.waiting = undefined
  localStorage.clear()
  installMatchMedia()
  native.platform = 'android'
  native.takePhoto.mockReset()
  native.pickPhotos.mockReset()
  native.keepCapturedPhoto.mockReset()
})
afterEach(() => {
  delete phone.onComputerAccessChange
  vi.restoreAllMocks()
  resetSendingDrafts()
})

const NEW_THREAD = [{ name: 'home' as const }, { name: 'new' as const, nodeId: 'node-studio', projectId: 'p-mousse' }]
const THREAD = [{ name: 'home' as const }, { name: 'thread' as const, nodeId: 'node-studio', threadId: 't-voices' }]
const BOT = [{ name: 'home' as const }, { name: 'bot' as const, nodeId: 'node-studio', botId: 'bot-inbox' }]

/** The app, with the owner's hand on whose the phone is on Studio Mac. */
async function open(routes: typeof NEW_THREAD | typeof THREAD | typeof BOT = NEW_THREAD) {
  let tell!: AccessListener
  phone.onComputerAccessChange = (listener: AccessListener) => { tell = listener; return () => undefined }
  renderApp({ signedIn: true, routes })
  const field = routes === BOT ? await screen.findByPlaceholderText('Message Pip', undefined, { timeout: 5000 }) : await screen.findByLabelText('Message')
  await waitFor(() => expect(field).not.toBeDisabled())
  const handOver = () => act(async () => {
    tell('node-studio', 'ended', { handedOver: true })
    tell('node-studio', 'available')
  })
  return { handOver }
}

const png = (name: string) => new File([new Uint8Array([137, 80, 78, 71, 1, 2, 3])], name, { type: 'image/png' })
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)))
/** A result that comes when `give` is called. */
function later<T>() {
  let give!: (value: T) => void
  const promise = new Promise<T>((resolve) => { give = resolve })
  return { promise, give: (value: T) => act(async () => { give(value); await new Promise((resolve) => setTimeout(resolve, 50)) }) }
}

/** Each way a photo comes from the phone, held until `land` gives it `name`. */
const sources = {
  'the Android camera': async () => {
    native.platform = 'android'
    const kept = later<File>()
    native.keepCapturedPhoto.mockReturnValueOnce(kept.promise)
    return (name: string) => {
      fireEvent.change(screen.getByTestId('composer-camera-input'), { target: { files: [png(name)] } })
      return { land: () => kept.give(png(name)) }
    }
  },
  'the iOS camera': async () => {
    native.platform = 'ios'
    const taken = later<File>()
    native.takePhoto.mockReturnValueOnce(taken.promise)
    return (name: string) => {
      fireEvent.click(screen.getByRole('button', { name: 'Attach images' }))
      fireEvent.click(within(screen.getByRole('dialog', { name: 'Attach' })).getByRole('button', { name: /Camera/ }))
      return { land: () => taken.give(png(name)) }
    }
  },
  'the iOS photo library': async () => {
    native.platform = 'ios'
    const picked = later<File[]>()
    native.pickPhotos.mockReturnValueOnce(picked.promise)
    return (name: string) => {
      fireEvent.click(screen.getByRole('button', { name: 'Attach images' }))
      fireEvent.click(within(screen.getByRole('dialog', { name: 'Attach' })).getByRole('button', { name: /Photos/ }))
      return { land: () => picked.give([png(name)]) }
    }
  },
}
const picture = (name: string) => screen.queryByRole('button', { name: `Remove ${name}` })
/** The next person's own picture, from the file picker. */
async function pickOwn(name: string) {
  fireEvent.change(screen.getByTestId('composer-file-input'), { target: { files: [png(name)] } })
  expect(await screen.findByRole('button', { name: `Remove ${name}` })).toBeInTheDocument()
}

it.each(Object.keys(sources) as Array<keyof typeof sources>)('adds no photo from %s that comes after the phone changed hands; the next person’s own picture stays', async (source) => {
  const start = await sources[source]()
  const { handOver } = await open()
  const { land } = start('owner.png')
  await handOver()
  await land()
  expect(picture('owner.png')).toBeNull()
  await pickOwn('guest.png')
  await settle()
  expect(picture('owner.png')).toBeNull()
})

it.each(Object.keys(sources) as Array<keyof typeof sources>)('adds a photo from %s that comes late for the same person', async (source) => {
  const start = await sources[source]()
  await open()
  const { land } = start('mine.png')
  await land()
  expect(await screen.findByRole('button', { name: 'Remove mine.png' })).toBeInTheDocument()
})

/** A send the computer hasn't answered; it fails as access ends, or when `refuse` is called. */
function unanswered() {
  let refuse!: () => void
  const send = vi.spyOn(FakeSession.prototype, 'send').mockImplementation((_thread, _text, options) => new Promise((_, reject) => {
    refuse = () => reject(new NetError('forbidden', 'Not taken.'))
    options?.signal?.addEventListener('abort', () => reject(new NetError('cancelled')))
  }))
  return { send, refuse: () => act(async () => { refuse(); await new Promise((resolve) => setTimeout(resolve, 50)) }) }
}
const type = (text: string) => fireEvent.change(screen.getByLabelText('Message'), { target: { value: text } })

it('puts no command back that the last person picked, once its send fails after the phone changed hands', async () => {
  await open(THREAD)
  const { send, refuse } = unanswered()
  type('/hel')
  fireEvent.click(within(await screen.findByRole('listbox', { name: 'Commands' })).getByRole('option', { name: '/help' }))
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
  // The box stays on screen meanwhile.
  act(() => { handOverComposers('node-studio', []) })
  await refuse()
  expect(screen.getByLabelText('Message')).toHaveValue('')
})

it('puts a picked command back for the same person when its send fails', async () => {
  await open(THREAD)
  const { send, refuse } = unanswered()
  type('/hel')
  fireEvent.click(within(await screen.findByRole('listbox', { name: 'Commands' })).getByRole('option', { name: '/help' }))
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
  await refuse()
  expect(screen.getByLabelText('Message')).toHaveValue('/help')
})

it('neither sends nor puts back the words of a /steer whose send fails after the phone changed hands', async () => {
  const { handOver } = await open(THREAD)
  const { send } = unanswered()
  type('/steer try the other voice')
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
  await handOver()
  await settle()
  expect(send).toHaveBeenCalledTimes(1)
  expect(screen.getByLabelText('Message')).toHaveValue('')
  expect(loadDraft('node-studio.t-voices')).toBe('')
})

it.each([['none once the phone changed hands', true], ['kept for the same person', false]] as const)('in a bot chat that takes files, a photo from the camera that comes late: %s', async (_name, handedOver) => {
  native.platform = 'android'
  const kept = later<File>()
  native.keepCapturedPhoto.mockReturnValueOnce(kept.promise)
  await open(BOT)
  fireEvent.change(screen.getByTestId('composer-camera-input'), { target: { files: [png('owner.png')] } })
  // The box stays on screen meanwhile.
  if (handedOver) act(() => { handOverComposers('node-studio', ['bot-inbox']) })
  await kept.give(png('owner.png'))
  if (!handedOver) {
    expect(await screen.findByRole('button', { name: 'Remove owner.png' })).toBeInTheDocument()
    return
  }
  expect(picture('owner.png')).toBeNull()
  fireEvent.change(screen.getByTestId('composer-photo-input'), { target: { files: [png('guest.png')] } })
  expect(await screen.findByRole('button', { name: 'Remove guest.png' })).toBeInTheDocument()
})

it.each([['none once the phone changed hands', true], ['kept for the same person', false]] as const)('in a thread, a file picked with a picture read late: %s', async (_name, handedOver) => {
  await open(THREAD)
  let read!: () => void
  pictureReads.waiting = new Promise((resolve) => { read = resolve })
  await waitFor(() => expect(screen.getByTestId('composer-file-input')).toBeInTheDocument())
  fireEvent.change(screen.getByTestId('composer-file-input'), { target: { files: [png('owner.png'), new File(['%PDF-1.4'], 'owner.pdf', { type: 'application/pdf' })] } })
  if (handedOver) act(() => { handOverComposers('node-studio', []) })
  await act(async () => { pictureReads.waiting = undefined; read(); await new Promise((resolve) => setTimeout(resolve, 50)) })
  if (!handedOver) {
    expect(await screen.findByRole('group', { name: 'owner.pdf' })).toBeInTheDocument()
    return
  }
  expect(screen.queryByRole('group', { name: /owner\.pdf/ })).toBeNull()
  expect(picture('owner.png')).toBeNull()
})

it('steers a failed /steer as a message for the same person, and puts it back when that fails too', async () => {
  await open(THREAD)
  const { send, refuse } = unanswered()
  type('/steer try the other voice')
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
  await refuse()
  await waitFor(() => expect(send).toHaveBeenCalledTimes(2))
  await refuse()
  await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue('/steer try the other voice'))
})

/** Opens a picker from the attach sheet, as a tap does; the system's own picker then takes its time to answer. */
function openPicker(row: RegExp) {
  fireEvent.click(screen.getByRole('button', { name: 'Attach images' }))
  fireEvent.click(within(screen.getByRole('dialog', { name: 'Attach' })).getByRole('button', { name: row }))
}
const pickers = [['the Android camera', /Camera/, 'composer-camera-input'], ['the photo picker', /Photos/, 'composer-file-input']] as const

it.each(pickers)('adds no picture from %s opened before the phone changed hands; one the next person opens lands', async (_name, row, input) => {
  native.platform = 'android'
  native.keepCapturedPhoto.mockImplementation(async (file: File) => file)
  const { handOver } = await open()
  openPicker(row)
  await handOver()
  fireEvent.change(screen.getByTestId(input), { target: { files: [png('owner.png')] } })
  await settle()
  expect(picture('owner.png')).toBeNull()
  openPicker(row)
  fireEvent.change(screen.getByTestId(input), { target: { files: [png('guest.png')] } })
  expect(await screen.findByRole('button', { name: 'Remove guest.png' })).toBeInTheDocument()
  expect(picture('owner.png')).toBeNull()
})

it.each(pickers)('adds a picture from %s for the same person', async (_name, row, input) => {
  native.platform = 'android'
  native.keepCapturedPhoto.mockImplementation(async (file: File) => file)
  await open()
  openPicker(row)
  fireEvent.change(screen.getByTestId(input), { target: { files: [png('mine.png')] } })
  expect(await screen.findByRole('button', { name: 'Remove mine.png' })).toBeInTheDocument()
})

it.each([['none once the phone changed hands', true], ['shown to the same person', false]] as const)('a late failure of the iOS camera: %s', async (_name, handedOver) => {
  native.platform = 'ios'
  let fail!: () => void
  native.takePhoto.mockReturnValueOnce(new Promise((_, reject) => { fail = () => reject(new Error('The camera stopped.')) }))
  const { handOver } = await open()
  openPicker(/Camera/)
  if (handedOver) await handOver()
  await act(async () => { fail(); await new Promise((resolve) => setTimeout(resolve, 50)) })
  if (handedOver) expect(screen.queryByText('The camera stopped.')).toBeNull()
  else expect(await screen.findByText('The camera stopped.')).toBeInTheDocument()
})
