// Files and words shared into Mousse from another app (sharedItems.ts) while the phone was the last person's: waiting
// for their chat, still being read into a message box, handed back by a box that closed, or still in "Share to" (there,
// any computer's handover lets it go). None of it lands in the next person's message box once the computer's phone
// changed hands; the next person's own shares do, and so does everything of the same person after a change of level.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import type { AccessListener } from '../../src/connection/types'
import { FakeMousseConnection } from '../../src/ui/dev/fakeConnection'
import type { PendingShare, SharedFile } from '../../src/ui/lib/sharedItems'
import { installMatchMedia, renderApp } from './helpers'

/** An intent Android gives the screen, and the stamp the plugin keeps on it (readable only in the process that set it). */
type FakeIntent = { id: string; items: PendingShare['items']; fromHistory?: boolean; stampedIn?: number; stamp?: number; page?: number }
/** A share as Android keeps it: also the page it was taken for (`page`, never told to the page). */
type FakeShare = PendingShare & { page?: number }

/**
 * Android's side as MousseSharePlugin keeps it: each share is stamped once, as Android takes it, with the handovers it
 * was told of (`generation`, kept for the app's process); it is published only once read, unless a handover came
 * meanwhile; a handover lets go of the share published from before it. `slowReply` holds a handover's answer back.
 * Making the screen runs as Capacitor runs it (BridgeActivity.load): the plugin's `load()` with the screen's intent,
 * then that same intent again through `handleOnNewIntent`. Each page that starts loading (`pageStart`, MainActivity's
 * onPageStarted) is counted for the process; a share is stamped with the page it is taken for (the one loading, if
 * none started on this screen yet), and one for an earlier page is never published, kept, or told again.
 */
const native = vi.hoisted(() => ({
  generation: 0,
  pageEpoch: 0,
  /** Whether a page started on this screen: before, a share is the next page's. */
  pageLive: false,
  /** What Capacitor keeps for a listener still to come. */
  retained: [] as FakeShare[],
  pageStart() {
    this.pageEpoch += 1
    this.pageLive = true
    if (this.pending && ((this.pending as FakeShare).page ?? this.pageEpoch) < this.pageEpoch) this.pending = undefined
  },
  /** The page a share taken now is for. */
  pageNow(): number { return this.pageLive ? this.pageEpoch : this.pageEpoch + 1 },
  /** The app's process: a new one once Android killed the app. */
  process: 1,
  lastTaken: undefined as FakeIntent | undefined,
  intent(id: string, items: PendingShare['items'], fromHistory = false): FakeIntent { return { id, items, fromHistory } },
  /** `restored`: Android gave the screen saved state. Reopened from recents, or restored without this process's stamp: taken before, skipped. */
  makeScreen(intent: FakeIntent, restored: boolean) {
    this.lastTaken = undefined
    this.pageLive = false
    if (intent.fromHistory || (restored && intent.stampedIn !== this.process)) this.lastTaken = intent
    else this.takeIntent(intent)
    // Capacitor hands the screen's intent to the plugin's onNewIntent too.
    this.takeIntent(intent)
  },
  /** A share sent to the open screen. */
  newIntent(intent: FakeIntent) { this.takeIntent(intent) },
  takeIntent(intent: FakeIntent) {
    if (intent === this.lastTaken) return
    this.lastTaken = intent
    if (intent.stampedIn !== this.process) { intent.stampedIn = this.process; intent.stamp = this.generation; intent.page = this.pageNow() }
    this.publish({ id: intent.id, items: intent.items, generation: intent.stamp, page: intent.page })
  },
  /** Android kills the app's process: the count and what the plugin held go with it. */
  killProcess() { this.process += 1; this.generation = 0; this.pageEpoch = 0; this.pageLive = false; this.retained = []; this.pending = undefined; this.lastTaken = undefined },
  pending: undefined as PendingShare | undefined,
  received: undefined as ((share: PendingShare) => void) | undefined,
  cleared: [] as string[],
  slowReply: undefined as Promise<void> | undefined,
  /**
   * How the next handover reports go, one each, then as usual: `fail`, the call fails before Android counts it;
   * `lost`, no answer ever comes; `unsupported`, an older Android side without it; a promise, its answer waits for it.
   */
  replies: [] as Array<'fail' | 'lost' | 'unsupported' | Promise<void>>,
  /** Android takes a share: stamped now, read (published) later. */
  take(id: string, items: PendingShare['items']): FakeShare { return { id, items, generation: this.generation, page: this.pageNow() } },
  /**
   * MousseSharePlugin checks a share is still the one kept and tells it under one lock, which a page starting waits
   * for (`pageStarted`), so nothing comes between. Off, as before: checked, then told whenever the reader goes on.
   */
  tellsAtOnce: true,
  /** Its read ends: published and told, unless a handover came since it was taken, or it was taken for an earlier page. */
  publish(share: FakeShare) { this.publishChecked(share)() },
  /** The same, returning what tells it: called at once under the lock, or later by a reader that paused before telling. */
  publishChecked(share: FakeShare): () => void {
    if ((share.generation ?? -1) < this.generation) return () => undefined
    if ((share.page ?? this.pageEpoch) < this.pageEpoch) return () => undefined
    this.pending = share
    const tell = () => {
      if (this.received) this.received(share)
      else this.retained.push(share)
    }
    if (!this.tellsAtOnce) return tell
    tell()
    return () => undefined
  },
  deliver(id: string, items: PendingShare['items']) { this.publish(this.take(id, items)) },
  handedOver(): number {
    const before = this.generation++
    if (this.pending && (this.pending.generation ?? -1) <= before) this.pending = undefined
    return this.generation
  },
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
    onShareReceived: (listener: (share: PendingShare) => void) => {
      native.received = listener
      // What Capacitor kept is told now, only while it is still the share Android keeps.
      for (const kept of native.retained.splice(0)) if (kept === native.pending) listener(kept)
      return () => { native.received = undefined }
    },
    clearShare: async (id: string) => { native.cleared.push(id); if (native.pending?.id === id) native.pending = undefined },
    shareHandedOver: async () => {
      const reply = native.replies.shift()
      if (reply === 'fail') return undefined
      if (reply === 'lost') return new Promise<never>(() => undefined)
      if (reply === 'unsupported') return 'unsupported'
      const generation = native.handedOver()
      await reply
      await native.slowReply
      return generation
    },
    loadSharedFile: async (item: SharedFile, options: { signal?: AbortSignal } = {}) => {
      native.reads.push(item.name)
      options.signal?.addEventListener('abort', () => native.aborted.push(item.name))
      await new Promise<void>((resolve) => { if (native.slow) native.waiting.push(resolve); else setTimeout(resolve, 5) })
      return new File([new Uint8Array(Math.max(1, item.size))], item.name, { type: item.mimeType })
    },
  }
})

