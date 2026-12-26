// Files and words shared into Mousse from another app (sharedItems.ts) while the phone was the last person's: waiting
// for their chat, still being read into a message box, or handed back by a box that closed. None of it lands in the
// next person's message box once the computer's phone changed hands; the next person's own shares do, and so does
// everything of the same person after a change of level or another computer's handover.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import type { AccessListener } from '../../src/connection/types'
import { FakeMousseConnection } from '../../src/ui/dev/fakeConnection'
import type { PendingShare, SharedFile } from '../../src/ui/lib/sharedItems'
import { installMatchMedia, renderApp } from './helpers'

const native = vi.hoisted(() => ({
  pending: undefined as PendingShare | undefined,
  received: undefined as ((share: PendingShare) => void) | undefined,
  cleared: [] as string[],
  reads: [] as string[],
  aborted: [] as string[],
  slow: false,
  waiting: [] as Array<() => void>,
  release() { for (const go of this.waiting.splice(0)) go() },
}))

vi.mock('../../src/ui/lib/sharedItems', async (original) => {
  const real = await original<typeof import('../../src/ui/lib/sharedItems')>()
  return {
    ...real,
    pendingShare: async () => native.pending,
    onShareReceived: (listener: (share: PendingShare) => void) => { native.received = listener; return () => { native.received = undefined } },
    clearShare: async (id: string) => { native.cleared.push(id); native.pending = undefined },
    loadSharedFile: async (item: SharedFile, options: { signal?: AbortSignal } = {}) => {
      native.reads.push(item.name)
      options.signal?.addEventListener('abort', () => native.aborted.push(item.name))
      await new Promise<void>((resolve) => { if (native.slow) native.waiting.push(resolve); else setTimeout(resolve, 5) })
      return new File([new Uint8Array(Math.max(1, item.size))], item.name, { type: item.mimeType })
    },
  }
})

const { handOverComposers, handoverOf, resetHandovers } = await import('../../src/ui/lib/composerPrefs')
const { handToComposer: handTo, takeHandoff } = await import('../../src/ui/lib/sharedItems')
/** As “Share to” hands a share to a chat: under the handover count of that chat's computer. */
const handToComposer = (key: string, items: Parameters<typeof handTo>[1], onExpired?: () => void) => handTo(key, items, () => handoverOf(key), onExpired)

const first: SharedFile = { kind: 'file', uri: 'content://docs/1', name: 'first.pdf', mimeType: 'application/pdf', size: 1024 }
const second: SharedFile = { kind: 'file', uri: 'content://docs/2', name: 'second.pdf', mimeType: 'application/pdf', size: 1024 }
const KEY = 'node-studio.t-voices'
const TITLE = 'Fetch extra Kokoro voices on first use'
const THREAD = [{ name: 'home' as const }, { name: 'thread' as const, nodeId: 'node-studio', threadId: 't-voices' }]
const HOME = [{ name: 'home' as const }]

const phone = FakeMousseConnection.prototype as { onComputerAccessChange?: unknown }
beforeEach(async () => {
  // A box the last test closed hands back what it held on the next tick: let it, then clear the hand-off below.
  await new Promise((resolve) => setTimeout(resolve, 0))
  installMatchMedia()
  localStorage.clear()
  resetHandovers()
  native.pending = undefined
  native.received = undefined
  native.cleared = []
  native.reads = []
  native.aborted = []
  native.slow = false
  native.waiting = []
  // Nothing left over in the hand-off from another test.
  for (const key of [KEY, 'bot:bot-inbox', 'node-laptop.t1']) takeHandoff(key)
})
afterEach(() => {
  delete phone.onComputerAccessChange
  vi.useRealTimers()
})

