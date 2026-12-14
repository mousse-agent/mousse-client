import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import type { FakeMousseConnection } from '../../src/ui/dev/fakeConnection'
import { BotBrowserPage, botBrowserUnavailableText } from '../../src/ui/bots/BotBrowserPage'
import { chooserText } from '../../src/ui/browser/BrowserView'
import { installMatchMedia, renderApp } from './helpers'
import { render } from '@testing-library/react'
import type { ComputerBots, ListBot } from '../../src/connection/bots'

beforeEach(() => {
  installMatchMedia()
  let urls = 0
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => `blob:bot-${urls++}`, revokeObjectURL: () => undefined }))
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const browserOf = (botId: string) => [{ name: 'home' as const }, { name: 'bot' as const, nodeId: 'node-studio', botId }, { name: 'bot' as const, nodeId: 'node-studio', botId, panel: 'browser' as const }]

describe('a bot’s browser on the phone', () => {
  it('shows the bot’s live page on the same Browser screen as a thread’s, and takes control through the bot', async () => {
    const { connection } = renderApp({ signedIn: true, routes: browserOf('bot-inbox') })
    expect(await screen.findByRole('img', { name: /The page/ })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Pip: Browser' })).toBeInTheDocument()
    const bots = (connection as FakeMousseConnection).lastSession!.bots
    // Watched by the bot's id.
    expect([...bots.browserFixture.watches].map((watch) => watch.threadId)).toEqual(['bot-inbox'])
    fireEvent.click(await screen.findByRole('button', { name: 'Take control' }))
    await waitFor(() => expect(bots.browserFixture.holds.at(-1)).toMatchObject({ op: 'take' }))
    expect(await screen.findByRole('button', { name: 'Hand back' })).toBeInTheDocument()
  })

  it('says calmly when the computer doesn’t offer a bot’s browser', async () => {
    const bot = { id: 'b1', name: 'Chat' } as ListBot
    const bots = { browsers: { offered: async () => false } } as unknown as ComputerBots
    render(<BotBrowserPage bot={bot} bots={bots} computerName="Studio Mac" onClose={() => undefined} />)
    expect(await screen.findByText(botBrowserUnavailableText('Studio Mac', 'Chat'))).toBeInTheDocument()
    expect(botBrowserUnavailableText('Studio Mac', 'Chat')).toBe('Update Mousse on Studio Mac to see Chat’s browser from the phone.')
  })

  it('says a page’s file picker is answered on the computer', () => {
    expect(chooserText({ multiple: false, site: 'kaveri.test' })).toBe('kaveri.test asks for a file. Choose it in Mousse on the computer.')
    expect(chooserText({ multiple: true })).toBe('The page asks for files. Choose them in Mousse on the computer.')
  })
})