const { handOverComposers, handoverOf, resetHandovers } = await import('../../src/ui/lib/composerPrefs')
const { handToComposer: handTo, parseShare, takeHandoff } = await import('../../src/ui/lib/sharedItems')
const { handoversFound, reportTiming, resetShareHandovers } = await import('../../src/ui/share/shareHandover')
const { resetRecentDestinations } = await import('../../src/ui/share/shareShortcuts')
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
  native.generation = 0
  native.pageEpoch = 0
  native.pageLive = false
  native.tellsAtOnce = true
  native.retained = []
  native.process = 1
  native.lastTaken = undefined
  native.pending = undefined
  native.received = undefined
  native.cleared = []
  native.slowReply = undefined
  native.replies = []
  // Answers held back by a test come well within this; a report never answered sets its own.
  Object.assign(reportTiming, { timeoutMs: 1_000, firstRetryMs: 40, maxRetryMs: 40 })
  resetShareHandovers()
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
  // The page starts loading (MainActivity's onPageStarted).
  native.pageStart()
  const { unmount } = renderApp({ signedIn: true, routes })
  const end = (handedOver: boolean, nodeId = 'node-studio') => act(async () => {
    tell(nodeId, 'ended', handedOver ? { handedOver: true } : undefined)
    tell(nodeId, 'available')
  })
  /** The handover as the computer tells it, not yet rendered: in the same batch as whatever comes with it. */
  const tellHandover = () => { tell('node-studio', 'ended', { handedOver: true }); tell('node-studio', 'available') }
  return { handOver: (nodeId?: string) => end(true, nodeId), sameHolder: () => end(false), tellHandover, unmount }
}

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)))
/** A share Android took and read before anything else happened. */
const share = (id: string, items: PendingShare['items']): PendingShare => native.take(id, items)
/** A box that went is done with its shared files: it stopped their reads, and handed back what was still to add. */
const closedBox = (name: string) => waitFor(() => expect(native.aborted).toContain(name))
const refused = /This phone changed hands, so that share wasn’t added/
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

  it('still in “Share to”, is let go at once with a calm note, words and all', async () => {
    native.pending = share('share-a', [{ kind: 'text', text: 'Last person’s words' }])
    const { handOver } = open(HOME)
    const sheet = await screen.findByRole('dialog', { name: 'Share to' })
    expect(within(sheet).getByText('Last person’s words')).toBeInTheDocument()
    await handOver()
    expect(native.pending).toBeUndefined()
    expect(await screen.findByText(refused)).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: 'Share to' })).not.toBeInTheDocument()
    expect(screen.queryByText('Last person’s words')).not.toBeInTheDocument()
    fireEvent.click(await screen.findByText(TITLE))
    await nothingShared()
  })

  it('told in the same batch as the handover, is let go before the picker shows it', async () => {
    const { tellHandover } = open(HOME)
    await screen.findByText(TITLE)
    // The share is taken in and checked, then the handover comes before the picker is drawn.
    await act(async () => {
      native.deliver('share-batch', [{ kind: 'text', text: 'last person' }, first])
      await new Promise((resolve) => setTimeout(resolve, 0))
      tellHandover()
    })
    expect(screen.queryByRole('dialog', { name: 'Share to' })).not.toBeInTheDocument()
    expect(screen.queryByText('last person')).not.toBeInTheDocument()
    expect(await screen.findByText(refused)).toBeInTheDocument()
    fireEvent.click(await screen.findByText(TITLE))
    await nothingShared()
    expect(native.reads).toEqual([])
  })

  it('told while Android’s answer to the handover is on its way, is not shown, and goes once it comes', async () => {
    const { handOver } = open(HOME)
    await screen.findByText(TITLE)
    // Published by Android before the handover, its notice comes while the page waits for Android's answer.
    const told = native.take('share-waiting', [{ kind: 'text', text: 'last person' }])
    native.pending = told
    let answer!: () => void
    native.slowReply = new Promise((resolve) => { answer = resolve })
    await handOver()
    act(() => native.received?.(told))
    await settle()
    expect(screen.queryByRole('dialog', { name: 'Share to' })).not.toBeInTheDocument()
    await act(async () => { answer() })
    expect(await screen.findByText(refused)).toBeInTheDocument()
    expect(screen.queryByText('last person')).not.toBeInTheDocument()
  })

  it('through a direct-share shortcut, told in the same batch as the handover, puts nothing in its chat', async () => {
    localStorage.setItem('mousse.shareShortcuts.v1', JSON.stringify([{ id: 's00000000000000a1', destination: { kind: 'thread', nodeId: 'node-studio', threadId: 't-redesign' }, name: 'Phone app redesign', at: 3 }]))
    resetRecentDestinations()
    try {
      const { tellHandover } = open(HOME)
      await screen.findByText(TITLE)
      await act(async () => {
        native.publish({ ...native.take('share-shortcut', [{ kind: 'text', text: 'last person' }]), shortcutId: 's00000000000000a1' })
        await new Promise((resolve) => setTimeout(resolve, 0))
        tellHandover()
      })
      expect(await screen.findByText(refused)).toBeInTheDocument()
      await settle()
      expect(screen.queryByDisplayValue(/last person/)).not.toBeInTheDocument()
      expect(screen.queryByText('last person')).not.toBeInTheDocument()
    } finally {
      localStorage.clear()
      resetRecentDestinations()
    }
  })

  it('picked as a handover comes right after the tap, puts nothing in the box', async () => {
    native.pending = share('share-tap', [{ kind: 'text', text: 'last person' }])
    const { tellHandover } = open(HOME)
    const sheet = await screen.findByRole('dialog', { name: 'Share to' })
    const row = await within(sheet).findByText(TITLE)
    await act(async () => {
      fireEvent.click(row)
      queueMicrotask(tellHandover)
    })
    await nothingShared()
  })

  it('restored by Android after the app was killed, and handed to the screen again as Capacitor does, is never offered', async () => {
    // The last person's share opened the app; the phone changed hands; then Android killed the app in the background.
    const launch = native.intent('share-launch', [{ kind: 'text', text: 'last person' }])
    native.makeScreen(launch, false)
    const { handOver, unmount } = open(HOME)
    await screen.findByRole('dialog', { name: 'Share to' })
    await handOver()
    act(() => unmount())
    native.killProcess()
    resetHandovers()
    resetShareHandovers()
    // Reopened: Android restores the screen with a copy of its first intent.
    native.makeScreen({ ...launch }, true)
    open(HOME)
    await screen.findByText(TITLE)
    await settle()
    expect(screen.queryByRole('dialog', { name: 'Share to' })).not.toBeInTheDocument()
    expect(native.pending).toBeUndefined()
    // A share the next person sends now is new, and lands.
    act(() => native.newIntent(native.intent('share-new', [{ kind: 'text', text: 'next person' }])))
    fireEvent.click(await within(await screen.findByRole('dialog', { name: 'Share to' })).findByText(TITLE))
    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue('next person'))
  })

  it('reopened from recents is never offered again, even with no handover', async () => {
    native.makeScreen(native.intent('share-recents', [{ kind: 'text', text: 'shared before' }], true), false)
    open(HOME)
    await screen.findByText(TITLE)
    await settle()
    expect(screen.queryByRole('dialog', { name: 'Share to' })).not.toBeInTheDocument()
  })

  it('told after the handover, though Android had published it before, is never offered', async () => {
    const { handOver } = open(HOME)
    await screen.findByText(TITLE)
    // Published by Android, its notice still on its way when the handover is found.
    const told = native.take('share-told', [{ kind: 'text', text: 'last person' }])
    native.pending = told
    await handOver()
    act(() => native.received?.(told))
    expect(await screen.findByText(refused)).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: 'Share to' })).not.toBeInTheDocument()
  })

  it('told while Android’s answer to one handover is on its way, is refused once another comes', async () => {
    const { handOver } = open(HOME)
    await screen.findByText(TITLE)
    let answer!: () => void
    native.slowReply = new Promise((resolve) => { answer = resolve })
    await handOver()
    // Taken after Android counted the first handover, before the second.
    act(() => native.deliver('share-between', [{ kind: 'text', text: 'between' }]))
    await handOver('node-laptop')
    await act(async () => { answer() })
    expect(await screen.findByText(refused)).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: 'Share to' })).not.toBeInTheDocument()
  })

  it('read by Android across the handover and the app made again, is never offered', async () => {
    const { handOver, unmount } = open(HOME)
    await screen.findByText(TITLE)
    // Android takes the last person's share and starts reading it.
    const reading = native.take('share-late', [{ kind: 'text', text: 'last person' }, first])
    await handOver()
    // The read ends after the handover, then the app is made again before the page took it, and Android reads its
    // kept intent again, under the stamp it was given.
    act(() => native.publish(reading))
    act(() => unmount())
    // A new page: nothing it knew of handovers is left; Android's process, and what it counted, stay.
    resetHandovers()
    resetShareHandovers()
    open(HOME)
    act(() => native.publish(reading))
    await screen.findByText(TITLE)
    await settle()
    expect(screen.queryByRole('dialog', { name: 'Share to' })).not.toBeInTheDocument()
    expect(native.pending).toBeUndefined()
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

  it('lands in the chat picked in “Share to”, while the last person’s read and the handover’s answer still finish', async () => {
    const { handOver } = open(HOME)
    await screen.findByText(TITLE)
    const reading = native.take('share-old', [{ kind: 'text', text: 'last person' }])
    let answer!: () => void
    native.slowReply = new Promise((resolve) => { answer = resolve })
    await handOver()
    act(() => native.deliver('share-b', [{ kind: 'text', text: 'next person' }, first]))
    act(() => native.publish(reading))
    await act(async () => { answer() })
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
    expect(native.pending?.id).toBe('share-c')
    fireEvent.click(await within(sheet).findByText(TITLE))
    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue('same person'))
    await attached('first.pdf')
  })
})

