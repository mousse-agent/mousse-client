import { act, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Collapse, COLLAPSE_MS } from '../../src/ui/components/Collapse'
import { installMatchMedia } from './helpers'

afterEach(() => {
  vi.useRealTimers()
  delete (HTMLElement.prototype as { animate?: unknown }).animate
})

describe('Collapse', () => {
  it('opens and closes at once where the page cannot animate', () => {
    const { rerender } = render(<Collapse open>body</Collapse>)
    expect(screen.getByText('body')).toBeInTheDocument()
    rerender(<Collapse open={false}>body</Collapse>)
    expect(screen.queryByText('body')).toBeNull()
  })

  it('folds away before it unmounts, and is hidden from taps meanwhile', () => {
    vi.useFakeTimers()
    installMatchMedia(() => false)
    ;(HTMLElement.prototype as { animate?: unknown }).animate = () => undefined
    const { rerender, container } = render(<Collapse open>body</Collapse>)
    rerender(<Collapse open={false}>body</Collapse>)
    const fold = container.querySelector('.m-collapse')!
    expect(fold).not.toHaveAttribute('data-open')
    expect(fold).toHaveAttribute('inert')
    act(() => { vi.advanceTimersByTime(COLLAPSE_MS + 50) })
    expect(screen.queryByText('body')).toBeNull()
  })

  it('goes at once with reduced motion', () => {
    installMatchMedia((query) => query.includes('reduce'))
    ;(HTMLElement.prototype as { animate?: unknown }).animate = () => undefined
    const { rerender } = render(<Collapse open>body</Collapse>)
    rerender(<Collapse open={false}>body</Collapse>)
    expect(screen.queryByText('body')).toBeNull()
  })
})