/** The app, and the owner's hand on whose the phone is on Studio Mac. */
function open(routes: typeof THREAD | typeof HOME) {
  let tell!: AccessListener
  phone.onComputerAccessChange = (listener: AccessListener) => { tell = listener; return () => undefined }
  const { unmount } = renderApp({ signedIn: true, routes })
  const end = (handedOver: boolean) => act(async () => {
    tell('node-studio', 'ended', handedOver ? { handedOver: true } : undefined)
    tell('node-studio', 'available')
  })
  return { handOver: () => end(true), sameHolder: () => end(false), unmount }
}

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)))
/** A share as Android gives it. */
const share = (id: string, items: PendingShare['items']): PendingShare => ({ id, items })
/** A box that went is done with its shared files: it stopped their reads, and handed back what was still to add. */
const closedBox = (name: string) => waitFor(() => expect(native.aborted).toContain(name))
const attached = (name: string) => waitFor(() => expect(screen.getByRole('button', { name: `Remove ${name}` })).toBeInTheDocument(), { timeout: 4000 })
/** The box shows nothing shared: no words, no tile, nothing getting ready. */
async function nothingShared() {
  await settle()
  expect(await screen.findByLabelText('Message')).toHaveValue('')
  expect(screen.queryByRole('button', { name: /^Remove (first|second)\.pdf$/ })).not.toBeInTheDocument()
  expect(screen.queryByRole('status', { name: /Getting it ready/ })).not.toBeInTheDocument()
}

describe('the hand-off', () => {
  it('gives none of a computer’s waiting shares out once its phone changed hands; another computer’s stay', () => {
    vi.useFakeTimers()
    const missed = vi.fn()
    handToComposer(KEY, [{ kind: 'text', text: 'last person' }, first])
    handToComposer('bot:bot-inbox', [first])
    handToComposer('node-laptop.t1', [second])
    handToComposer('node-studio.t-never-opened', [first], missed)
    handOverComposers('node-studio', ['bot-inbox'])
    expect(takeHandoff(KEY)).toBeUndefined()
    expect(takeHandoff('bot:bot-inbox')).toBeUndefined()
    expect(takeHandoff('node-laptop.t1')?.files).toEqual([second])
    // Nor tells the next person to share again what they never shared.
    vi.runAllTimers()
    expect(missed).not.toHaveBeenCalled()
  })

  it('always takes the handover count, and refuses a hand-back once the count it came under moved', () => {
    // @ts-expect-error A hand-off without its chat's handover count would be nobody's to refuse.
    expect(() => handTo(KEY, [first])).toThrow()
    let count = 3
    handTo(KEY, [first], () => count)
    count = 4
    expect(takeHandoff(KEY)).toBeUndefined()
    handTo(KEY, [second], () => count)
    expect(takeHandoff(KEY)?.files).toEqual([second])
  })

  it('keeps only the next person’s share, handed to the same chat after the handover', () => {
    handToComposer(KEY, [{ kind: 'text', text: 'last person' }, first])
    handOverComposers('node-studio', [])
    handToComposer(KEY, [{ kind: 'text', text: 'next person' }, second])
    expect(takeHandoff(KEY)).toEqual({ text: 'next person', files: [second] })
  })
})

describe('(a) shared before the phone changed hands', () => {
  it('is not put into the chat when it opens after the handover', async () => {
    const { handOver } = open(HOME)
    act(() => handToComposer(KEY, [{ kind: 'text', text: 'last person' }, first]))
    await handOver()
    fireEvent.click(await screen.findByText(TITLE))
    await nothingShared()
    expect(native.reads).toEqual([])
  })

  it('stops being read into the open box, and adds nothing when its read ends', async () => {
    native.slow = true
    const { handOver } = open(THREAD)
    await screen.findByLabelText('Message')
    act(() => handToComposer(KEY, [first, second]))
    await waitFor(() => expect(native.reads).toEqual(['first.pdf']))
    await handOver()
    native.slow = false
    act(() => native.release())
    await nothingShared()
    expect(native.reads).toEqual(['first.pdf'])
    // Nor handed back to the chat when its box closes and opens again.
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    fireEvent.click(await screen.findByText(TITLE))
    await nothingShared()
  })

  it('stops being read into a box that stays on screen: its tiles go at once, and nothing is added', async () => {
    native.slow = true
    open(THREAD)
    await screen.findByLabelText('Message')
    act(() => handToComposer(KEY, [first, second]))
    await waitFor(() => expect(native.reads).toEqual(['first.pdf']))
    expect(screen.getByRole('status', { name: /first\.pdf: Getting it ready/ })).toBeInTheDocument()
    act(() => { handOverComposers('node-studio', []) })
    expect(screen.queryByRole('status', { name: /Getting it ready/ })).not.toBeInTheDocument()
    native.slow = false
    act(() => native.release())
    await nothingShared()
    expect(native.reads).toEqual(['first.pdf'])
  })

  it('is not handed back by a box that goes just before the phone changes hands', async () => {
    native.slow = true
    const { unmount } = open(THREAD)
    await screen.findByLabelText('Message')
    act(() => handToComposer(KEY, [first, second]))
    await waitFor(() => expect(native.reads).toEqual(['first.pdf']))
    act(() => unmount())
    // Before the box that went hands its unfinished files back.
    handOverComposers('node-studio', [])
    await closedBox('first.pdf')
    native.slow = false
    act(() => native.release())
    expect(takeHandoff(KEY)).toBeUndefined()
  })

  it('handed back by a box that closed mid-read, is not put in when the chat opens after the handover', async () => {
    native.slow = true
    const { handOver } = open(THREAD)
    await screen.findByLabelText('Message')
    act(() => handToComposer(KEY, [first, second]))
    await waitFor(() => expect(native.reads).toEqual(['first.pdf']))
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    await closedBox('first.pdf')
    native.slow = false
    act(() => native.release())
    await handOver()
    fireEvent.click(await screen.findByText(TITLE))
    await nothingShared()
  })

})