describe('“Share to” and another computer’s handover', () => {
  it('lets a share go when any computer changes hands: it can’t tell for which computer it was meant', async () => {
    native.pending = share('share-d', [first])
    const { handOver } = open(HOME)
    await screen.findByRole('dialog', { name: 'Share to' })
    await handOver('node-laptop')
    expect(native.pending).toBeUndefined()
    expect(await screen.findByText(refused)).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: 'Share to' })).not.toBeInTheDocument()
  })
})

describe('the handovers Android had been told of as it took a share', () => {
  it('are kept when they are a count, and left out otherwise', () => {
    expect(parseShare({ id: 's', items: [first], generation: 2 })?.generation).toBe(2)
    for (const generation of ['2', -1, 1.5]) expect(parseShare({ id: 's', items: [first], generation })).not.toHaveProperty('generation')
  })
})

describe('a fresh share and a late one from before the handover', () => {
  it('keeps the fresh share in the picker when the late one is told', async () => {
    const { handOver } = open(HOME)
    await screen.findByText(TITLE)
    const late = native.take('share-late-notice', [{ kind: 'text', text: 'last person' }])
    await handOver()
    act(() => native.deliver('share-fresh', [{ kind: 'text', text: 'next person' }]))
    const sheet = await screen.findByRole('dialog', { name: 'Share to' })
    expect(within(sheet).getByText('next person')).toBeInTheDocument()
    act(() => native.received?.(late))
    await settle()
    expect(screen.getByRole('dialog', { name: 'Share to' })).toBeInTheDocument()
    expect(screen.queryByText('last person')).not.toBeInTheDocument()
    expect(native.pending?.id).toBe('share-fresh')
    fireEvent.click(await within(screen.getByRole('dialog', { name: 'Share to' })).findByText(TITLE))
    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue('next person'))
  })
})

