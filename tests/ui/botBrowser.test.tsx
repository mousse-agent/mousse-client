import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import type { FakeMousseConnection } from '../../src/ui/dev/fakeConnection'
import { BotBrowserPage, botBrowserUnavailableText, botBrowserUnreachableText, OFFER_RETRY_MS } from '../../src/ui/bots/BotBrowserPage'
import { FakeBots } from '../../src/ui/dev/fakeBots'
import { demoRoutesFromQuery } from '../../src/ui/dev/demoRoutes'
import { QUIET_RECONNECT_MS } from '../../src/connection/computerStore'
import { act } from '@testing-library/react'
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

  it('never carries one bot’s take-control over to another bot shown in its place', async () => {
    const bots = new FakeBots(() => undefined)
    const a = bots.list().find((entry) => entry.id === 'bot-inbox')!
    const b = bots.list().find((entry) => entry.id !== 'bot-inbox')!
    const view = render(<BotBrowserPage bot={a} bots={bots} computerName="Studio Mac" onClose={() => undefined} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Take control' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Hand back' })).toBeInTheDocument())
    const takes = () => bots.browserFixture.holds.filter((request) => request.op === 'take').length
    expect(takes()).toBe(1)
    // A wide screen shows another bot in the same place.
    view.rerender(<BotBrowserPage bot={b} bots={bots} computerName="Studio Mac" onClose={() => undefined} />)
    expect(await screen.findByRole('button', { name: 'Take control' })).toBeInTheDocument()
    await act(async () => { await new Promise((done) => setTimeout(done, 50)) })
    expect(takes()).toBe(1)
  })

  it('asks a computer that couldn’t be reached again quietly, and only then offers Retry; never says to update it', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const bot = { id: 'b1', name: 'Chat' } as ListBot
      let answer: () => Promise<boolean> = () => Promise.reject(new Error('timed out'))
      const bots = { browsers: { offered: () => answer() } } as unknown as ComputerBots
      render(<BotBrowserPage bot={bot} bots={bots} computerName="Studio Mac" onClose={() => undefined} />)
      await act(async () => { await vi.advanceTimersByTimeAsync(OFFER_RETRY_MS * 2) })
      expect(screen.getByRole('status', { name: 'Loading the browser' })).toBeInTheDocument()
      expect(screen.queryByText(botBrowserUnavailableText('Studio Mac', 'Chat'))).toBeNull()
      await act(async () => { await vi.advanceTimersByTimeAsync(QUIET_RECONNECT_MS) })
      expect(screen.getByText(botBrowserUnreachableText('Studio Mac'))).toBeInTheDocument()
      expect(screen.queryByText(botBrowserUnavailableText('Studio Mac', 'Chat'))).toBeNull()
      // Back now, and it doesn't offer the browser: only now the update line.
      answer = () => Promise.resolve(false)
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
      expect(await screen.findByText(botBrowserUnavailableText('Studio Mac', 'Chat'))).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('opens the demo’s bot browser over the bot’s chat, so Back goes to the chat', () => {
    expect(demoRoutesFromQuery('?signedIn&screen=bot:node-studio:bot-inbox:browser')).toEqual([
      { name: 'home' },
      { name: 'bot', nodeId: 'node-studio', botId: 'bot-inbox' },
      { name: 'bot', nodeId: 'node-studio', botId: 'bot-inbox', panel: 'browser' },
    ])
  })
})
