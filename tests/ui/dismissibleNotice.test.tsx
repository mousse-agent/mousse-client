import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { DismissibleNotice, NOTICE_HIDE_MS } from '../../src/ui/components/DismissibleNotice'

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