describe('a handover Android did not answer', () => {
  it('refuses a share from before a failed report, and takes a fresh one once a retry is answered', async () => {
    native.replies = ['fail']
    const { handOver } = open(HOME)
    await screen.findByText(TITLE)
    const before = native.take('share-before', [{ kind: 'text', text: 'last person' }])
    await handOver()
    // Its notice comes now; a report made again by then has Android drop it, but the notice is on its way.
    act(() => native.received?.(before))
    expect(await screen.findByText(refused)).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: 'Share to' })).not.toBeInTheDocument()
    // The report is made again, and answered.
    await waitFor(() => expect(native.generation).toBe(1))
    await settle()
    act(() => native.deliver('share-after', [{ kind: 'text', text: 'next person' }]))
    fireEvent.click(await within(await screen.findByRole('dialog', { name: 'Share to' })).findByText(TITLE))
    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue('next person'))
  })

  it('gives up waiting on a report never answered, refuses the share, and takes a fresh one once a retry is answered', async () => {
    native.replies = ['lost']
    reportTiming.timeoutMs = 40
    const { handOver } = open(HOME)
    await screen.findByText(TITLE)
    const before = native.take('share-before', [{ kind: 'text', text: 'last person' }])
    await handOver()
    // Its notice comes now; a report made again by then has Android drop it, but the notice is on its way.
    act(() => native.received?.(before))
    expect(await screen.findByText(refused)).toBeInTheDocument()
    expect(screen.queryByText('last person')).not.toBeInTheDocument()
    await waitFor(() => expect(native.generation).toBe(1))
    await settle()
    act(() => native.deliver('share-after', [{ kind: 'text', text: 'next person' }]))
    fireEvent.click(await within(await screen.findByRole('dialog', { name: 'Share to' })).findByText(TITLE))
    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue('next person'))
  })

  it('judges shares by the latest answer while an earlier report still waits', async () => {
    let answerFirst!: () => void
    native.replies = [new Promise<void>((resolve) => { answerFirst = resolve })]
    const { handOver } = open(HOME)
    await screen.findByText(TITLE)
    await handOver()
    const between = native.take('share-between', [{ kind: 'text', text: 'between' }])
    await handOver('node-laptop')
    act(() => native.received?.(between))
    expect(await screen.findByText(refused)).toBeInTheDocument()
    act(() => native.deliver('share-fresh', [{ kind: 'text', text: 'next person' }]))
    const sheet = await screen.findByRole('dialog', { name: 'Share to' })
    expect(within(sheet).getByText('next person')).toBeInTheDocument()
    // The first answer comes last, with a lower count: a share from between the handovers is still refused.
    await act(async () => { answerFirst() })
    act(() => native.received?.({ ...between, id: 'share-between-again' }))
    await waitFor(() => expect(native.cleared).toContain('share-between-again'))
    fireEvent.click(await within(screen.getByRole('dialog', { name: 'Share to' })).findByText(TITLE))
    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue('next person'))
  })

  it('on an older Android side without it, refuses a share the page had before the handover and takes one after', async () => {
    native.replies = ['unsupported']
    native.pending = share('share-old-side', [{ kind: 'text', text: 'last person' }])
    const { handOver } = open(HOME)
    await screen.findByRole('dialog', { name: 'Share to' })
    await handOver()
    expect(await screen.findByText(refused)).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Share to' })).not.toBeInTheDocument())
    act(() => native.received?.({ id: 'share-new-side', items: [{ kind: 'text', text: 'next person' }] }))
    fireEvent.click(await within(await screen.findByRole('dialog', { name: 'Share to' })).findByText(TITLE))
    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue('next person'))
  })
})

