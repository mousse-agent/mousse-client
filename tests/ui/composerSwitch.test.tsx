import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { installMatchMedia } from './helpers'
import { createFakeConnection, type FakeMousseConnection } from '../../src/ui/dev/fakeConnection'
import { RouterProvider } from '../../src/ui/state/router'
import { ThreadComposer } from '../../src/ui/components/ThreadComposer'
import type { ThreadDetails } from '../../src/connection/types'
import type { ThreadState } from '../../src/ui/hooks/useThread'
import type { ThreadQueue } from '../../src/ui/hooks/useThreadQueue'

beforeEach(() => installMatchMedia())

const thread = { items: [], loading: false, error: undefined, active: false, sending: false, display: { questions: [] } } as unknown as ThreadState
const queue = { items: [], busyIds: new Set(), hold: null, refresh: () => undefined, clearError: () => undefined } as unknown as ThreadQueue

describe('a composer that moves to another thread', () => {
  it('ignores a settings read of the thread it left', async () => {
    const connection = createFakeConnection({ signedIn: true, latencyMs: 0 }) as FakeMousseConnection
    const session = await connection.openComputer('node-studio')
    await session.setThreadModel('t-voices', { instanceId: 'pi:openai', llmProvider: 'openai', model: 'gpt-5.5:high' })
    const read = session.getThread.bind(session)
    let leave: () => void = () => undefined
    vi.spyOn(session, 'getThread').mockImplementation((id) => id === 't-voices'
      ? new Promise<ThreadDetails>((resolve) => { leave = () => resolve(read(id)) })
      : read(id))
    const view = (id: string) => <RouterProvider><ThreadComposer session={session} threadId={id} thread={thread} queue={queue} /></RouterProvider>
    const { rerender } = render(view('t-voices'))
    await screen.findByRole('button', { name: /^Model: / })
    rerender(view('t-relay'))
    await waitFor(() => expect(screen.getByRole('button', { name: /^Model: Opus 4.8/ })).toBeInTheDocument())
    leave()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(screen.getByRole('button', { name: /^Model: Opus 4.8/ })).toBeInTheDocument()
  })
})
