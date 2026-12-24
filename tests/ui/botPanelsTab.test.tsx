import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import type { ComputerBots, ListBot } from '../../src/connection/bots'
import type { BrowserNeed, BrowserState, LiveBrowser } from '../../src/connection/browserView'
import { BOT_PAGE_TABS } from '../../src/ui/bots/BotPage'
import { BotPanelsTab, browserChip, PANEL_PREVIEW_WATCH, PANELS_EMPTY_TEXT } from '../../src/ui/bots/BotPanelsTab'
import { useBrowserPageOpen } from '../../src/ui/bots/BotChat'
import { FakeBots } from '../../src/ui/dev/fakeBots'
import { asking, browserState } from './browserFixture'
import { installMatchMedia, renderApp } from './helpers'
import type { BotChatMessage } from '../../src/connection/bots'

const bot = { id: 'bot-chat', name: 'Chat', state: 'needs_you', needsOwner: true } as ListBot
const state = (extra: Partial<BrowserState> = {}) => browserState({ tab: { url: 'https://netbanking.kaveri.test/pay', title: 'Kaveri', pageKey: 't1.1' }, ...extra })

/** A bot's computer whose browser shows `live`, with `entries` in its files folder. */
function botsWith(live: LiveBrowser | undefined, entries: Array<{ name: string; kind: 'file' | 'directory' }> = []) {
  const watches: Array<{ need: BrowserNeed; stopped: boolean }> = []
  const folders: string[] = []
  const bots = {
    browsers: {
      offered: async () => true,
      watchBrowser: (_botId: string, need: BrowserNeed, listener: (live: LiveBrowser) => void) => {
        const watch = { need, stopped: false }
        watches.push(watch)
        if (live) queueMicrotask(() => listener(live))
        return { stop: () => { watch.stopped = true } }
      },
      browser: async () => live?.state ?? state({ open: false }),
    },
    folder: async (_botId: string, path = '') => {
      folders.push(path)
      return { entries: path ? [{ name: 'receipt.png', kind: 'file' as const }] : entries }
    },
  } as unknown as ComputerBots
  return { bots, watches, folders }
}

const setShown = (shown: boolean) => {
  Object.defineProperty(document, 'visibilityState', { value: shown ? 'visible' : 'hidden', configurable: true })
  fireEvent(document, new Event('visibilitychange'))
}

beforeEach(() => {
  let urls = 0
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => `blob:thumb-${urls++}`, revokeObjectURL: () => undefined }))
})
afterEach(() => {
  setShown(true)
  cleanup()
  vi.unstubAllGlobals()
})

