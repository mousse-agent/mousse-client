// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import type { QueuedMessage } from '../../src/connection/types'
import { QueuedMessages } from '../../src/ui/components/QueuedMessages'
import type { ThreadQueue } from '../../src/ui/hooks/useThreadQueue'

const message = (id: string, content: string, extra: Partial<QueuedMessage> = {}): QueuedMessage => ({ id, content, imageCount: 0, enqueuedAt: 1, intent: 'normal', state: 'pending', ...extra })

function show(items: QueuedMessage[]) {
  const noop = () => undefined
  const queue: ThreadQueue = {
    items, busyIds: new Set(), clearError: noop, hold: null, refresh: noop, enqueue: async () => true, steer: vi.fn(), steersOnTheWay: [],
    beginSteer: noop, endSteer: noop, remove: vi.fn(), move: vi.fn(), startEdit: noop, updateEdit: noop, closeEdit: noop, saveEdit: noop,
  }
  const { container } = render(<QueuedMessages queue={queue} />)
  const rows = [...container.querySelectorAll<HTMLElement>('.m-queued__item')].map((row) => within(row))
  return { queue, rows }
}

describe('the actions of a queued message', () => {
  it('moves only messages the computer moves, past one another', () => {
    const { rows, queue } = show([message('a', 'First'), message('s', '', { imageCount: 1, intent: 'steer', state: 'claimed' }), message('b', 'Second')])
    expect(rows[1].queryByLabelText('Move up')).toBeNull()
    expect(rows[1].queryByLabelText('Move down')).toBeNull()
    expect(rows[0].getByLabelText('Move up')).toBeDisabled()
    expect(rows[2].getByLabelText('Move down')).toBeDisabled()
    fireEvent.click(rows[0].getByLabelText('Move down'))
    expect(queue.move).toHaveBeenCalledWith('a', 1)
  })

  it('has no arrows when there is nothing to move past', () => {
    const { rows } = show([message('s', '', { imageCount: 1, intent: 'steer', state: 'claimed' }), message('a', 'Only')])
    expect(rows[1].queryByLabelText('Move up')).toBeNull()
    expect(rows[1].queryByLabelText('Move down')).toBeNull()
  })

  it('says a message may have been delivered, and sends it again or removes it', () => {
    const { rows, queue } = show([message('u', 'Bruh', { intent: 'steer', state: 'uncertain' }), message('a', 'Later')])
    expect(rows[0].getByText('May have been delivered')).toBeInTheDocument()
    expect(rows[1].queryByText('May have been delivered')).toBeNull()
    fireEvent.click(rows[0].getByLabelText('Send again'))
    expect(queue.steer).toHaveBeenCalledWith('u')
    fireEvent.click(rows[0].getByLabelText('Remove queued message'))
    expect(queue.remove).toHaveBeenCalledWith('u')
    expect(rows[0].queryByLabelText('Move down')).toBeNull()

    fireEvent.contextMenu(screen.getByText('Bruh'))
    const menu = within(screen.getByRole('menu', { name: 'Queued message' }))
    expect(menu.getByText('Send again')).toBeInTheDocument()
    expect(menu.queryByText('Edit')).toBeNull()
    expect(menu.queryByText('Move down')).toBeNull()
  })
})
