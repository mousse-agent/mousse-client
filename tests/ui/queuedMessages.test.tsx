// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { QueuedMessage } from '../../src/connection/types'
import { useState } from 'react'
import { DOUBLE_TAP_MS, QueuedMessages } from '../../src/ui/components/QueuedMessages'
import type { QueueEditDraft, ThreadQueue } from '../../src/ui/hooks/useThreadQueue'

const message = (id: string, content: string, extra: Partial<QueuedMessage> = {}): QueuedMessage => ({ id, content, enqueuedAt: 1, intent: 'normal', state: 'pending', ...extra })

function show(items: QueuedMessage[]) {
  const noop = () => undefined
  const queue: ThreadQueue = {
    items, busyIds: new Set(), clearError: noop, hold: null, refresh: noop, enqueue: async () => true, has: () => false, steer: vi.fn(), steersOnTheWay: [],
    beginSteer: () => false, endSteer: noop, sendSteersNow: async () => false, remove: vi.fn(), move: vi.fn(), startEdit: noop, updateEdit: noop, closeEdit: noop, saveEdit: noop,
  }
  const { container } = render(<QueuedMessages queue={queue} />)
  const rows = [...container.querySelectorAll<HTMLElement>('.m-queued__item')].map((row) => within(row))
  return { queue, rows }
}

afterEach(cleanup)

describe('the actions of a queued message', () => {
  it('moves only messages the computer moves, past one another', () => {
    const { rows, queue } = show([message('a', 'First'), message('s', '', { images: [{ name: 'shot.png', mimeType: 'image/png' }], intent: 'steer', state: 'claimed' }), message('b', 'Second')])
    expect(rows[1].queryByLabelText('Move up')).toBeNull()
    expect(rows[1].queryByLabelText('Move down')).toBeNull()
    expect(rows[0].getByLabelText('Move up')).toBeDisabled()
    expect(rows[2].getByLabelText('Move down')).toBeDisabled()
    fireEvent.click(rows[0].getByLabelText('Move down'))
    expect(queue.move).toHaveBeenCalledWith('a', 1)
  })

  it('has no arrows when there is nothing to move past', () => {
    const { rows } = show([message('s', '', { images: [{ name: 'shot.png', mimeType: 'image/png' }], intent: 'steer', state: 'claimed' }), message('a', 'Only')])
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

describe('the question of a review a person started', () => {
  it('waits as their own message, with only their words, and has no Edit, which would cut it from its review', () => {
    const { rows } = show([message('r', 'You are a subagent, started by the user.\n\nCheck the cache key', { agentWords: 'Check the cache key' })])
    expect(rows).toHaveLength(1)
    expect(screen.queryByText(/You are a subagent/)).toBeNull()
    expect(rows[0].queryByLabelText('Edit queued message')).toBeNull()
    fireEvent.contextMenu(rows[0].getByText('Check the cache key'))
    const menu = within(screen.getByRole('menu', { name: 'Queued message' }))
    expect(menu.getByText('Check the cache key')).toBeInTheDocument()
    expect(menu.queryByText('Edit')).toBeNull()
  })
})

describe('a message a Stop held', () => {
  const HELD = 'Not sent: the reply was stopped'
  it('says it was not sent, with Send now in words, where one that waits for the reply has the clock', () => {
    const { rows, queue } = show([message('a', 'Write the summary', { heldAfterStop: true })])
    expect(rows[0].getByText(HELD)).toBeInTheDocument()
    expect(rows[0].queryByRole('img', { name: 'Queued' })).toBeNull()
    fireEvent.click(rows[0].getByText('Send now'))
    expect(queue.steer).toHaveBeenCalledWith('a')

    cleanup()
    const waiting = show([message('a', 'Write the summary')]).rows[0]
    expect(waiting.queryByText(HELD)).toBeNull()
    expect(waiting.getByRole('img', { name: 'Queued' })).toBeInTheDocument()
    expect(waiting.queryByText('Send now')).toBeNull()
    expect(waiting.getByLabelText('Send now')).toBeInTheDocument()
  })

  it('says it once for several, and for what another agent sent', () => {
    show([message('a', 'First', { heldAfterStop: true }), message('b', 'Second', { heldAfterStop: true })])
    expect(screen.getAllByText(HELD)).toHaveLength(1)
    cleanup()
    show([message('c', 'Done with the tests', { heldAfterStop: true, agent: { kind: 'thread', threadId: 't-2', name: 'Test runner' } as QueuedMessage['agent'], agentWords: 'Done with the tests' })])
    expect(screen.getByText(HELD)).toBeInTheDocument()
    expect(screen.queryByRole('img', { name: 'Queued' })).toBeNull()
  })
})

describe('a double tap on Edit', () => {
  afterEach(() => vi.useRealTimers())
  function Editable() {
    const [editDraft, setEditDraft] = useState<QueueEditDraft>()
    const noop = () => undefined
    const queue: ThreadQueue = {
      items: [message('a', 'First'), message('b', 'Second')], busyIds: new Set(), clearError: noop, hold: null, refresh: noop, enqueue: async () => true, has: () => false, steer: noop, steersOnTheWay: [],
      beginSteer: () => false, endSteer: noop, sendSteersNow: async () => false, remove: noop, move: noop, saveEdit: noop, editDraft,
      startEdit: (item) => setEditDraft({ itemId: item.id, base: item.content, draft: item.content }),
      updateEdit: (patch) => setEditDraft((draft) => (draft ? { ...draft, ...patch } : draft)),
      closeEdit: () => setEditDraft(undefined),
    }
    return <QueuedMessages queue={queue} />
  }

  it('keeps the editor open, though Cancel is where the pencil was; a later tap on Cancel closes it', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    render(<Editable />)
    fireEvent.click(screen.getAllByLabelText('Edit queued message')[0]!)
    vi.advanceTimersByTime(120)
    // The second tap: its press would take the focus from the text, and its click would cancel.
    expect(fireEvent.mouseDown(screen.getByLabelText('Cancel'))).toBe(false)
    fireEvent.click(screen.getByLabelText('Cancel'))
    expect(screen.getByRole('textbox', { name: 'Edit queued message' })).toBeInTheDocument()
    vi.advanceTimersByTime(DOUBLE_TAP_MS)
    fireEvent.click(screen.getByLabelText('Cancel'))
    expect(screen.queryByRole('textbox', { name: 'Edit queued message' })).toBeNull()
  })
})