describe('a report that waits for Android across a page made again', () => {
  const MARK = 'mousse.share.handoverReport'

  it.each(['lost', 'fail'] as const)('refuses the last person’s share Android reads again (report %s), and takes a fresh one once the report made again is answered', async (reply) => {
    native.replies = [reply]
    Object.assign(reportTiming, { timeoutMs: 40, firstRetryMs: 60_000, maxRetryMs: 60_000 })
    const { handOver, unmount } = open(HOME)
    await screen.findByText(TITLE)
    // Android stamped the last person's share and is reading it; the report of the handover never reaches it.
    const reading = native.take('share-old', [{ kind: 'text', text: 'last person' }])
    await handOver()
    await settle()
    // The page is made again before the report is made again; Android's process, and its count, stay.
    act(() => unmount())
    resetHandovers()
    resetShareHandovers()
    Object.assign(reportTiming, { timeoutMs: 1_000, firstRetryMs: 40, maxRetryMs: 40 })
    open(HOME)
    await screen.findByText(TITLE)
    act(() => native.publish(reading))
    act(() => native.received?.(reading))
    expect(await screen.findByText(refused)).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: 'Share to' })).not.toBeInTheDocument()
    expect(screen.queryByText('last person')).not.toBeInTheDocument()
    await waitFor(() => expect(localStorage.getItem(MARK)).toBeNull())
    act(() => native.deliver('share-fresh', [{ kind: 'text', text: 'next person' }]))
    fireEvent.click(await within(await screen.findByRole('dialog', { name: 'Share to' })).findByText(TITLE))
    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue('next person'))
  })

  it('is forgotten once answered, so a page made again takes shares at once and tells Android nothing again', async () => {
    const { handOver, unmount } = open(HOME)
    await screen.findByText(TITLE)
    await handOver()
    await waitFor(() => expect(localStorage.getItem(MARK)).toBeNull())
    act(() => unmount())
    resetHandovers()
    resetShareHandovers()
    open(HOME)
    await screen.findByText(TITLE)
    act(() => native.deliver('share-next', [{ kind: 'text', text: 'next person' }]))
    expect(await screen.findByRole('dialog', { name: 'Share to' })).toBeInTheDocument()
    expect(native.generation).toBe(1)
  })
})

