import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, within } from '@testing-library/react'
import { QUIET_RECONNECT_MS } from '../../src/connection/computerStore'
import type { FakeMousseConnection } from '../../src/ui/dev/fakeConnection'
import type { ChatItem, QueuedMessage } from '../../src/connection/types'
import { installMatchMedia, renderApp } from './helpers'

beforeEach(() => {
  installMatchMedia()
  vi.useFakeTimers({ shouldAdvanceTime: true })
})
afterEach(() => vi.useRealTimers())

const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
const workLine = () => screen.getAllByTestId('work-status').at(-1)!

describe('a thread that works when its computer goes offline', () => {
  it('stops saying Working and counting once the phone gives up on the computer, and goes on when it is back', async () => {
    const { connection, container } = renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'thread', nodeId: 'node-studio', threadId: 't-redesign' }] })
    const fake = connection as FakeMousseConnection
    await screen.findByTestId('turn-progress')
    const title = () => within(container.querySelector<HTMLElement>('.m-topbar')!)
    expect(workLine()).toHaveTextContent(/^Working · /)
    expect(title().getByTitle('Working')).toBeInTheDocument()

    act(() => fake.goOffline('node-studio'))
    // A short drop heals by itself: nothing is said of it.
    await wait(QUIET_RECONNECT_MS / 2)
    expect(workLine()).toHaveTextContent(/^Working · /)

    await wait(QUIET_RECONNECT_MS)
    expect(screen.getByText('Studio Mac is offline.')).toBeInTheDocument()
    expect(workLine()).toHaveTextContent(/^Was working when Studio Mac went offline$/)
    expect(screen.queryByTestId('turn-progress')).not.toBeInTheDocument()
    expect(title().queryByTitle('Working')).not.toBeInTheDocument()
    // Nothing on the screen counts up, the work in the background included.
    const before = container.textContent
    await wait(5_000)
    expect(container.textContent).toBe(before)

    fake.comeBack('node-studio')
    await wait(120_000)
    expect(workLine()).toHaveTextContent(/^Working · /)
    expect(screen.getByTestId('turn-progress')).toBeInTheDocument()
  })

  it('says the queue is held by a compaction only when a person started it, and not once offline', async () => {
    const threadId = 't-redesign'
    const { connection } = renderApp({ signedIn: true, tickMs: 60_000, routes: [{ name: 'home' }, { name: 'thread', nodeId: 'node-studio', threadId }] })
    const fake = connection as FakeMousseConnection
    await screen.findByTestId('turn-progress')
    // What the computer sends for the thread.
    const desk = fake.lastSession! as unknown as { itemsFor(id: string): ChatItem[]; emit(id: string): void; setQueue(id: string, queue: QueuedMessage[]): void }
    const compacting = (extra: Partial<ChatItem> = {}) => act(() => {
      const items = desk.itemsFor(threadId)
      if (items.at(-1)?.id === 'cc') items.pop()
      items.push({ id: 'cc', role: 'system', kind: 'compaction', text: 'Compacting context…', createdAt: Date.now(), status: 'streaming', ...extra })
      desk.emit(threadId)
    })
    act(() => desk.setQueue(threadId, [{ id: 'q1', content: 'Then the docs', enqueuedAt: Date.now(), intent: 'queue', state: 'pending' }]))
    compacting()
    const queue = within(await screen.findByRole('region', { name: 'Queued messages' }))
    expect(queue.getByRole('img', { name: 'Queued' })).toBeInTheDocument()
    expect(queue.getByRole('button', { name: 'Send now' })).toBeInTheDocument()

    compacting({ compactionManual: true })
    expect(queue.getByRole('img', { name: 'Queued until compacting ends' })).toBeInTheDocument()

    act(() => fake.goOffline('node-studio'))
    await wait(QUIET_RECONNECT_MS * 1.5)
    expect(screen.getByText('Was compacting when Studio Mac went offline')).toBeInTheDocument()
    expect(queue.getByRole('img', { name: 'Queued' })).toBeInTheDocument()
  })

  it('is not in the Working section of the list any more', async () => {
    const { connection } = renderApp({ signedIn: true, routes: [{ name: 'home' }] })
    await screen.findByRole('button', { name: /^Working · / })
    act(() => (connection as FakeMousseConnection).goOffline('node-studio'))
    await wait(QUIET_RECONNECT_MS * 1.5)
    expect(screen.queryByRole('button', { name: /^Working · / })).not.toBeInTheDocument()
    const card = screen.getByText('Phone app redesign').closest('button')!
    expect(within(card).queryByLabelText('Working')).not.toBeInTheDocument()
    expect(within(card).getByLabelText('Offline')).toBeInTheDocument()
  })

  it('keeps messages waiting for as long as the computer is away, each with Delete, and sends the rest once, in order', async () => {
    const { connection } = renderApp({ signedIn: true, tickMs: 60_000, routes: [{ name: 'home' }, { name: 'thread', nodeId: 'node-studio', threadId: 't-relay' }] })
    const fake = connection as FakeMousseConnection
    const field = await screen.findByRole('textbox')
    act(() => fake.goOffline('node-studio'))
    await wait(1_000)
    for (const words of ['First words', 'Second words', 'Third words']) {
      fireEvent.change(field, { target: { value: words } })
      fireEvent.click(screen.getByRole('button', { name: /^(Send|Queue message)$/ }))
      await wait(100)
    }
    await wait(3 * 60_000)
    expect(screen.getAllByText('Waiting to send')).toHaveLength(3)
    expect(screen.queryByText(/Not sent/)).toBeNull()
    // The thread was idle: what waits here started no reply there.
    expect(screen.queryByText(/^Was working/)).toBeNull()
    fireEvent.click(screen.getAllByRole('button', { name: 'Delete' })[1]!)
    await wait(0)
    // Gone for good: not back in the message box either.
    expect(screen.queryByText('Second words')).toBeNull()
    expect(JSON.stringify({ ...localStorage })).not.toContain('Second words')

    fake.comeBack('node-studio')
    await wait(120_000)
    expect(screen.queryByText('Waiting to send')).toBeNull()
    const { sent } = fake.lastSession! as unknown as { sent: Array<{ text: string }> }
    expect(sent.map((message) => message.text)).toEqual(['First words', 'Third words'])
  })

  it('still shows a waiting message, with Delete, in a thread left and opened again while the computer is away', async () => {
    const { connection } = renderApp({ signedIn: true, tickMs: 60_000, routes: [{ name: 'home' }, { name: 'thread', nodeId: 'node-studio', threadId: 't-relay' }] })
    const fake = connection as FakeMousseConnection
    const field = await screen.findByRole('textbox')
    const title = document.querySelector('.m-topbar h1')!.textContent!
    act(() => fake.goOffline('node-studio'))
    for (const words of ['Goes later', 'Never mind']) {
      fireEvent.change(field, { target: { value: words } })
      fireEvent.click(screen.getByRole('button', { name: /^(Send|Queue message)$/ }))
      await wait(100)
    }
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    await wait(60_000)
    fireEvent.click(await screen.findByText(title))
    await wait(4_000)
    expect(screen.getAllByText('Waiting to send')).toHaveLength(2)
    fireEvent.click(screen.getAllByRole('button', { name: 'Delete' })[1]!)
    await wait(0)
    expect(screen.queryByText('Never mind')).toBeNull()
    expect(screen.getByText('Goes later')).toBeInTheDocument()

    fake.comeBack('node-studio')
    await wait(120_000)
    expect(screen.queryByText('Waiting to send')).toBeNull()
    const { sent } = fake.lastSession! as unknown as { sent: Array<{ text: string }> }
    expect(sent.map((message) => message.text)).toEqual(['Goes later'])
    expect(screen.getByRole('textbox')).toHaveValue('')
  })
})
