import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { clampZoom, ImageLightbox, zoomAt } from '../../src/ui/timeline/ImageLightbox'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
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
})
