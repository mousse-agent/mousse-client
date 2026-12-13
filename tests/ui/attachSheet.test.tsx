import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { installMatchMedia, renderApp } from './helpers'
import { Sheet } from '../../src/ui/components/Sheet'
import { FakeSession } from '../../src/ui/dev/fakeConnection'

const native = vi.hoisted(() => ({ on: false, platform: 'android' as 'android' | 'ios', takePhoto: vi.fn(), pickPhotos: vi.fn() }))
vi.mock('../../src/ui/lib/nativePhotos', async (original) => ({
  ...(await original<typeof import('../../src/ui/lib/nativePhotos')>()),
  nativePhotoSources: () => ({ camera: native.on && native.platform === 'ios', library: native.on && native.platform === 'ios', videoChoice: native.on && native.platform === 'android' }),
  takePhoto: native.takePhoto,
  pickPhotos: native.pickPhotos
}))

beforeEach(() => {
  installMatchMedia()
  native.on = false
  native.platform = 'android'
  native.takePhoto.mockReset()
  native.pickPhotos.mockReset()
})
afterEach(() => vi.restoreAllMocks())

async function openThread() {
  renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'thread', nodeId: 'node-studio', threadId: 't-voices' }] })
  await screen.findByRole('button', { name: /^Thread settings: / })
  // What the computer takes is read as the thread opens.
  await waitFor(() => expect(screen.getByTestId('composer-camera-input')).toHaveAttribute('accept', expect.any(String)))
  fireEvent.click(screen.getByRole('button', { name: 'Attach' }))
  return screen.findByRole('dialog', { name: 'Attach' })
}

const clicks = (testId: string) => {
  const clicked = vi.fn()
  screen.getByTestId(testId).addEventListener('click', clicked)
  return clicked
}

describe('attach sheet in the app', () => {
  it('on Android, asks Photo or Video first: each with the system camera, which hands over its own file', async () => {
    native.on = true
    let sheet = await openThread()
    const camera = clicks('composer-camera-input')
    const photoCamera = clicks('composer-photo-camera-input')
    expect(screen.getByTestId('composer-photo-camera-input')).toHaveAttribute('accept', 'image/*')
    expect(screen.getByTestId('composer-photo-camera-input')).toHaveAttribute('capture', 'environment')
    fireEvent.click(within(sheet).getByRole('button', { name: /Camera/ }))
    let choice = await screen.findByRole('dialog', { name: 'Camera' })
    fireEvent.click(within(choice).getByRole('button', { name: /Photo/ }))
    expect(photoCamera).toHaveBeenCalledOnce()
    expect(native.takePhoto).not.toHaveBeenCalled()
    expect(camera).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Attach' }))
    sheet = await screen.findByRole('dialog', { name: 'Attach' })
    const video = clicks('composer-video-input')
    expect(screen.getByTestId('composer-video-input')).toHaveAttribute('accept', 'video/*')
    expect(screen.getByTestId('composer-video-input')).toHaveAttribute('capture', 'environment')
    fireEvent.click(within(sheet).getByRole('button', { name: /Camera/ }))
    choice = await screen.findByRole('dialog', { name: 'Camera' })
    fireEvent.click(within(choice).getByRole('button', { name: /Video/ }))
    expect(video).toHaveBeenCalledOnce()
  })

  it('on iOS, the camera and the library take videos through the system picker', async () => {
    native.on = true
    native.platform = 'ios'
    let sheet = await openThread()
    const camera = clicks('composer-camera-input')
    fireEvent.click(within(sheet).getByRole('button', { name: /Camera/ }))
    expect(camera).toHaveBeenCalledOnce()
    expect(native.takePhoto).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Attach' }))
    sheet = await screen.findByRole('dialog', { name: 'Attach' })
    const photos = clicks('composer-photo-input')
    fireEvent.click(within(sheet).getByRole('button', { name: /Photos/ }))
    expect(photos).toHaveBeenCalledOnce()
    expect(native.pickPhotos).not.toHaveBeenCalled()
  })

  it('on Android, the photo camera stays there for a computer without videos', async () => {
    native.on = true
    vi.spyOn(FakeSession.prototype, 'threadFiles').mockResolvedValue({ files: true, videos: false, maxFiles: 10, maxBytes: 18 * 1024 * 1024 })
    await openThread()
    await waitFor(() => expect(screen.queryByTestId('composer-video-input')).not.toBeInTheDocument())
    expect(screen.getByTestId('composer-photo-camera-input')).toHaveAttribute('capture', 'environment')
  })

  it('picks pictures from the native library for a computer without videos, and a closed picker shows no error', async () => {
    native.on = true
    native.platform = 'ios'
    vi.spyOn(FakeSession.prototype, 'threadFiles').mockResolvedValue({ files: true, videos: false, maxFiles: 10, maxBytes: 18 * 1024 * 1024 })
    native.pickPhotos.mockRejectedValue(new Error('User cancelled photos app'))
    const sheet = await openThread()
    await waitFor(() => expect(within(sheet).getByRole('button', { name: /Photos/ })).toHaveTextContent('Pictures only'))
    fireEvent.click(within(sheet).getByRole('button', { name: /Photos/ }))
    await waitFor(() => expect(native.pickPhotos).toHaveBeenCalledWith(16))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})

describe('sheet focus', () => {
  it('wraps Tab and Shift+Tab inside the open sheet', () => {
    render(<><button>Outside</button><Sheet open title="Attach" onClose={() => undefined}><button>First row</button><button>Last row</button><input type="file" hidden tabIndex={-1} /><div hidden><button>Folded</button></div><button tabIndex={-1}>Skipped</button></Sheet></>)
    const close = screen.getByRole('button', { name: 'Close' })
    const last = screen.getByRole('button', { name: 'Last row' })
    last.focus()
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(document.activeElement).toBe(close)
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(last)
    screen.getByRole('button', { name: 'Outside' }).focus()
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(document.activeElement).toBe(close)
  })
})
