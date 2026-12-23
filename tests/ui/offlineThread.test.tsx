import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, screen, within } from '@testing-library/react'
import { QUIET_RECONNECT_MS } from '../../src/connection/computerStore'
import type { FakeMousseConnection } from '../../src/ui/dev/fakeConnection'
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
})
