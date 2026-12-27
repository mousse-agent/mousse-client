import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import type { BotFolderListing, ComputerBots, ListBot } from '../../src/connection/bots'
import type { BrowserNeed, LiveBrowser } from '../../src/connection/threadPanels'
import { QUIET_RECONNECT_MS } from '../../src/connection/computerStore'
import { BotPanelsTab, FILES_FAILED_TEXT, PANEL_RETRY_MS } from '../../src/ui/bots/BotPanelsTab'
import { useBrowserPageOpen } from '../../src/ui/bots/BotChat'

const opened = vi.hoisted(() => ({ names: [] as string[], replies: [] as string[] }))
vi.mock('../../src/ui/bots/saveBotFile', async (actual) => ({
  ...(await actual<typeof import('../../src/ui/bots/saveBotFile')>()),
  storeBotFile: vi.fn(async (name: string) => ({ name })),
  viewBotFile: vi.fn(async (stored: { name: string }) => { opened.names.push(stored.name) }),
}))
vi.mock('../../src/ui/lib/openedFile', async (actual) => ({
  ...(await actual<typeof import('../../src/ui/lib/openedFile')>()),
  showFileHere: vi.fn((name: string) => { opened.replies.push(name); return true }),
}))

const bot = { id: 'bot-chat', name: 'Chat', state: 'idle' } as ListBot
const state = (extra: Record<string, unknown> = {}) => ({ open: true, control: 'bot' as const, tab: { url: 'https://kaveri.test/', title: 'Kaveri' }, tabs: [], loading: false, windowed: false, ...extra })
const ROOT: BotFolderListing = { entries: [{ name: 'inbox', kind: 'directory' }, { name: 'report.pdf', kind: 'file', size: 3 }] }
const INBOX: BotFolderListing = { entries: [{ name: 'report.pdf', kind: 'file', size: 4 }] }

/** A bot's computer with no browser open, and a files folder `folder` answers. */
function botsWith(folder: (path: string) => Promise<BotFolderListing | undefined>, extra: Record<string, unknown> = {}) {
  return {
    browsers: { offered: async () => false, watchBrowser: () => ({ stop: () => undefined }), browser: async () => state({ open: false }) },
    folder: (_botId: string, path = '') => folder(path),
    ...extra,
  } as unknown as ComputerBots
}