describe('two fresh shares told out of order', () => {
  it('never puts the earlier share in place of the later one', async () => {
    let answerFirst!: () => void
    let answerSecond!: () => void
    native.replies = [new Promise<void>((resolve) => { answerFirst = resolve }), new Promise<void>((resolve) => { answerSecond = resolve })]
    const { handOver } = open(HOME)
    await screen.findByText(TITLE)
    await handOver()
    await handOver('node-laptop')
    // The first fresh share waits for the answers; the second comes once the later report is answered.
    act(() => native.deliver('share-earlier', [{ kind: 'text', text: 'earlier share' }]))
    await act(async () => { answerSecond() })
    act(() => native.deliver('share-later', [{ kind: 'text', text: 'later share' }]))
    expect(await screen.findByText('later share')).toBeInTheDocument()
    await act(async () => { answerFirst() })
    await settle()
    expect(screen.getByText('later share')).toBeInTheDocument()
    expect(screen.queryByText('earlier share')).not.toBeInTheDocument()
  })
})

describe('a phone whose storage fails', () => {
  /** Storage that throws for what this flow keeps (`write`: writes fail, as when it is full; `read`: reads fail too). */
  function breakStorage(how: 'write' | 'read') {
    const real = window.localStorage
    const ours = (key: string) => key.startsWith('mousse.share.')
    vi.stubGlobal('localStorage', {
      get length() { return real.length },
      key: (index: number) => real.key(index),
      getItem: (key: string) => {
        if (how === 'read' && ours(key)) throw new DOMException('unavailable', 'SecurityError')
        return real.getItem(key)
      },
      setItem: (key: string, value: string) => {
        if (ours(key)) throw new DOMException('full', 'QuotaExceededError')
        real.setItem(key, value)
      },
      removeItem: (key: string) => real.removeItem(key),
      clear: () => real.clear(),
    })
  }
  afterEach(() => vi.unstubAllGlobals())

  it.each(['write', 'read'] as const)('refuses the last person’s share Android reads again after a page made again (storage %s fails), and takes a fresh one', async (how) => {
    Object.assign(reportTiming, { timeoutMs: 40, firstRetryMs: 60_000, maxRetryMs: 60_000 })
    const { handOver, unmount } = open(HOME)
    await screen.findByText(TITLE)
    // The page started with storage that works; then it fails, so the report's flag is never kept.
    handoversFound()
    breakStorage(how)
    native.replies = ['lost']
    const reading = native.take('share-old', [{ kind: 'text', text: 'last person' }])
    await handOver()
    await settle()
    act(() => unmount())
    resetHandovers()
    resetShareHandovers()
    Object.assign(reportTiming, { timeoutMs: 1_000, firstRetryMs: 40, maxRetryMs: 40 })
    open(HOME)
    await screen.findByText(TITLE)
    act(() => native.publish(reading))
    act(() => native.received?.(reading))
    expect(await screen.findByText(refused)).toBeInTheDocument()
    expect(screen.queryByText('last person')).not.toBeInTheDocument()
    await waitFor(() => expect(native.generation).toBe(1))
    act(() => native.deliver('share-fresh', [{ kind: 'text', text: 'next person' }]))
    fireEvent.click(await within(await screen.findByRole('dialog', { name: 'Share to' })).findByText(TITLE))
    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue('next person'))
  })

  it('refuses it too when telling Android again fails at first, and takes a fresh one once a retry is answered', async () => {
    breakStorage('write')
    const reading = native.take('share-old', [{ kind: 'text', text: 'last person' }])
    native.replies = ['fail']
    open(HOME)
    await screen.findByText(TITLE)
    act(() => native.received?.(reading))
    expect(await screen.findByText(refused)).toBeInTheDocument()
    await waitFor(() => expect(native.generation).toBe(1))
    await settle()
    act(() => native.deliver('share-fresh', [{ kind: 'text', text: 'next person' }]))
    fireEvent.click(await within(await screen.findByRole('dialog', { name: 'Share to' })).findByText(TITLE))
    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue('next person'))
  })
})

