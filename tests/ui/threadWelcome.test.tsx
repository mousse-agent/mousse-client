import { act, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ThreadWelcome } from '../../src/ui/components/ThreadWelcome'
import { installMatchMedia } from './helpers'

afterEach(() => vi.useRealTimers())

describe('ThreadWelcome mark', () => {
  it('draws itself in, then fills with the draft', () => {
    vi.useFakeTimers()
    installMatchMedia(() => false)
    const { container, rerender } = render(<ThreadWelcome seed="s" draftLength={0} />)
    const mark = container.querySelector<HTMLElement>('.m-welcome-mark')!
    expect(mark).not.toHaveAttribute('data-drawn')
    expect(container.querySelectorAll('.m-welcome-mark__path').length).toBe(7)
    act(() => { vi.advanceTimersByTime(700) })
    expect(mark).toHaveAttribute('data-drawn')
    rerender(<ThreadWelcome seed="s" draftLength={100} />)
    expect(mark.style.getPropertyValue('--mark-fill')).toBe('0.5')
    expect(container.querySelector('.m-welcome-mark__liquid')).toHaveAttribute('data-filled')
  })

  it('is drawn at once with reduced motion', () => {
    installMatchMedia((query) => query.includes('reduce'))
    const { container } = render(<ThreadWelcome seed="s" draftLength={0} />)
    expect(container.querySelector('.m-welcome-mark')).toHaveAttribute('data-drawn')
  })
})