beforeEach(() => {
  opened.names.length = 0
  opened.replies.length = 0
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('the Panels tab’s files', () => {
  it('never shows one folder’s rows under another folder while it is read', async () => {
    let answerInbox: (listing: BotFolderListing) => void = () => undefined
    const bots = botsWith((path) => (path ? new Promise((resolve) => { answerInbox = resolve }) : Promise.resolve(ROOT)))
    render(<BotPanelsTab bot={bot} bots={bots} onOpenBrowser={() => undefined} />)
    fireEvent.click(await screen.findByRole('button', { name: 'inbox' }))
    // The root's report.pdf would open inbox/report.pdf here: it isn't there while inbox is read.
    expect(screen.queryByRole('button', { name: 'report.pdf' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Files' })).toBeInTheDocument()
    act(() => answerInbox(INBOX))
    expect(await screen.findByRole('button', { name: 'report.pdf' })).toBeInTheDocument()
  })

  it('keeps the way back and offers Retry when a folder can’t be read', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    let inboxWorks = false
    const bots = botsWith((path) => (!path ? Promise.resolve(ROOT) : inboxWorks ? Promise.resolve(INBOX) : Promise.reject(new Error('gone'))))
    render(<BotPanelsTab bot={bot} bots={bots} onOpenBrowser={() => undefined} />)
    fireEvent.click(await screen.findByRole('button', { name: 'inbox' }))
    await act(async () => { await vi.advanceTimersByTimeAsync(QUIET_RECONNECT_MS + PANEL_RETRY_MS) })
    expect(screen.getByText(FILES_FAILED_TEXT)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Files' })).toBeInTheDocument()
    inboxWorks = true
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByRole('button', { name: 'report.pdf' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Files' }))
    expect(await screen.findByRole('button', { name: 'inbox' })).toBeInTheDocument()
  })

  it('recovers a files read that failed, without leaving the tab', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    let tries = 0
    const bots = botsWith(() => (++tries === 1 ? Promise.reject(new Error('net.info timed out')) : Promise.resolve(ROOT)))
    render(<BotPanelsTab bot={bot} bots={bots} onOpenBrowser={() => undefined} />)
    await act(async () => { await vi.advanceTimersByTimeAsync(PANEL_RETRY_MS + 100) })
    expect(await screen.findByRole('button', { name: 'inbox' })).toBeInTheDocument()
  })

  it('says why a file didn’t open, and lets it be tapped again', async () => {
    let fails = true
    const file = vi.fn(async () => { if (fails) throw new Error('The file is gone from Studio Mac.'); return { mime: 'application/pdf', bytes: new Uint8Array([1]) } })
    const bots = botsWith(() => Promise.resolve(ROOT), { file })
    render(<BotPanelsTab bot={bot} bots={bots} onOpenBrowser={() => undefined} />)
    fireEvent.click(await screen.findByRole('button', { name: 'report.pdf' }))
    expect(await screen.findByText('The file is gone from Studio Mac.')).toBeInTheDocument()
    fails = false
    fireEvent.click(screen.getByRole('button', { name: 'report.pdf' }))
    await waitFor(() => expect(opened.names).toEqual(['report.pdf']))
    expect(file).toHaveBeenCalledTimes(2)
  })

  it('opens only the latest file asked for, never one that finished after a newer open', async () => {
    const answers = new Map<string, (value: { mime: string; bytes: Uint8Array }) => void>()
    const file = vi.fn((_botId: string, place: string) => new Promise<{ mime: string; bytes: Uint8Array }>((resolve) => { answers.set(place, resolve) }))
    const listing: BotFolderListing = { entries: [{ name: 'a.pdf', kind: 'file' }, { name: 'b.pdf', kind: 'file' }] }
    const bots = botsWith(() => Promise.resolve(listing), { file })
    const view = render(<BotPanelsTab bot={bot} bots={bots} onOpenBrowser={() => undefined} />)
    fireEvent.click(await screen.findByRole('button', { name: 'a.pdf' }))
    fireEvent.click(screen.getByRole('button', { name: 'b.pdf' }))
    await act(async () => { answers.get('a.pdf')!({ mime: 'application/pdf', bytes: new Uint8Array([1]) }) })
    expect(opened.names).toEqual([])
    await act(async () => { answers.get('b.pdf')!({ mime: 'application/pdf', bytes: new Uint8Array([2]) }) })
    expect(opened.names).toEqual(['b.pdf'])
    // A view gone before its open finished opens nothing.
    fireEvent.click(screen.getByRole('button', { name: 'a.pdf' }))
    view.unmount()
    await act(async () => { answers.get('a.pdf')!({ mime: 'application/pdf', bytes: new Uint8Array([3]) }) })
    expect(opened.names).toEqual(['b.pdf'])
  })

  it('reads a large file page by page to the phone, as the chat does', async () => {
    const file = vi.fn()
    const filePieces = vi.fn(async (_botId: string, _place: string, sink: (piece: { offset: number; size: number; data: string; bytes: number }) => void) => {
      await sink({ offset: 0, size: 8, data: btoa('12345678'), bytes: 8 })
      return { size: 8, mimeType: 'video/mp4' }
    })
    const big: BotFolderListing = { entries: [{ name: 'clip.mp4', kind: 'file', size: 30 * 1024 * 1024 }] }
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:clip', revokeObjectURL: () => undefined }))
    try {
      const bots = botsWith(() => Promise.resolve(big), { file, filePieces })
      render(<BotPanelsTab bot={bot} bots={bots} onOpenBrowser={() => undefined} />)
      fireEvent.click(await screen.findByRole('button', { name: 'clip.mp4' }))
      await waitFor(() => expect(opened.replies).toEqual(['clip.mp4']))
      expect(filePieces).toHaveBeenCalledWith('bot-chat', 'clip.mp4', expect.any(Function), expect.anything())
      expect(file).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('the Panels tab’s browser', () => {
  /** A browser `offered` answers for, whose live watch says `live`. */
  function browsersWith(offered: () => Promise<boolean>, live: LiveBrowser, read = state()) {
    const watches: BrowserNeed[] = []
    return {
      watches,
      bots: {
        browsers: {
          offered,
          watchBrowser: (_botId: string, need: BrowserNeed, listener: (next: LiveBrowser) => void) => {
            watches.push(need)
            queueMicrotask(() => listener(live))
            return { stop: () => undefined }
          },
          browser: async () => read,
        },
      } as unknown as ComputerBots,
    }
  }

  it('asks again quietly when the first browser check fails, and shows the card once it answers', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    let tries = 0
    const { bots } = browsersWith(() => (++tries === 1 ? Promise.reject(new Error('timed out')) : Promise.resolve(true)), { live: true, state: state() })
    render(<BotPanelsTab bot={bot} bots={bots} onOpenBrowser={() => undefined} />)
    await act(async () => { await vi.advanceTimersByTimeAsync(PANEL_RETRY_MS + 100) })
    expect(await screen.findByRole('region', { name: 'Browser' })).toBeInTheDocument()
  })

  it('reads the browser’s state where this link has no live view (the web build), so the card still shows', async () => {
    const { bots } = browsersWith(() => Promise.resolve(true), { live: false, unsupported: 'Live view isn’t available here.' })
    render(<BotPanelsTab bot={bot} bots={bots} onOpenBrowser={() => undefined} />)
    expect(await screen.findByText('Kaveri')).toBeInTheDocument()
  })
})

describe('Open page on a question, as the bot goes on', () => {
  it('appears once the bot opens a page later, while it still waits on its owner', async () => {
    let read = state({ open: false })
    const bots = { browsers: { offered: async () => true, browser: async () => read } } as unknown as ComputerBots
    const { result, rerender } = renderHook(({ refresh }) => useBrowserPageOpen(bots, 'bot-chat', true, refresh), { initialProps: { refresh: '1:a' } })
    await act(async () => { await Promise.resolve() })
    expect(result.current).toBe(false)
    read = state()
    rerender({ refresh: '2:b' })
    await waitFor(() => expect(result.current).toBe(true))
  })
})