describe('a share that waited, after the later one was cancelled', () => {
  it('does not come back', async () => {
    let answerFirst!: () => void
    let answerSecond!: () => void
    native.replies = [new Promise<void>((resolve) => { answerFirst = resolve }), new Promise<void>((resolve) => { answerSecond = resolve })]
    const { handOver } = open(HOME)
    await screen.findByText(TITLE)
    await handOver()
    await handOver('node-laptop')
    act(() => native.deliver('share-earlier', [{ kind: 'text', text: 'earlier share' }]))
    await act(async () => { answerSecond() })
    act(() => native.deliver('share-later', [{ kind: 'text', text: 'later share' }]))
    const sheet = await screen.findByRole('dialog', { name: 'Share to' })
    expect(within(sheet).getByText('later share')).toBeInTheDocument()
    fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Share to' })).not.toBeInTheDocument())
    await act(async () => { answerFirst() })
    await settle()
    expect(screen.queryByRole('dialog', { name: 'Share to' })).not.toBeInTheDocument()
    expect(screen.queryByText('earlier share')).not.toBeInTheDocument()
  })
})

describe('a page loaded again while Android holds the last person’s share', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('never offers a share taken for an earlier page, after storage failed only for a moment; a fresh one lands', async () => {
    Object.assign(reportTiming, { timeoutMs: 40, firstRetryMs: 60_000, maxRetryMs: 60_000 })
    const { handOver, unmount } = open(HOME)
    await screen.findByText(TITLE)
    handoversFound()
    // Storage fails just as the handover is found, so its flag is never kept, and the report never reaches Android.
    const real = window.localStorage
    vi.stubGlobal('localStorage', {
      get length() { return real.length },
      key: (index: number) => real.key(index),
      getItem: (key: string) => real.getItem(key),
      setItem: (key: string, value: string) => { if (key.startsWith('mousse.share.')) throw new DOMException('full', 'QuotaExceededError'); real.setItem(key, value) },
      removeItem: (key: string) => real.removeItem(key),
      clear: () => real.clear(),
    })
    native.replies = ['lost']
    const reading = native.take('share-old', [{ kind: 'text', text: 'last person' }])
    await handOver()
    await settle()
    // Storage works again by the time the page loads again; Android finishes reading the last person's share.
    vi.unstubAllGlobals()
    act(() => unmount())
    resetHandovers()
    resetShareHandovers()
    Object.assign(reportTiming, { timeoutMs: 1_000, firstRetryMs: 40, maxRetryMs: 40 })
    open(HOME)
    await screen.findByText(TITLE)
    act(() => native.publish(reading))
    await settle()
    expect(screen.queryByRole('dialog', { name: 'Share to' })).not.toBeInTheDocument()
    expect(screen.queryByText('last person')).not.toBeInTheDocument()
    act(() => native.deliver('share-fresh', [{ kind: 'text', text: 'next person' }]))
    fireEvent.click(await within(await screen.findByRole('dialog', { name: 'Share to' })).findByText(TITLE))
    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue('next person'))
  })

  it('still offers a share that opened the app, taken before its first page loaded', async () => {
    native.makeScreen(native.intent('share-cold', [{ kind: 'text', text: 'opened with this' }]), false)
    open(HOME)
    fireEvent.click(await within(await screen.findByRole('dialog', { name: 'Share to' })).findByText(TITLE))
    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue('opened with this'))
  })

  it('lets the same person’s unpicked share go when the screen is made again after its renderer died', async () => {
    const launch = native.intent('share-unpicked', [{ kind: 'text', text: 'not picked yet' }])
    native.makeScreen(launch, false)
    const { unmount } = open(HOME)
    await screen.findByRole('dialog', { name: 'Share to' })
    // The renderer dies: MainActivity makes the screen again, with the same intent and saved state.
    act(() => unmount())
    resetHandovers()
    resetShareHandovers()
    native.makeScreen(launch, true)
    open(HOME)
    await screen.findByText(TITLE)
    await settle()
    expect(screen.queryByRole('dialog', { name: 'Share to' })).not.toBeInTheDocument()
    expect(native.pending).toBeUndefined()
  })
})

