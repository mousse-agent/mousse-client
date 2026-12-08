import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import { Sheet } from '../../src/ui/components/Sheet'
import { installMatchMedia } from './helpers'

function Host({ open }: { open: boolean }) {
  return <Sheet open={open} title="Options" onClose={() => undefined}><p>Body</p></Sheet>
}

/** A page that can animate: each `animate` call is kept so the test can finish it. */
function animations() {
  const started: Array<{ finish(): void; cancel: ReturnType<typeof vi.fn> }> = []
  const animate = vi.fn(function animate(_keyframes: Keyframe[], _options?: KeyframeAnimationOptions) {
    let finish!: () => void
    const finished = new Promise<void>((resolve) => { finish = resolve })
    const animation = { finished, cancel: vi.fn(), finish }
    started.push(animation)
    return animation
  })
  Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, writable: true, value: animate })
  return { animate, started }
}

afterEach(() => {
  delete (HTMLElement.prototype as { animate?: unknown }).animate
})

describe('sheet', () => {
  it('slides away before it goes, taking no taps meanwhile', async () => {
    installMatchMedia()
    const { animate, started } = animations()
    const { rerender } = render(<Host open />)
    expect(screen.getByRole('dialog', { name: 'Options' })).toBeInTheDocument()
    rerender(<Host open={false} />)
    const backdrop = document.querySelector('.m-sheet')!
    expect(backdrop).toHaveAttribute('data-closing')
    expect(backdrop).toHaveAttribute('inert')
    expect(animate).toHaveBeenCalledTimes(2)
    expect(animate.mock.calls[0][0]).toEqual([{ transform: 'none' }, { transform: 'translateY(100%)' }])
    await act(async () => { started[0].finish() })
    expect(document.querySelector('.m-sheet')).toBeNull()
  })

  it('comes back at once when it opens again while sliding away', () => {
    installMatchMedia()
    const { started } = animations()
    const { rerender } = render(<Host open />)
    rerender(<Host open={false} />)
    rerender(<Host open />)
    expect(started[0].cancel).toHaveBeenCalled()
    const backdrop = document.querySelector('.m-sheet')!
    expect(backdrop).not.toHaveAttribute('data-closing')
    expect(backdrop).not.toHaveAttribute('inert')
    expect(screen.getByRole('dialog', { name: 'Options' })).toHaveAttribute('aria-modal', 'true')
  })

  it('goes at once with reduced motion', () => {
    installMatchMedia((query) => query.includes('prefers-reduced-motion'))
    const { animate } = animations()
    const { rerender } = render(<Host open />)
    rerender(<Host open={false} />)
    expect(animate).not.toHaveBeenCalled()
    expect(document.querySelector('.m-sheet')).toBeNull()
  })
})
