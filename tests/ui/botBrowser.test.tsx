import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import type { FakeMousseConnection } from '../../src/ui/dev/fakeConnection'
import { BotBrowserPage, botBrowserCheckFailedText, botBrowserUnavailableText, OFFER_RETRY_MS } from '../../src/ui/bots/BotBrowserPage'
import { QUIET_RECONNECT_MS } from '../../src/connection/computerStore'
import { FakeBots } from '../../src/ui/dev/fakeBots'
import { demoRoutesFromQuery } from '../../src/ui/dev/demoRoutes'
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

const OPEN = { link: 'open' as const }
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
    expect(await screen.findByRole('button', { name: 'Hand back to the agent' })).toBeInTheDocument()
  })

  it('says calmly when the computer doesn’t offer a bot’s browser', async () => {
    const bot = { id: 'b1', name: 'Chat' } as ListBot
    const bots = { browsers: { offered: async () => false } } as unknown as ComputerBots
    render(<BotBrowserPage bot={bot} bots={bots} computerName="Studio Mac" view={OPEN} onRetry={() => undefined} onClose={() => undefined} />)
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
    const view = render(<BotBrowserPage bot={a} bots={bots} computerName="Studio Mac" view={OPEN} onRetry={() => undefined} onClose={() => undefined} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Take control' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Hand back to the agent' })).toBeInTheDocument())
    const takes = () => bots.browserFixture.holds.filter((request) => request.op === 'take').length
    expect(takes()).toBe(1)
    // A wide screen shows another bot in the same place.
    view.rerender(<BotBrowserPage bot={b} bots={bots} computerName="Studio Mac" view={OPEN} onRetry={() => undefined} onClose={() => undefined} />)
    expect(await screen.findByRole('button', { name: 'Take control' })).toBeInTheDocument()
    await act(async () => { await new Promise((done) => setTimeout(done, 50)) })
    expect(takes()).toBe(1)
  })

  it('shows a real outage with the store’s ConnectionNotice, never a page-local error, and says to update only after an answer', async () => {
    const bot = { id: 'b1', name: 'Chat' } as ListBot
    let answer: () => Promise<boolean> = () => Promise.reject(new Error('Studio Mac is offline.'))
    const bots = { browsers: { offered: () => answer() } } as unknown as ComputerBots
    const retry = vi.fn()
    const view = render(<BotBrowserPage bot={bot} bots={bots} computerName="Studio Mac" view={{ link: 'error', error: 'Studio Mac is offline.' }} onRetry={retry} onClose={() => undefined} />)
    expect(await screen.findByText(/Studio Mac is offline/)).toBeInTheDocument()
    expect(screen.queryByText(botBrowserUnavailableText('Studio Mac', 'Chat'))).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(retry).toHaveBeenCalled()
    // The link is back, and the computer answers without the browser: only now the update line.
    answer = () => Promise.resolve(false)
    view.rerender(<BotBrowserPage bot={bot} bots={bots} computerName="Studio Mac" view={OPEN} onRetry={retry} onClose={() => undefined} />)
    expect(await screen.findByText(botBrowserUnavailableText('Studio Mac', 'Chat'))).toBeInTheDocument()
    expect(screen.queryByText(/offline/)).toBeNull()
  })

  it('opens the demo’s bot browser over the bot’s chat, so Back goes to the chat', () => {
    expect(demoRoutesFromQuery('?signedIn&screen=bot:node-studio:bot-inbox:browser')).toEqual([
      { name: 'home' },
      { name: 'bot', nodeId: 'node-studio', botId: 'bot-inbox' },
      { name: 'bot', nodeId: 'node-studio', botId: 'bot-inbox', panel: 'browser' },
    ])
  })

  it('keeps the open browser and its picture through a dropped link, with the store’s notice beside it', async () => {
    const bots = new FakeBots(() => undefined)
    const pip = bots.list().find((entry) => entry.id === 'bot-inbox')!
    let reachable = true
    const offered = vi.spyOn(bots.browsers, 'offered').mockImplementation(() => (reachable ? Promise.resolve(true) : Promise.reject(new Error('Studio Mac is offline.'))))
    const page = (view: { link: 'open' | 'error'; error?: string }) => <BotBrowserPage bot={pip} bots={bots} computerName="Studio Mac" view={view} onRetry={() => undefined} onClose={() => undefined} />
    const screenView = render(page(OPEN))
    const picture = await screen.findByRole('img', { name: /The page/ })
    // The link drops for real: the offer read fails, the page and its picture stay, the notice shows.
    reachable = false
    screenView.rerender(page({ link: 'error', error: 'Studio Mac is offline.' }))
    await waitFor(() => expect(offered).toHaveBeenCalledTimes(2))
    await act(async () => { await Promise.resolve() })
    expect(screen.getByRole('img', { name: /The page/ })).toBe(picture)
    expect(screen.getByText(/Studio Mac is offline/)).toBeInTheDocument()
    expect(screen.queryByText(botBrowserUnavailableText('Studio Mac', 'Pip'))).toBeNull()
    // Back: the same page, live again, no notice.
    reachable = true
    screenView.rerender(page(OPEN))
    await waitFor(() => expect(screen.queryByText(/Studio Mac is offline/)).toBeNull())
    expect(screen.getByRole('img', { name: /The page/ })).toBeInTheDocument()
    expect(await screen.findByText('Live')).toBeInTheDocument()
  })

  it('tries a first check that timed out on an open link again quietly, then offers Retry, never an endless spinner', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const bot = { id: 'b1', name: 'Chat' } as ListBot
      let answer: () => Promise<boolean> = () => Promise.reject(new Error('deadline_exceeded'))
      const offered = vi.fn(() => answer())
      const bots = { browsers: { offered } } as unknown as ComputerBots
      render(<BotBrowserPage bot={bot} bots={bots} computerName="Studio Mac" view={OPEN} onRetry={() => undefined} onClose={() => undefined} />)
      await act(async () => { await vi.advanceTimersByTimeAsync(OFFER_RETRY_MS * 2 + 100) })
      expect(offered.mock.calls.length).toBeGreaterThanOrEqual(3)
      expect(screen.queryByText(botBrowserCheckFailedText('Studio Mac'))).toBeNull()
      await act(async () => { await vi.advanceTimersByTimeAsync(QUIET_RECONNECT_MS) })
      expect(screen.getByText(botBrowserCheckFailedText('Studio Mac'))).toBeInTheDocument()
      expect(screen.queryByText(botBrowserUnavailableText('Studio Mac', 'Chat'))).toBeNull()
      answer = () => Promise.resolve(false)
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
      expect(await screen.findByText(botBrowserUnavailableText('Studio Mac', 'Chat'))).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })
})