describe('a page loaded again while Android tells the page before of a share', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('never tells the new page’s listener a share checked for the page before', async () => {
    Object.assign(reportTiming, { timeoutMs: 40, firstRetryMs: 60_000, maxRetryMs: 60_000 })
    const { handOver, unmount } = open(HOME)
    await screen.findByText(TITLE)
    handoversFound()
    const real = window.localStorage
    vi.stubGlobal('localStorage', {
      get length() { return real.length },
      key: (index: number) => real.key(index),
      getItem: (key: string) => real.getItem(key),
      setItem: (key: string, value: string) => { if (key.startsWith('mousse.share.')) throw new DOMException('full', 'QuotaExceededError'); real.setItem(key, value) },
      removeItem: (key: string) => real.removeItem(key),
      clear: () => real.clear(),
    })
    native.replies = ['lost']
    const reading = native.take('share-old', [{ kind: 'text', text: 'last person' }])
    await handOver()
    await settle()
    vi.unstubAllGlobals()
    // The read ends and the share is checked for this page; then the page loads again before it is told.
    let tellLater = () => undefined as void
    act(() => { tellLater = native.publishChecked(reading) })
    act(() => unmount())
    resetHandovers()
    resetShareHandovers()
    Object.assign(reportTiming, { timeoutMs: 1_000, firstRetryMs: 40, maxRetryMs: 40 })
    open(HOME)
    await screen.findByText(TITLE)
    act(() => tellLater())
    await settle()
    expect(screen.queryByRole('dialog', { name: 'Share to' })).not.toBeInTheDocument()
    expect(screen.queryByText('last person')).not.toBeInTheDocument()
  })
})
