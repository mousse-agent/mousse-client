import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { installMatchMedia, renderApp } from './helpers'
import { Sheet } from '../../src/ui/components/Sheet'

const native = vi.hoisted(() => ({ on: false, takePhoto: vi.fn(), pickPhotos: vi.fn() }))
vi.mock('../../src/ui/lib/nativePhotos', async (original) => ({
  ...(await original<typeof import('../../src/ui/lib/nativePhotos')>()),
  nativePhotoSources: () => ({ camera: native.on, library: native.on }),
  takePhoto: native.takePhoto,
  pickPhotos: native.pickPhotos
}))

beforeEach(() => {
  installMatchMedia()
  native.on = false
  native.takePhoto.mockReset()
  native.pickPhotos.mockReset()
})

async function openThread() {
  renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'thread', nodeId: 'node-studio', threadId: 't-voices' }] })
  await screen.findByRole('button', { name: /^Thread settings: / })
  fireEvent.click(screen.getByRole('button', { name: 'Attach images' }))
  return screen.findByRole('dialog', { name: 'Attach' })
}

describe('attach sheet in the app', () => {
  it('takes a photo with the native camera instead of the file input', async () => {
    native.on = true
    native.takePhoto.mockResolvedValue(new File([new Uint8Array([255, 216, 255, 1])], 'photo-1.jpg', { type: 'image/jpeg' }))
    const sheet = await openThread()
    const input = screen.getByTestId('composer-camera-input')
    const clicked = vi.fn()
    input.addEventListener('click', clicked)
    fireEvent.click(within(sheet).getByRole('button', { name: /Camera/ }))
    expect(native.takePhoto).toHaveBeenCalledOnce()
    expect(clicked).not.toHaveBeenCalled()
    expect(await screen.findByRole('button', { name: 'Remove photo-1.jpg' })).toBeInTheDocument()
  })

  it('picks from the native library, and a closed picker shows no error', async () => {
    native.on = true
    native.pickPhotos.mockRejectedValue(new Error('User cancelled photos app'))
    const sheet = await openThread()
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
