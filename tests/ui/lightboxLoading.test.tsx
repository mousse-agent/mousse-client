import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ImageGalleryContext, ImageLightbox } from '../../src/ui/timeline/ImageLightbox'

const GALLERY = [{ src: 'https://example.com/a.png', name: 'A' }, { src: 'https://example.com/b.png', name: 'B' }]
const picture = () => screen.getByRole('dialog').querySelector('img')

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('lightbox loading state', () => {
  it('shows a spinner and hides the picture until it loads, then shows the picture', () => {
    render(<ImageLightbox src="https://example.com/a.png" name="Shot" onClose={() => {}} />)
    expect(screen.getByRole('status')).toHaveTextContent('Loading image')
    expect(picture()).toHaveAttribute('data-loading')
    expect(screen.getByRole('button', { name: 'Zoom in' })).toBeDisabled()
    fireEvent.load(picture()!)
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    expect(picture()).not.toHaveAttribute('data-loading')
    expect(screen.getByRole('button', { name: 'Zoom in' })).toBeEnabled()
  })

  it('keeps the spinner until the loaded picture is decoded', async () => {
    let decoded!: () => void
    Object.defineProperty(HTMLImageElement.prototype, 'decode', { configurable: true, value: () => new Promise<void>((resolve) => { decoded = resolve }) })
    try {
      render(<ImageLightbox src="https://example.com/a.png" name="Shot" onClose={() => {}} />)
      fireEvent.load(picture()!)
      expect(screen.getByRole('status')).toHaveTextContent('Loading image')
      await act(async () => decoded())
      expect(screen.queryByRole('status')).not.toBeInTheDocument()
    } finally {
      delete (HTMLImageElement.prototype as { decode?: unknown }).decode
    }
  })

  it('shows a picture whose decode fails once it has loaded', async () => {
    Object.defineProperty(HTMLImageElement.prototype, 'decode', { configurable: true, value: () => Promise.reject(new Error('EncodingError')) })
    try {
      render(<ImageLightbox src="https://example.com/a.png" name="Shot" onClose={() => {}} />)
      fireEvent.load(picture()!)
      await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument())
      expect(picture()).not.toHaveAttribute('data-loading')
    } finally {
      delete (HTMLImageElement.prototype as { decode?: unknown }).decode
    }
  })

  it('never shows the spinner for a picture already in the cache', () => {
    vi.spyOn(HTMLImageElement.prototype, 'complete', 'get').mockReturnValue(true)
    vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(800)
    render(<ImageLightbox src="https://example.com/a.png" name="Shot" onClose={() => {}} />)
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    expect(picture()).not.toHaveAttribute('data-loading')
  })

  it('says a picture that fails to load cannot be shown, and still closes', () => {
    let closed = false
    render(<ImageLightbox src="https://example.com/a.png" name="Shot" onClose={() => { closed = true }} />)
    fireEvent.error(picture()!)
    expect(screen.getByRole('status')).toHaveTextContent("This image can't be shown")
    expect(picture()).toBeNull()
    expect(screen.getByRole('button', { name: 'Zoom in' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Close image' }))
    expect(closed).toBe(true)
  })

  it('loads each picture of the set on its own and remembers ones already shown', () => {
    render(
      <ImageGalleryContext.Provider value={GALLERY}>
        <ImageLightbox src={GALLERY[0].src} name="A" onClose={() => {}} />
      </ImageGalleryContext.Provider>
    )
    fireEvent.load(picture()!)
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Next image' }))
    expect(screen.getByRole('dialog')).toHaveAttribute('aria-label', 'B')
    expect(screen.getByRole('status')).toHaveTextContent('Loading image')
    fireEvent.error(picture()!)
    expect(screen.getByRole('status')).toHaveTextContent("This image can't be shown")
    fireEvent.click(screen.getByRole('button', { name: 'Previous image' }))
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    expect(picture()).toHaveAttribute('src', GALLERY[0].src)
  })

  it('opens with the spinner while the caller still fetches the picture, then shows it or the failure', () => {
    const view = render(<ImageLightbox src={undefined} name="Shot" onClose={() => {}} />)
    expect(screen.getByRole('dialog')).toHaveAttribute('aria-label', 'Shot')
    expect(screen.getByRole('status')).toHaveTextContent('Loading image')
    expect(picture()).toBeNull()
    view.rerender(<ImageLightbox src="blob:1" name="Shot" onClose={() => {}} />)
    expect(picture()).toHaveAttribute('src', 'blob:1')
    fireEvent.load(picture()!)
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    view.rerender(<ImageLightbox src={undefined} failed name="Shot" onClose={() => {}} />)
    expect(screen.getByRole('status')).toHaveTextContent("This image can't be shown")
  })
})