describe('the bot page’s Panels tab', () => {
  it('comes second: Now · Panels · Checklist · Models and usage · Settings', () => {
    expect(BOT_PAGE_TABS.map((entry) => entry.label)).toEqual(['Now', 'Panels', 'Checklist', 'Models and usage', 'Settings'])
  })

  it('says Needs you, The bot uses it, or Live on the browser card', () => {
    const live = { live: true, state: state() }
    expect(browserChip({ live: true, state: state(asking('Type the OTP')) }, { needsOwner: undefined, state: 'working' })).toBe('Needs you')
    expect(browserChip(live, { needsOwner: true, state: 'needs_you' })).toBe('Needs you')
    expect(browserChip(live, { needsOwner: undefined, state: 'working' })).toBe('The bot uses it')
    expect(browserChip(live, { needsOwner: undefined, state: 'idle' })).toBe('Live')
  })

  it('opens the bot’s browser from the preview and from Open page, and lists its files a folder at a time', async () => {
    const live = { live: true, state: state(asking('type the OTP from your bank')), picture: { bytes: new Uint8Array([1]), type: 'image/jpeg', width: 480, height: 300, at: 1 } }
    const { bots, folders } = botsWith(live, [{ name: 'inbox', kind: 'directory' }])
    const opened = vi.fn()
    render(<BotPanelsTab bot={bot} bots={bots} onOpenBrowser={opened} />)
    expect(await screen.findByText('Chat asks: type the OTP from your bank')).toBeInTheDocument()
    expect(screen.getByText('Needs you')).toBeInTheDocument()
    expect(screen.getByText('netbanking.kaveri.test')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Open page' }))
    fireEvent.click(screen.getByRole('button', { name: /^Open Chat’s browser/ }))
    expect(opened).toHaveBeenCalledTimes(2)
    fireEvent.click(await screen.findByRole('button', { name: 'inbox' }))
    expect(await screen.findByRole('button', { name: 'receipt.png' })).toBeInTheDocument()
    expect(folders).toEqual(['', 'inbox'])
  })

  it('shows no Open page while nothing asks for the owner', async () => {
    const { bots } = botsWith({ live: true, state: state() })
    render(<BotPanelsTab bot={{ ...bot, needsOwner: undefined, state: 'idle' }} bots={bots} onOpenBrowser={() => undefined} />)
    expect(await screen.findByText('Live')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Open page' })).toBeNull()
  })

  it('says the bot has nothing open when its browser is closed and its folder empty', async () => {
    const { bots } = botsWith({ live: false, state: state({ open: false }) })
    render(<BotPanelsTab bot={bot} bots={bots} onOpenBrowser={() => undefined} />)
    expect(await screen.findByText(PANELS_EMPTY_TEXT)).toBeInTheDocument()
    expect(PANELS_EMPTY_TEXT).toBe('This bot has nothing open right now.')
  })

  it('watches a small, slow thumbnail only while the tab is on screen', async () => {
    const { bots, watches } = botsWith({ live: true, state: state() })
    const view = render(<BotPanelsTab bot={bot} bots={bots} onOpenBrowser={() => undefined} />)
    await waitFor(() => expect(watches).toHaveLength(1))
    expect(watches[0]!.need).toEqual(PANEL_PREVIEW_WATCH)
    expect(watches[0]!.need.page).toBeUndefined()
    act(() => setShown(false))
    expect(watches[0]!.stopped).toBe(true)
    act(() => setShown(true))
    await waitFor(() => expect(watches).toHaveLength(2))
    view.unmount()
    expect(watches[1]!.stopped).toBe(true)
  })
})

describe('Open page on a bot’s question', () => {
  it('is offered while the bot waits on its owner and its browser shows a page, with no asks needed', async () => {
    const open = botsWith({ live: true, state: state() }).bots
    const { result } = renderHook(() => useBrowserPageOpen(open, 'bot-chat', true))
    await waitFor(() => expect(result.current).toBe(true))
    const closed = botsWith({ live: false, state: state({ open: false }) }).bots
    const other = renderHook(() => useBrowserPageOpen(closed, 'bot-chat', true))
    await act(async () => { await Promise.resolve() })
    expect(other.result.current).toBe(false)
    // Nothing waits on the owner: the browser isn't even read.
    expect(renderHook(() => useBrowserPageOpen(open, 'bot-chat', false)).result.current).toBe(false)
  })

  it('shows Open page on the OTP question (no asks, an open question, a page open) and opens the browser', async () => {
    installMatchMedia()
    const question: BotChatMessage = {
      seq: 1, id: 'otp', at: new Date().toISOString(), author: 'bot', kind: 'text', chips: [],
      text: 'Kaveri sent an OTP to your phone. Type it into the page, then tell me.',
      question: { questionId: 'q-otp', choices: [{ label: 'Done, I typed it' }], other: false, status: 'open' },
    }
    vi.spyOn(FakeBots.prototype, 'chat').mockResolvedValue({ messages: [question] })
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'bot', nodeId: 'node-studio', botId: 'bot-release' }] })
    // The question shows in the chat (and in the needs-you chip above the composer).
    expect((await screen.findAllByText(/Type it into the page/)).length).toBeGreaterThan(0)
    const card = (await screen.findAllByRole('button', { name: 'Open page' })).find((button) => button.closest('.bot-open-page'))!
    fireEvent.click(card)
    expect(await screen.findByRole('region', { name: /: Browser$/ })).toBeInTheDocument()
  })
})
