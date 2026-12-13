import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ImageGalleryContext, ImageLightbox } from '../../src/ui/timeline/ImageLightbox'

const GALLERY = [{ src: 'https://example.com/a.png', name: 'A' }, { src: 'https://example.com/b.png', name: 'B' }]
const picture = () => screen.getByRole('dialog').querySelector('img')
const renderGallery = () =>
  render(
    <ImageGalleryContext.Provider value={GALLERY}>
      <ImageLightbox src={GALLERY[0].src} name="A" onClose={() => {}} />
    </ImageGalleryContext.Provider>
  )

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('lightbox loading state', () => {
  it('shows a spinner and hides the picture until it loads, then shows the picture', () => {
    render(<ImageLightbox src="https://example.com/a.png" name="Shot" onClose={() => {}} />)
    expect(screen.getByRole('status')).toHaveTextContent('Loading image')
    expect(picture()).toHaveAttribute('data-loading')
    expect(screen.getByRole('button', { name: 'Zoom in' })).toHaveAttribute('aria-disabled', 'true')
    fireEvent.load(picture()!)
    expect(screen.getByRole('status')).toBeEmptyDOMElement()
    expect(picture()).not.toHaveAttribute('data-loading')
    expect(screen.getByRole('button', { name: 'Zoom in' })).toHaveAttribute('aria-disabled', 'false')
  })

  it('keeps the spinner until the loaded picture is decoded', async () => {
    let decoded!: () => void
    Object.defineProperty(HTMLImageElement.prototype, 'decode', { configurable: true, value: () => new Promise<void>((resolve) => { decoded = resolve }) })
    try {
      render(<ImageLightbox src="https://example.com/a.png" name="Shot" onClose={() => {}} />)
      fireEvent.load(picture()!)
      expect(screen.getByRole('status')).toHaveTextContent('Loading image')
      await act(async () => decoded())
      expect(screen.getByRole('status')).toBeEmptyDOMElement()
    } finally {
      delete (HTMLImageElement.prototype as { decode?: unknown }).decode
    }
  })

  it('says a picture was drawn only once decoded, and never after the viewer closed', async () => {
    const decodes: Array<{ ok: () => void; fail: () => void }> = []
    Object.defineProperty(HTMLImageElement.prototype, 'decode', { configurable: true, value: () => new Promise<void>((ok, fail) => { decodes.push({ ok, fail: () => fail(new Error('EncodingError')) }) }) })
    try {
      const onDrawn = vi.fn()
      const first = render(<ImageLightbox src="blob:a" name="a" onClose={() => undefined} onDrawn={onDrawn} />)
      fireEvent.load(screen.getByRole('dialog').querySelector('img')!)
      await act(async () => decodes[0]!.ok())
      expect(onDrawn).toHaveBeenCalledTimes(1)
      first.unmount()
      // Closed while decoding: nothing is said, even once the decode ends.
      const second = render(<ImageLightbox src="blob:b" name="b" onClose={() => undefined} onDrawn={onDrawn} />)
      fireEvent.load(screen.getByRole('dialog').querySelector('img')!)
      second.unmount()
      await act(async () => decodes[1]!.ok())
      // A decode that fails is not a drawing.
      render(<ImageLightbox src="blob:c" name="c" onClose={() => undefined} onDrawn={onDrawn} />)
      fireEvent.load(screen.getByRole('dialog').querySelector('img')!)
      await act(async () => decodes[2]!.fail())
      expect(onDrawn).toHaveBeenCalledTimes(1)
    } finally {
      delete (HTMLImageElement.prototype as { decode?: unknown }).decode
    }
  })

  it('shows a picture whose decode fails once it has loaded', async () => {
    Object.defineProperty(HTMLImageElement.prototype, 'decode', { configurable: true, value: () => Promise.reject(new Error('EncodingError')) })
    try {
      render(<ImageLightbox src="https://example.com/a.png" name="Shot" onClose={() => {}} />)
      fireEvent.load(picture()!)
      await waitFor(() => expect(screen.getByRole('status')).toBeEmptyDOMElement())
      expect(picture()).not.toHaveAttribute('data-loading')
    } finally {
      delete (HTMLImageElement.prototype as { decode?: unknown }).decode
    }
  })

  it('never shows the spinner for a picture already in the cache', () => {
    vi.spyOn(HTMLImageElement.prototype, 'complete', 'get').mockReturnValue(true)
    vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(800)
    render(<ImageLightbox src="https://example.com/a.png" name="Shot" onClose={() => {}} />)
    expect(screen.getByRole('status')).toBeEmptyDOMElement()
    expect(picture()).not.toHaveAttribute('data-loading')
  })

  it('says a picture that fails to load cannot be shown, and still closes', () => {
    let closed = false
    render(<ImageLightbox src="https://example.com/a.png" name="Shot" onClose={() => { closed = true }} />)
    fireEvent.error(picture()!)
    expect(screen.getByRole('status')).toHaveTextContent("This image can't be shown")
    expect(picture()).toBeNull()
    expect(screen.getByRole('button', { name: 'Zoom in' })).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(screen.getByRole('button', { name: 'Close image' }))
    expect(closed).toBe(true)
  })

  it('loads each picture of the set on its own, and afresh when it is shown again', () => {
    renderGallery()
    fireEvent.load(picture()!)
    expect(screen.getByRole('status')).toBeEmptyDOMElement()
    fireEvent.click(screen.getByRole('button', { name: 'Next image' }))
    expect(screen.getByRole('dialog')).toHaveAttribute('aria-label', 'B')
    expect(screen.getByRole('status')).toHaveTextContent('Loading image')
    fireEvent.error(picture()!)
    expect(screen.getByRole('status')).toHaveTextContent("This image can't be shown")
    // A, let go by the browser meanwhile, loads again with the spinner rather than showing an empty frame.
    fireEvent.click(screen.getByRole('button', { name: 'Previous image' }))
    expect(screen.getByRole('status')).toHaveTextContent('Loading image')
    expect(picture()).toHaveAttribute('data-loading')
    fireEvent.load(picture()!)
    expect(screen.getByRole('status')).toBeEmptyDOMElement()
    // B, which failed before, gets another try.
    fireEvent.click(screen.getByRole('button', { name: 'Next image' }))
    expect(screen.getByRole('status')).toHaveTextContent('Loading image')
    fireEvent.load(picture()!)
    expect(screen.getByRole('status')).toBeEmptyDOMElement()
  })

  it('never lets a late decode of a picture stepped away from show or hide the next one', async () => {
    const decodes: Array<() => void> = []
    Object.defineProperty(HTMLImageElement.prototype, 'decode', { configurable: true, value: () => new Promise<void>((resolve) => { decodes.push(resolve) }) })
    try {
      renderGallery()
      fireEvent.load(picture()!)
      fireEvent.click(screen.getByRole('button', { name: 'Next image' }))
      // A's decode ends while B is still loading: B keeps its spinner.
      await act(async () => decodes[0]())
      expect(screen.getByRole('status')).toHaveTextContent('Loading image')
      expect(picture()).toHaveAttribute('data-loading')
      // Back to A, which starts decoding again, then on to B: B finishes first, then A's late decode ends.
      fireEvent.click(screen.getByRole('button', { name: 'Previous image' }))
      fireEvent.load(picture()!)
      fireEvent.click(screen.getByRole('button', { name: 'Next image' }))
      fireEvent.load(picture()!)
      await act(async () => decodes[2]())
      expect(screen.getByRole('status')).toBeEmptyDOMElement()
      await act(async () => decodes[1]())
      expect(screen.getByRole('status')).toBeEmptyDOMElement()
      expect(picture()).not.toHaveAttribute('data-loading')
    } finally {
      delete (HTMLImageElement.prototype as { decode?: unknown }).decode
    }
  })

  it('loads afresh when the picture it shows changes and changes back', () => {
    const view = render(<ImageLightbox src="blob:a" name="Shot" onClose={() => {}} />)
    fireEvent.load(picture()!)
    expect(screen.getByRole('status')).toBeEmptyDOMElement()
    view.rerender(<ImageLightbox src="blob:b" name="Shot" onClose={() => {}} />)
    expect(screen.getByRole('status')).toHaveTextContent('Loading image')
    view.rerender(<ImageLightbox src="blob:a" name="Shot" onClose={() => {}} />)
    expect(screen.getByRole('status')).toHaveTextContent('Loading image')
    expect(picture()).toHaveAttribute('data-loading')
    fireEvent.load(picture()!)
    expect(screen.getByRole('status')).toBeEmptyDOMElement()
  })

  it('keeps focus on Zoom when stepping to a picture that is still loading', () => {
    vi.spyOn(HTMLImageElement.prototype, 'complete', 'get').mockReturnValue(true)
    vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(800)
    renderGallery()
    vi.restoreAllMocks()
    const zoom = screen.getByRole('button', { name: 'Zoom in' })
    zoom.focus()
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    expect(screen.getByRole('dialog')).toHaveAttribute('aria-label', 'B')
    expect(zoom).toHaveAttribute('aria-disabled', 'true')
    expect(document.activeElement).toBe(zoom)
    fireEvent.click(zoom)
    expect(screen.getByRole('button', { name: 'Zoom in' })).toHaveAttribute('aria-pressed', 'false')
  })

  it('opens with the spinner while the caller still fetches the picture, then shows it or the failure', () => {
    const view = render(<ImageLightbox src={undefined} name="Shot" onClose={() => {}} />)
    expect(screen.getByRole('dialog')).toHaveAttribute('aria-label', 'Shot')
    expect(screen.getByRole('status')).toHaveTextContent('Loading image')
    expect(picture()).toBeNull()
    view.rerender(<ImageLightbox src="blob:1" name="Shot" onClose={() => {}} />)
    expect(picture()).toHaveAttribute('src', 'blob:1')
    fireEvent.load(picture()!)
    expect(screen.getByRole('status')).toBeEmptyDOMElement()
    view.rerender(<ImageLightbox src={undefined} failed name="Shot" onClose={() => {}} />)
    expect(screen.getByRole('status')).toHaveTextContent("This image can't be shown")
  })
})
