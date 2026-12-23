import { beforeEach, describe, expect, it } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import { App } from '../../src/ui/App'
import { createFakeConnection } from '../../src/ui/dev/fakeConnection'
import type { ComputerSession } from '../../src/connection/types'
import { NetError } from '../../src/net/errors'
import { installMatchMedia } from './helpers'

beforeEach(() => installMatchMedia())

describe('lost connection', () => {
  it('says why the session to the computer closed', async () => {
    const connection = createFakeConnection({ signedIn: true, latencyMs: 0, stageDelayMs: 15, tickMs: 5 })
    const opened: ComputerSession[] = []
    const open = connection.openComputer.bind(connection)
    connection.openComputer = async (nodeId) => {
      const session = await open(nodeId)
      opened.push(session)
      return session
    }
    render(<App connection={connection} initialRoutes={[{ name: 'home' }, { name: 'thread', nodeId: 'node-studio', threadId: 't-voices' }]} />)
    await screen.findByLabelText('Message')
    act(() => (opened[0] as ComputerSession & { close(message?: string): void }).close('The relay closed the connection (code 1008).'))
    expect(await screen.findByText(/^Lost the connection to .+: The relay closed the connection \(code 1008\)\.$/)).toBeInTheDocument()
  })

  it('opens a new session after one that closed before the app started following it', async () => {
    const connection = createFakeConnection({ signedIn: true, latencyMs: 0, stageDelayMs: 15, tickMs: 5 })
    const open = connection.openComputer.bind(connection)
    let calls = 0
    connection.openComputer = async (nodeId) => {
      const session = await open(nodeId)
      // The first session closes before the app sees it open; it must not be handed out again.
      if (++calls === 1) (session as ComputerSession & { close(message?: string): void }).close('The relay closed the connection (code 1008).')
      return session
    }
    render(<App connection={connection} initialRoutes={[{ name: 'home' }, { name: 'thread', nodeId: 'node-studio', threadId: 't-voices' }]} />)
    expect(await screen.findByLabelText('Message', undefined, { timeout: 4_000 })).toBeInTheDocument()
    expect(calls).toBeGreaterThanOrEqual(2)
  })

  it('does not redial a computer that failed just because Try again appeared', async () => {
    const connection = createFakeConnection({ signedIn: true, latencyMs: 0, stageDelayMs: 15, tickMs: 5 })
    const calls = new Map<string, number>()
    connection.openComputer = async (nodeId) => {
      calls.set(nodeId, (calls.get(nodeId) ?? 0) + 1)
      throw new Error('Studio Mac is offline.')
    }
    render(<App connection={connection} initialRoutes={[{ name: 'home' }]} />)
    expect((await screen.findAllByRole('button', { name: 'Try again' })).length).toBeGreaterThan(0)
    const settled = [...calls.values()]
    // The first automatic retry waits a second; nothing may dial before it.
    await act(() => new Promise((resolve) => setTimeout(resolve, 300)))
    expect([...calls.values()]).toEqual(settled)
    expect(Math.max(...settled)).toBe(1)
    expect(screen.getAllByRole('button', { name: 'Try again' }).length).toBeGreaterThan(0)
  })
})

describe('lists that cannot be read', () => {
  it.each([
    { from: 'an older computer', state: 'refused' as const, code: 'not_supported', said: /^Could not load threads from .+: update Mousse on it\.$/ },
    { from: 'one that fails each time', state: 'loading' as const, code: 'internal', said: /^Could not load threads from .+: it could not read them\.$/ },
  ])('shows why instead of an endless Connecting…: $from', async ({ state, code, said }) => {
    const connection = createFakeConnection({ signedIn: true, latencyMs: 0, stageDelayMs: 15, tickMs: 5 })
    const open = connection.openComputer.bind(connection)
    connection.openComputer = async (nodeId) => {
      const session = await open(nodeId)
      session.watchLists = (handlers) => {
        handlers.state?.('loading')
        setTimeout(() => handlers.state?.(state, new NetError(code)), 0)
        return () => undefined
      }
      return session
    }
    render(<App connection={connection} initialRoutes={[{ name: 'home' }]} />)
    expect(await screen.findByText(said, undefined, { timeout: 4_000 })).toBeInTheDocument()
    expect(screen.queryByText('Connecting…')).not.toBeInTheDocument()
  })
})
