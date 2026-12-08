import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import { installMatchMedia } from './helpers'
import { createFakeConnection, type FakeMousseConnection } from '../../src/ui/dev/fakeConnection'
import { ThreadTitleBar } from '../../src/ui/components/ThreadTitleBar'
import { useThreadSettings } from '../../src/ui/hooks/useThreadSettings'
import { ModelSheet } from '../../src/ui/components/ComposerSheets'
import type { ComputerSession, ThreadDetails } from '../../src/connection/types'

describe('composerSwitch', () => {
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
})

describe('modelSections', () => {
  const providers = [
    { id: 'claude', instanceId: 'pi:claude', label: 'Claude', models: [{ id: 'claude-opus-4-8', label: 'Claude Opus 4.8' }] },
    { id: 'openai', instanceId: 'pi:openai', label: 'OpenAI', models: [{ id: 'gpt-5.5', label: 'GPT 5.5' }] },
    { id: 'openai', instanceId: 'pi:openai-work', label: 'OpenAI (work)', models: [{ id: 'gpt-5.5', label: 'GPT 5.5' }] },
  ]

  describe('Model picker sections', () => {
    it('heads each provider account with its mark, and names the account only where a provider has several', () => {
      render(<ModelSheet open onClose={() => undefined} providers={providers} favorites={new Set()} onToggleFavorite={() => undefined} onSelect={() => undefined} />)
      const menu = screen.getByRole('menu', { name: 'Models' })
      expect(within(menu).getAllByRole('heading').map((heading) => heading.textContent)).toEqual(['Claude', 'OpenAI', 'OpenAI (work)'])
      const claude = within(menu).getByRole('menuitemradio', { name: /Opus 4.8, Claude/ })
      expect(claude.textContent).not.toContain('Claude ·')
      const work = within(menu).getAllByRole('menuitemradio', { name: /GPT 5.5/ })[1]!
      expect(work.textContent).toContain('OpenAI (work)')
    })
  })
})
