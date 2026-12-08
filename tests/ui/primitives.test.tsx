import { describe, expect, it, vi, afterEach } from 'vitest'
import { fireEvent, render, screen, act, cleanup } from '@testing-library/react'
import { useState } from 'react'
import { ErrorBoundary } from '../../src/ui/components/ErrorBoundary'
import { normalizeProviderId, ProviderIcon } from '../../src/ui/components/providerIcons'
import { inferModelBrand } from '../../src/ui/lib/modelVariants'
import { Collapse, COLLAPSE_MS } from '../../src/ui/components/Collapse'
import { installMatchMedia } from './helpers'
import { DismissibleNotice, NOTICE_HIDE_MS } from '../../src/ui/components/DismissibleNotice'
import { Sheet } from '../../src/ui/components/Sheet'

describe('errorBoundary', () => {
  function Boom({ fail }: { fail: boolean }): JSX.Element {
    if (fail) throw new Error('lists.bots is undefined')
    return <p>Fine</p>
  }

  function Harness() {
    const [fail, setFail] = useState(true)
    return <><button onClick={() => setFail(false)}>Fix</button><ErrorBoundary what="the Chats tab"><Boom fail={fail} /></ErrorBoundary></>
  }

  describe('ErrorBoundary', () => {
    it('shows what failed instead of taking the app down, and Try again renders it again', () => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined)
      render(<Harness />)
      expect(screen.getByRole('alert')).toHaveTextContent('Something went wrong in the Chats tab.')
      expect(screen.getByText('lists.bots is undefined')).toBeInTheDocument()
      fireEvent.click(screen.getByText('Fix'))
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
      expect(screen.getByText('Fine')).toBeInTheDocument()
    })
  })
})

describe('providerIcons', () => {
  const markOf = (providerId: string) => {
    const { container } = render(<ProviderIcon providerId={providerId} size={20} />)
    const node = container.firstElementChild as HTMLElement
    return node.getAttribute('data-mark') ?? ''
  }

  describe('provider marks', () => {
    it('maps providers and models as the desktop does', () => {
      expect(normalizeProviderId('pi:openai')).toBe('openai')
      expect(normalizeProviderId('codex')).toBe('openai')
      expect(normalizeProviderId('antigravity')).toBe('antigravity')
      expect(normalizeProviderId('claude:work')).toBe('claude')
      expect(normalizeProviderId('pi:local-llamacpp')).toBe('local')
      expect(normalizeProviderId('cursor')).toBe('xai')
      expect(inferModelBrand('gpt-6.2-sol').brandId).toBe('openai')
      expect(inferModelBrand('gemini-4-neon').brandId).toBe('google')
      expect(inferModelBrand('claude-opus-4-8').brandId).toBe('anthropic')
    })

    it('draws GPT and Gemini marks, Claude in orange, and Mousse for a local or unknown model, never Meta', () => {
      expect(markOf('openai')).toMatch(/openai/)
      expect(markOf(inferModelBrand('gemini-4-neon').brandId)).toMatch(/google/)
      const { container } = render(<ProviderIcon providerId="claude" />)
      expect((container.firstElementChild as HTMLElement).style.backgroundColor).toBe('rgb(217, 119, 87)')
      expect(markOf('pi:local-llamacpp')).toBe('mousse')
      // qwen4 served by a local llama.cpp: its provider heading is Mousse's mark, never Meta's.
      expect(markOf('pi:local-llamacpp')).not.toBe('meta')
      expect(markOf('some-new-provider')).toBe('mousse')
    })
  })
})

describe('collapse', () => {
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
})

describe('dismissibleNotice', () => {
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  function Host({ needsAction = false, text = 'Queued message was not found or is no longer removable.' }: { needsAction?: boolean; text?: string }) {
    const [shown, setShown] = useState(true)
    const [, setTick] = useState(0)
    return (
      <>
        {/* Something else renders now and then, as the queue's poll does. */}
        <button type="button" onClick={() => setTick((value) => value + 1)}>Render</button>
        {shown && <DismissibleNotice onDismiss={() => setShown(false)} needsAction={needsAction}>{text}</DismissibleNotice>}
      </>
    )
  }

  describe('errors above the composer', () => {
    it('a passing error goes by itself after a few seconds, however often the screen renders meanwhile', () => {
      vi.useFakeTimers()
      render(<Host />)
      expect(screen.getByRole('alert')).toHaveTextContent('Queued message was not found')
      act(() => { vi.advanceTimersByTime(NOTICE_HIDE_MS / 2) })
      fireEvent.click(screen.getByRole('button', { name: 'Render' }))
      act(() => { vi.advanceTimersByTime(NOTICE_HIDE_MS / 2 + 10) })
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    })

    it('goes on a tap, or with its close button', () => {
      const { unmount } = render(<Host />)
      fireEvent.click(screen.getByRole('alert'))
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
      unmount()
      render(<Host />)
      fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    })

    it('one that needs the person to act stays until they close it', () => {
      vi.useFakeTimers()
      render(<Host needsAction text="Your message did not send." />)
      act(() => { vi.advanceTimersByTime(NOTICE_HIDE_MS * 3) })
      expect(screen.getByRole('alert')).toHaveTextContent('Your message did not send.')
      fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    })
  })
})

describe('sheet', () => {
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
})