describe('(a) for a bot chat, whose draft key names no computer', () => {
  // The handover is told no bots: a bot offered in “Share to” is one this app read on that computer, and so its own.
  it('stops being read into the bot chat’s box, and adds nothing', async () => {
    native.slow = true
    native.pending = share('share-bot-read', [first, second])
    open(HOME)
    const sheet = await screen.findByRole('dialog', { name: 'Share to' })
    fireEvent.click(await within(sheet).findByText('Pip'))
    await waitFor(() => expect(native.reads).toEqual(['first.pdf']))
    expect(await screen.findByRole('status', { name: /first\.pdf: Getting it ready/ }, { timeout: 4000 })).toBeInTheDocument()
    act(() => { handOverComposers('node-studio', []) })
    expect(screen.queryByRole('status', { name: /Getting it ready/ })).not.toBeInTheDocument()
    native.slow = false
    act(() => native.release())
    await settle()
    expect(screen.queryByRole('button', { name: /^Remove (first|second)\.pdf$/ })).not.toBeInTheDocument()
    expect(native.reads).toEqual(['first.pdf'])
  })
})

describe('(b) shared by the next person, after the handover', () => {
  it('lands in the open box', async () => {
    const { handOver } = open(THREAD)
    await screen.findByLabelText('Message')
    await handOver()
    await settle()
    act(() => handToComposer(KEY, [{ kind: 'text', text: 'next person' }, first]))
    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue('next person'))
    await attached('first.pdf')
  })

  it('lands in the chat picked in “Share to”', async () => {
    const { handOver } = open(HOME)
    await screen.findByText(TITLE)
    await handOver()
    await act(() => new Promise((resolve) => setTimeout(resolve, 5)))
    act(() => native.received?.(share('share-b', [{ kind: 'text', text: 'next person' }, first])))
    const sheet = await screen.findByRole('dialog', { name: 'Share to' })
    fireEvent.click(await within(sheet).findByText(TITLE))
    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue('next person'))
    await attached('first.pdf')
  })
})

describe('(c) the same person', () => {
  it('keeps a share being read after a change of level', async () => {
    native.slow = true
    const { sameHolder } = open(THREAD)
    await screen.findByLabelText('Message')
    act(() => handToComposer(KEY, [first, second]))
    await waitFor(() => expect(native.reads).toEqual(['first.pdf']))
    await sameHolder()
    native.slow = false
    act(() => native.release())
    await attached('first.pdf')
    await attached('second.pdf')
  })

  it('keeps a waiting share after a change of level, or another computer’s handover', async () => {
    const { sameHolder } = open(HOME)
    act(() => handToComposer(KEY, [{ kind: 'text', text: 'same person' }, first]))
    await sameHolder()
    act(() => { handOverComposers('node-laptop', []) })
    fireEvent.click(await screen.findByText(TITLE))
    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue('same person'))
    await attached('first.pdf')
  })

  it('puts a share still in “Share to” into the chat picked after a change of level', async () => {
    native.pending = share('share-c', [{ kind: 'text', text: 'same person' }, first])
    const { sameHolder } = open(HOME)
    const sheet = await screen.findByRole('dialog', { name: 'Share to' })
    await sameHolder()
    expect(native.cleared).toEqual([])
    fireEvent.click(await within(sheet).findByText(TITLE))
    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue('same person'))
    await attached('first.pdf')
  })
})

