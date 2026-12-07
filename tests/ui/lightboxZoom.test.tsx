import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { clampZoom, ImageGalleryContext, ImageLightbox, zoomAt } from '../../src/ui/timeline/ImageLightbox'

const GALLERY = [{ src: 'https://example.com/a.png', name: 'A' }, { src: 'https://example.com/b.png', name: 'B' }]
const at = (x: number, y = 100) => ({ clientX: x, clientY: y })
function renderGallery(onClose = () => {}) {
  return render(
    <ImageGalleryContext.Provider value={GALLERY}>
      <ImageLightbox src={GALLERY[0].src} name="A" onClose={onClose} />
    </ImageGalleryContext.Provider>
  )
}

// Zoom acts on a picture that is there: every picture here is already in the cache (complete, with a size).
beforeEach(() => {
  vi.spyOn(HTMLImageElement.prototype, 'complete', 'get').mockReturnValue(true)
  vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(800)
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('lightbox zoom', () => {
  it('zooms in on the tapped point and keeps the picture over its frame', () => {
    expect(zoomAt(2, 50, -20)).toEqual({ scale: 2, x: -50, y: 20 })
    expect(clampZoom({ scale: 3, x: 500, y: -500 }, 200, 100)).toEqual({ scale: 3, x: 200, y: -100 })
    expect(clampZoom({ scale: 9, x: 0, y: 0 }, 200, 100).scale).toBe(5)
    expect(clampZoom({ scale: 0.5, x: 10, y: 10 }, 200, 100)).toEqual({ scale: 1, x: 0, y: 0 })
  })

  it('zooms with the Zoom button and back out', () => {
    let closed = false
    render(<ImageLightbox src="https://example.com/a.png" name="Shot" onClose={() => { closed = true }} />)
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
    expect(screen.getByRole('button', { name: 'Zoom out' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('dialog').querySelector('img')?.style.transform).toContain('scale(2.5)')
    fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }))
    expect(screen.getByRole('button', { name: 'Zoom in' })).toHaveAttribute('aria-pressed', 'false')
    expect(closed).toBe(false)
  })

  it('stays open when Zoom follows a click on the picture', () => {
    vi.useFakeTimers()
    let closed = false
    render(<ImageLightbox src="https://example.com/a.png" name="Shot" onClose={() => { closed = true }} />)
    fireEvent.click(screen.getByRole('dialog'), { detail: 1 })
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
    vi.advanceTimersByTime(1000)
    expect(closed).toBe(false)
  })

  it('moves a zoomed picture with the mouse without closing it', () => {
    vi.useFakeTimers()
    let closed = false
    render(<ImageLightbox src="https://example.com/a.png" name="Shot" onClose={() => { closed = true }} />)
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
    const dialog = screen.getByRole('dialog')
    fireEvent.mouseDown(dialog, { button: 0, clientX: 100, clientY: 100 })
    fireEvent.mouseMove(dialog, { clientX: 160, clientY: 100 })
    fireEvent.mouseUp(dialog)
    fireEvent.click(dialog, { detail: 1 })
    vi.advanceTimersByTime(1000)
    expect(closed).toBe(false)
    expect(screen.getByRole('button', { name: 'Zoom out' })).toBeInTheDocument()
  })

  it('treats a pinch back to 1x as a pinch until every finger lifts, so a leftover drag never swipes', () => {
    renderGallery()
    const dialog = screen.getByRole('dialog')
    fireEvent.touchStart(dialog, { touches: [at(100), at(200)] })
    fireEvent.touchMove(dialog, { touches: [at(120), at(180)] })
    fireEvent.touchEnd(dialog, { touches: [at(180)], changedTouches: [at(120)] })
    fireEvent.touchMove(dialog, { touches: [at(100)] })
    fireEvent.touchEnd(dialog, { touches: [], changedTouches: [at(100)] })
    expect(dialog).toHaveAttribute('aria-label', 'A')
  })

  it('zooms on a double tap only when the taps are close together', () => {
    vi.useFakeTimers()
    let closed = false
    renderGallery(() => { closed = true })
    const dialog = screen.getByRole('dialog')
    fireEvent.touchStart(dialog, { touches: [at(100)] })
    fireEvent.touchEnd(dialog, { touches: [], changedTouches: [at(100)] })
    fireEvent.touchStart(dialog, { touches: [at(250)] })
    fireEvent.touchEnd(dialog, { touches: [], changedTouches: [at(250)] })
    expect(screen.getByRole('button', { name: 'Zoom in' })).toBeInTheDocument()
    vi.advanceTimersByTime(1000)
    expect(closed).toBe(true)
  })

  it('forgets a first tap when a drag starts', () => {
    renderGallery()
    const dialog = screen.getByRole('dialog')
    fireEvent.touchStart(dialog, { touches: [at(100)] })
    fireEvent.touchEnd(dialog, { touches: [], changedTouches: [at(100)] })
    fireEvent.touchStart(dialog, { touches: [at(100)] })
    fireEvent.touchMove(dialog, { touches: [at(100, 130)] })
    fireEvent.touchMove(dialog, { touches: [at(100, 100)] })
    fireEvent.touchEnd(dialog, { touches: [], changedTouches: [at(100)] })
    fireEvent.touchStart(dialog, { touches: [at(100)] })
    fireEvent.touchEnd(dialog, { touches: [], changedTouches: [at(100)] })
    expect(screen.getByRole('button', { name: 'Zoom in' })).toBeInTheDocument()
  })

  it('resets a cancelled touch: no gesture marker, no pending tap, no close', () => {
    vi.useFakeTimers()
    let closed = false
    renderGallery(() => { closed = true })
    const dialog = screen.getByRole('dialog')
    fireEvent.touchStart(dialog, { touches: [at(100)] })
    fireEvent.touchEnd(dialog, { touches: [], changedTouches: [at(100)] })
    fireEvent.touchStart(dialog, { touches: [at(100)] })
    expect(dialog.querySelector('img')).toHaveAttribute('data-gesturing')
    fireEvent.touchCancel(dialog, { touches: [], changedTouches: [at(100)] })
    expect(dialog.querySelector('img')).not.toHaveAttribute('data-gesturing')
    fireEvent.touchStart(dialog, { touches: [at(100)] })
    fireEvent.touchEnd(dialog, { touches: [], changedTouches: [at(100)] })
    expect(screen.getByRole('button', { name: 'Zoom in' })).toBeInTheDocument()
    fireEvent.touchStart(dialog, { touches: [at(100)] })
    fireEvent.touchCancel(dialog, { touches: [], changedTouches: [at(100)] })
    vi.advanceTimersByTime(1000)
    expect(closed).toBe(false)
  })

  it('pans a zoomed picture with the arrow keys instead of changing pictures', () => {
    renderGallery()
    const dialog = screen.getByRole('dialog')
    Object.defineProperty(dialog.querySelector('img')!, 'clientWidth', { value: 200 })
    Object.defineProperty(dialog.querySelector('img')!, 'clientHeight', { value: 200 })
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
    fireEvent.keyDown(window, { key: 'ArrowLeft' })
    expect(dialog.querySelector('img')?.style.transform).toContain('translate(48px, 0px)')
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    expect(dialog).toHaveAttribute('aria-label', 'A')
    fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }))
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    expect(dialog).toHaveAttribute('aria-label', 'B')
  })

  it('keeps Tab inside the viewer and returns focus to the opener on close', () => {
    const opener = document.createElement('button')
    document.body.appendChild(opener)
    opener.focus()
    const view = renderGallery()
    const buttons = Array.from(screen.getByRole('dialog').querySelectorAll('button'))
    expect(document.activeElement).toBe(buttons[0])
    for (let i = 0; i < buttons.length; i++) fireEvent.keyDown(window, { key: 'Tab' })
    expect(document.activeElement).toBe(buttons[0])
    fireEvent.keyDown(window, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(buttons[buttons.length - 1])
    view.unmount()
    expect(document.activeElement).toBe(opener)
    opener.remove()
  })
})
