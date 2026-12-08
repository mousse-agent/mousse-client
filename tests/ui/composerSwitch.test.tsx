import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { installMatchMedia } from './helpers'
import { createFakeConnection, type FakeMousseConnection } from '../../src/ui/dev/fakeConnection'
import { ThreadTitleBar } from '../../src/ui/components/ThreadTitleBar'
import { useThreadSettings } from '../../src/ui/hooks/useThreadSettings'
import type { ComputerSession, ThreadDetails } from '../../src/connection/types'

beforeEach(() => installMatchMedia())

function TitleBar({ session, threadId }: { session: ComputerSession; threadId: string }) {
  const settings = useThreadSettings(session, threadId)
  return <ThreadTitleBar header={{ title: threadId }} settings={settings} wide={false} />
}

describe('a title bar that moves to another thread', () => {
  it('ignores a settings read of the thread it left', async () => {
    const connection = createFakeConnection({ signedIn: true, latencyMs: 0 }) as FakeMousseConnection
    const session = await connection.openComputer('node-studio')
    await session.setThreadModel('t-voices', { instanceId: 'pi:openai', llmProvider: 'openai', model: 'gpt-5.5:high' })
    const read = session.getThread.bind(session)
    let leave: () => void = () => undefined
    vi.spyOn(session, 'getThread').mockImplementation((id) => id === 't-voices'
      ? new Promise<ThreadDetails>((resolve) => { leave = () => resolve(read(id)) })
      : read(id))
    const view = (id: string) => <TitleBar session={session} threadId={id} />
    const { rerender } = render(view('t-voices'))
    await screen.findByRole('button', { name: /^Thread settings: / })
    rerender(view('t-relay'))
    await waitFor(() => expect(screen.getByRole('button', { name: /^Thread settings: Opus 4\.8/ })).toBeInTheDocument())
    leave()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(screen.getByRole('button', { name: /^Thread settings: Opus 4\.8/ })).toBeInTheDocument()
  })
})
