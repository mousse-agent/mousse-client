import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { installMatchMedia, renderApp } from './helpers'
import type { PendingShare, SharedFile } from '../../src/ui/lib/sharedItems'
import { isShownRoute } from '../../src/ui/share/ShareTarget'
import { FakeSession } from '../../src/ui/dev/fakeConnection'

const native = vi.hoisted(() => ({
  pending: undefined as PendingShare | undefined,
  cleared: [] as string[],
  broken: new Set<string>(),
  reads: [] as string[],
  slow: false,
  waiting: [] as Array<() => void>,
  release() { for (const go of this.waiting.splice(0)) go() },
  releaseOne() { this.waiting.shift()?.() },
  reading: 0,
  mostAtOnce: 0,
  budgets: {} as Record<string, number | undefined>,
  overBudget: new Set<string>(),
  holdPictures: false,
  bytes: {} as Record<string, Uint8Array>,
  pictureWaits: [] as Array<() => void>
}))

vi.mock('../../src/ui/lib/images', async (original) => {
  const real = await original<typeof import('../../src/ui/lib/images')>()
  return {
    ...real,
    readImage: async (file: File) => {
      if (native.holdPictures) await new Promise<void>((resolve) => native.pictureWaits.push(resolve))
      return real.readImage(file)
    }
  }
})

vi.mock('../../src/ui/lib/sharedItems', async (original) => {
  const real = await original<typeof import('../../src/ui/lib/sharedItems')>()
  return {
    ...real,
    pendingShare: async () => native.pending,
    onShareReceived: () => () => undefined,
    clearShare: async (id: string) => { native.cleared.push(id); native.pending = undefined },
    loadSharedFile: async (item: SharedFile, options: { maxBytes?: number } = {}) => {
      native.reads.push(item.name)
      native.budgets[item.name] = options.maxBytes
      native.reading += 1
      native.mostAtOnce = Math.max(native.mostAtOnce, native.reading)
      try {
        await new Promise<void>((resolve) => { if (native.slow) native.waiting.push(resolve); else setTimeout(resolve, 5) })
        if (native.broken.has(item.name)) throw new real.SharedFileError('space', item.name)
        if (native.overBudget.has(item.name)) throw new real.SharedFileError('limit', item.name, (options.maxBytes ?? 0) + 1)
        const bytes = native.bytes[item.name] ?? new Uint8Array(Math.max(1, item.size))
        const type = real.exactType(item, null, undefined, bytes)
        if (type === undefined) throw new real.SharedFileError('unreadable', item.name)
        return new File([bytes as BlobPart], item.name, { type })
      } finally {
        native.reading -= 1
      }
    }
  }
})

const { setSendModeWhileReplying } = await import('../../src/ui/lib/composerPrefs')
const { recentDestinations, resetRecentDestinations } = await import('../../src/ui/share/shareShortcuts')
const { appendSharedText, handToComposer, loadSharedFile: _mocked, parseShare, sharedLoadNote, shareSubtitle } = await import('../../src/ui/lib/sharedItems')
const realItems = await vi.importActual<typeof import('../../src/ui/lib/sharedItems')>('../../src/ui/lib/sharedItems')
void _mocked

const photo: SharedFile = { kind: 'file', uri: 'content://media/1', name: 'beach.jpg', mimeType: 'image/jpeg', size: 2048 }
const video: SharedFile = { kind: 'file', uri: 'content://media/2', name: 'trip.mp4', mimeType: 'video/mp4', size: 4096 }
const doc: SharedFile = { kind: 'file', uri: 'content://docs/3', name: 'notes.pdf', mimeType: 'application/pdf', size: 1024 }

beforeEach(() => {
  installMatchMedia()
  native.pending = undefined
  native.cleared = []
  native.broken.clear()
  native.reads = []
  native.reading = 0
  native.mostAtOnce = 0
  native.slow = false
  native.waiting = []
  native.budgets = {}
  native.overBudget.clear()
  native.holdPictures = false
  native.pictureWaits = []
  native.bytes = {}
})

/** A shared file's tile once it is in the composer (not while it is getting ready, which has a Remove of its own). */
async function attached(remove: string): Promise<HTMLElement> {
  return await waitFor(() => {
    expect(screen.queryByRole('status', { name: /Getting it ready/ })).not.toBeInTheDocument()
    return screen.getByRole('button', { name: remove })
  }, { timeout: 4000 })
}

/** Capacitor's conversion on Android: the content URI's authority and path under the content prefix. */
const capacitorConvert = (uri: string) => `https://localhost/_capacitor_content_${uri.replace(/^content:\//, '')}`
afterEach(() => localStorage.clear())

describe('shared items', () => {
  it('reads the plugin’s share, keeping text and files and dropping what is not usable', () => {
    expect(parseShare({})).toBeUndefined()
    expect(parseShare({ id: 's1', items: [{ kind: 'text', text: '  ' }] })).toBeUndefined()
    expect(parseShare({ id: 's1', items: [{ kind: 'text', text: ' Look \n' }, { kind: 'file', uri: 'content://a/1', name: '', size: 'x' }, { kind: 'other' }] })).toEqual({
      id: 's1',
      items: [{ kind: 'text', text: 'Look' }, { kind: 'file', uri: 'content://a/1', name: 'file', mimeType: '', size: -1 }]
    })
  })

  it('never takes a file that is not another app’s content URI, so the app’s own files can’t be shared out', () => {
    expect(parseShare({ id: 's2', items: [
      { kind: 'file', uri: 'file:///data/data/com.ryspa.mousse/files/keys.json', name: 'keys.json', size: 10 },
      { kind: 'file', uri: 'https://localhost/_capacitor_file_/data/x', name: 'x', size: 1 },
    ] })).toBeUndefined()
    expect(parseShare({ id: 's3', items: [{ kind: 'file', uri: 'content://media/external/1', name: 'a.jpg', mimeType: 'image/jpeg', size: 3 }] })?.items).toHaveLength(1)
  })

  it('says how many items, or a lone text’s first line', () => {
    expect(shareSubtitle({ id: 'a', items: [photo, video] })).toBe('2 items')
    expect(shareSubtitle({ id: 'a', items: [photo] })).toBe('1 item')
    expect(shareSubtitle({ id: 'a', items: [{ kind: 'text', text: '\nhttps://example.com/a\nmore' }] })).toBe('https://example.com/a')
  })

  it('adds shared words after the box’s own, on their own paragraph', () => {
    expect(appendSharedText('', 'link')).toBe('link')
    expect(appendSharedText('Look at this  \n', 'link')).toBe('Look at this\n\nlink')
  })

  it('reads a shared file in pieces into one File of its name and type', async () => {
    const bytes = new Uint8Array(20 * 1024 * 1024).fill(7)
    const body = new ReadableStream<Uint8Array<ArrayBuffer>>({
      start(controller) {
        for (let at = 0; at < bytes.length; at += 3 * 1024 * 1024) controller.enqueue(bytes.slice(at, at + 3 * 1024 * 1024))
        controller.close()
      }
    })
    const seen: number[] = []
    const file = await realItems.loadSharedFile({ ...video, size: bytes.length }, { convert: capacitorConvert, fetcher: async () => ({ ok: true, body, blob: async () => new Blob() }), onProgress: (read) => seen.push(read) })
    expect(seen.at(-1)).toBe(bytes.length)
    expect(realItems.readyingText(seen[2]!, bytes.length)).toBe('Getting it ready… 45%')
    expect(file).toBeInstanceOf(File)
    expect(file.name).toBe('trip.mp4')
    expect(file.type).toBe('video/mp4')
    expect(file.size).toBe(bytes.length)
  })

  it('fails a file that is not readable or comes short, with a calm note', async () => {
    await expect(realItems.loadSharedFile(video, { convert: capacitorConvert, fetcher: async () => ({ ok: false, body: null, blob: async () => new Blob() }) })).rejects.toMatchObject({ reason: 'unreadable' })
    await expect(realItems.loadSharedFile(video, { convert: capacitorConvert, fetcher: async () => ({ ok: true, body: null, blob: async () => new Blob([new Uint8Array(10)]) }) })).rejects.toMatchObject({ reason: 'space' })
    expect(sharedLoadNote([{ name: 'clip.mp4', reason: 'space' }])).toBe('clip.mp4 couldn’t be added: your phone is short of space to get it ready. Free some space, or attach it from Files.')
    expect(sharedLoadNote([{ name: 'a', reason: 'unreadable' }, { name: 'b', reason: 'unreadable' }])).toBe('2 shared files couldn’t be added: Mousse couldn’t read them. Share them again, or attach them from Files.')
  })
})

describe('reading a shared file safely', () => {
  it('reads only the URI’s own path under the content prefix', () => {
    expect(realItems.sharedReadUrl('content://media/external/video/media/18', capacitorConvert)).toBe('https://localhost/_capacitor_content_/media/external/video/media/18')
    // Other apps' URIs carry encoded slashes: Google Photos and documents must still be read.
    const photos = 'content://com.google.android.apps.photos.contentprovider/-1/1/content%3A%2F%2Fmedia%2Fexternal%2Fimages%2Fmedia%2F1234/ORIGINAL/NONE/image%2Fjpeg/987654'
    expect(realItems.sharedReadUrl(photos, capacitorConvert)).toBe(`https://localhost/_capacitor_content_/${photos.slice('content://'.length)}`)
    const doc = 'content://com.android.externalstorage.documents/document/primary%3ADownload%2Fclip.mp4'
    expect(realItems.sharedReadUrl(doc, capacitorConvert)).toBe(`https://localhost/_capacitor_content_/${doc.slice('content://'.length)}`)
    for (const uri of [
      'content://x/../../_capacitor_file_/data/data/com.ryspa.mousse/files/keys',
      'content://x/a/../b',
      'content://x/./b',
      'content://x/%2e%2e/%2e%2e/_capacitor_file_/data',
      'content://x/%2E%2E/secret',
      'content://x/.%2e/_capacitor_file_/data',
      'content://x/%2e./_capacitor_file_/data',
      'content://x/a\\..\\b',
      'content://../_capacitor_file_/data',
      'file:///data/data/com.ryspa.mousse/files/keys'
    ]) expect(realItems.sharedReadUrl(uri, capacitorConvert), uri).toBeUndefined()
    // A converter that lands anywhere else is refused too.
    expect(realItems.sharedReadUrl('content://x/a', () => 'https://localhost/_capacitor_file_/x/a')).toBeUndefined()
  })

  it('never fetches a refused URI', async () => {
    const fetcher = vi.fn()
    await expect(realItems.loadSharedFile({ ...video, uri: 'content://x/../../_capacitor_file_/data' }, { convert: capacitorConvert, fetcher })).rejects.toMatchObject({ reason: 'unreadable' })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('stops at once when stopped: before the fetch, and mid-stream with the reader let go', async () => {
    const early = new AbortController()
    early.abort()
    const fetcher = vi.fn()
    await expect(realItems.loadSharedFile(video, { convert: capacitorConvert, fetcher, signal: early.signal })).rejects.toMatchObject({ name: 'AbortError' })
    expect(fetcher).not.toHaveBeenCalled()

    const stop = new AbortController()
    let cancelled = false
    const body = new ReadableStream<Uint8Array<ArrayBuffer>>({
      pull(controller) {
        controller.enqueue(new Uint8Array(1024))
        stop.abort()
      },
      cancel() { cancelled = true }
    })
    let passed: AbortSignal | undefined
    await expect(realItems.loadSharedFile(video, { convert: capacitorConvert, signal: stop.signal, fetcher: async (_url, init) => { passed = init?.signal; return { ok: true, body, blob: async () => new Blob() } } })).rejects.toMatchObject({ name: 'AbortError' })
    expect(passed).toBe(stop.signal)
    expect(cancelled).toBe(true)

    const late = new AbortController()
    const whole = realItems.loadSharedFile(video, { convert: capacitorConvert, signal: late.signal, fetcher: async () => ({ ok: true, body: null, blob: () => new Promise<Blob>(() => undefined) }) })
    late.abort()
    await expect(whole).rejects.toMatchObject({ name: 'AbortError' })
  })
})

describe('a byte budget', () => {
  it('stops reading a file of unknown size once past the budget, keeping nothing', async () => {
    let cancelled = false
    let sent = 0
    const body = new ReadableStream<Uint8Array<ArrayBuffer>>({
      pull(controller) { sent += 1; controller.enqueue(new Uint8Array(1024 * 1024)) },
      cancel() { cancelled = true }
    })
    await expect(realItems.loadSharedFile({ ...video, size: -1 }, { convert: capacitorConvert, maxBytes: 3 * 1024 * 1024 + 1, fetcher: async () => ({ ok: true, body, blob: async () => new Blob() }) }))
      .rejects.toMatchObject({ reason: 'limit', read: 4 * 1024 * 1024 })
    expect(cancelled).toBe(true)
    expect(sent).toBeLessThan(8)
    // A known size over the budget is not read at all.
    const fetcher = vi.fn()
    await expect(realItems.loadSharedFile({ ...video, size: 10 }, { convert: capacitorConvert, maxBytes: 5, fetcher })).rejects.toMatchObject({ reason: 'limit' })
    expect(fetcher).not.toHaveBeenCalled()
  })
})

describe('the hand-off', () => {
  afterEach(() => vi.useRealTimers())

  it('waits for the chat (a saved thread may still be connecting) and only on expiry says to share again', () => {
    vi.useFakeTimers()
    const expired = vi.fn()
    realItems.handToComposer('nobody', [doc], expired)
    vi.advanceTimersByTime(60_000)
    expect(expired).not.toHaveBeenCalled()
    vi.advanceTimersByTime(realItems.HANDOFF_TTL_MS - 60_000)
    expect(expired).toHaveBeenCalledTimes(1)
    expect(realItems.takeHandoff('nobody')).toBeUndefined()
    const taken = vi.fn()
    realItems.handToComposer('somebody', [doc], taken)
    expect(realItems.takeHandoff('somebody')?.files).toEqual([doc])
    vi.advanceTimersByTime(realItems.HANDOFF_TTL_MS)
    expect(taken).not.toHaveBeenCalled()
  })

  it('is dropped once it is two minutes old', () => {
    vi.useFakeTimers()
    realItems.handToComposer('later', [doc])
    vi.advanceTimersByTime(realItems.HANDOFF_TTL_MS)
    expect(realItems.takeHandoff('later')).toBeUndefined()
    realItems.handToComposer('soon', [doc])
    expect(realItems.takeHandoff('soon')?.files).toEqual([doc])
  })
})

describe('Share to', () => {
  async function openPicker(share: PendingShare) {
    native.pending = share
    renderApp({ signedIn: true })
    return await screen.findByRole('dialog', { name: 'Share to' })
  }

  it('lists recent threads and bot chats, newest first, with their computer', async () => {
    const sheet = await openPicker({ id: 'share-1', items: [photo, video] })
    expect(within(sheet).getByText('2 items')).toBeInTheDocument()
    const rows = await within(sheet).findAllByRole('listitem')
    const names = rows.map((row) => row.querySelector('.m-chat-row__name')?.textContent)
    expect(names).toContain('Phone app redesign')
    expect(names).toContain('Pip')
    // Archived threads are not offered.
    expect(names).not.toContain('Swap lucide for Hugeicons')
    expect(names.indexOf('Phone app redesign')).toBeLessThan(names.indexOf('Fetch extra Kokoro voices on first use'))
    expect(within(sheet).getAllByText('Studio Mac').length).toBeGreaterThan(0)
    expect(within(sheet).getAllByText('Bot · Studio Mac').length).toBeGreaterThan(0)
  })

  it('filters by title or bot name', async () => {
    const sheet = await openPicker({ id: 'share-2', items: [{ kind: 'text', text: 'https://example.com' }] })
    expect(within(sheet).getByText('https://example.com')).toBeInTheDocument()
    await within(sheet).findAllByRole('listitem')
    fireEvent.change(within(sheet).getByRole('searchbox'), { target: { value: 'kokoro' } })
    expect(within(sheet).getAllByRole('listitem').map((row) => row.querySelector('.m-chat-row__name')?.textContent)).toEqual(['Fetch extra Kokoro voices on first use'])
    fireEvent.change(within(sheet).getByRole('searchbox'), { target: { value: 'pip' } })
    expect(within(sheet).getByText('Pip')).toBeInTheDocument()
    fireEvent.change(within(sheet).getByRole('searchbox'), { target: { value: 'zzzz' } })
    expect(within(sheet).getByText('Nothing matches.')).toBeInTheDocument()
  })

  it('Cancel forgets the share', async () => {
    const sheet = await openPicker({ id: 'share-3', items: [photo] })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(native.cleared).toEqual(['share-3']))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Share to' })).not.toBeInTheDocument())
  })

  it('puts the files and text into the picked thread’s composer', async () => {
    const sheet = await openPicker({ id: 'share-4', items: [{ kind: 'text', text: 'Have a look' }, video, doc] })
    fireEvent.click(await within(sheet).findByText('Fetch extra Kokoro voices on first use'))
    const box = await screen.findByLabelText('Message')
    await waitFor(() => expect(box).toHaveValue('Have a look'))
    expect(await attached('Remove trip.mp4')).toBeInTheDocument()
    expect(await attached('Remove notes.pdf')).toBeInTheDocument()
    expect(native.cleared).toEqual(['share-4'])
  })

  it('reads a picture the share gave no type for into a pictures-only chat', async () => {
    const sheet = await openPicker({ id: 'share-6', items: [{ ...photo, name: 'shot.png', mimeType: '' }, { ...doc, mimeType: '' }] })
    fireEvent.click(await within(sheet).findByText('Pip'))
    expect(await attached('Remove shot.png')).toBeInTheDocument()
  })

  it('puts a photo into the picked bot chat’s composer, and says calmly which file could not be read', async () => {
    native.broken.add('broken.mov')
    const sheet = await openPicker({ id: 'share-5', items: [photo, { ...video, name: 'broken.mov', uri: 'content://media/9' }] })
    fireEvent.click(await within(sheet).findByText('Pip'))
    expect(await attached('Remove beach.jpg')).toBeInTheDocument()
    expect(await screen.findByText(/broken\.mov couldn’t be added: your phone is short of space/)).toBeInTheDocument()
  })
})

describe('a share through a direct-share shortcut', () => {
  const saved = [
    { id: 's00000000000000a1', destination: { kind: 'thread', nodeId: 'node-studio', threadId: 't-redesign' }, name: 'Phone app redesign', at: 3 },
    { id: 's00000000000000a2', destination: { kind: 'bot', nodeId: 'node-studio', botId: 'bot-inbox' }, name: 'Pip', at: 2 },
    { id: 's00000000000000a3', destination: { kind: 'thread', nodeId: 'node-studio', threadId: 't-icons' }, name: 'Swap lucide for Hugeicons', at: 1 }
  ]
  beforeEach(() => {
    localStorage.setItem('mousse.shareShortcuts.v1', JSON.stringify(saved))
    resetRecentDestinations()
  })
  afterEach(() => resetRecentDestinations())

  it('opens that thread’s composer with the items in it, unsent, and no picker', async () => {
    native.pending = { id: 'share-s1', items: [{ kind: 'text', text: 'Have a look' }, doc], shortcutId: 's00000000000000a1' }
    renderApp({ signedIn: true })
    const box = await screen.findByLabelText('Message')
    await waitFor(() => expect(box).toHaveValue('Have a look'))
    expect(await attached('Remove notes.pdf')).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: 'Share to' })).not.toBeInTheDocument()
    expect(native.cleared).toEqual(['share-s1'])
  })

  it('opens that bot chat’s composer', async () => {
    native.pending = { id: 'share-s2', items: [photo], shortcutId: 's00000000000000a2' }
    renderApp({ signedIn: true })
    expect(await attached('Remove beach.jpg')).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: 'Share to' })).not.toBeInTheDocument()
  })

  it('a send from this phone puts its thread first, named from the lists', async () => {
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'thread', nodeId: 'node-studio', threadId: 't-voices' }] })
    const box = await screen.findByLabelText('Message')
    fireEvent.change(box, { target: { value: 'Hello' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(recentDestinations()[0]).toMatchObject({ destination: { kind: 'thread', nodeId: 'node-studio', threadId: 't-voices' }, name: 'Fetch extra Kokoro voices on first use' }))
    expect(JSON.stringify(recentDestinations())).not.toContain('Hello')
  })

  it('a steer into a running reply puts its thread first too, once', async () => {
    setSendModeWhileReplying('steer')
    try {
      renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'thread', nodeId: 'node-studio', threadId: 't-showcase-live' }] })
      const box = await screen.findByLabelText('Message')
      await waitFor(() => expect(box).toHaveAttribute('placeholder', 'Steer the reply'))
      fireEvent.change(box, { target: { value: 'Use the smaller one' } })
      fireEvent.click(await screen.findByRole('button', { name: 'Steer message' }))
      await waitFor(() => expect(recentDestinations().map((e) => e.destination)).toContainEqual({ kind: 'thread', nodeId: 'node-studio', threadId: 't-showcase-live' }))
      expect(recentDestinations().filter((entry) => entry.destination.kind === 'thread' && entry.destination.threadId === 't-showcase-live')).toHaveLength(1)
    } finally {
      setSendModeWhileReplying('queue')
    }
  })

  it('a steer that fails does not count', async () => {
    setSendModeWhileReplying('steer')
    const { FakeSession } = await import('../../src/ui/dev/fakeConnection')
    const steer = vi.spyOn(FakeSession.prototype, 'steer').mockRejectedValue(new Error('The computer could not take it.'))
    try {
      renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'thread', nodeId: 'node-studio', threadId: 't-showcase-live' }] })
      const box = await screen.findByLabelText('Message')
      await waitFor(() => expect(box).toHaveAttribute('placeholder', 'Steer the reply'))
      fireEvent.change(box, { target: { value: 'Use the smaller one' } })
      fireEvent.click(await screen.findByRole('button', { name: 'Steer message' }))
      await waitFor(() => expect(steer).toHaveBeenCalled())
      expect(await screen.findByText(/could not take it/)).toBeInTheDocument()
      expect(recentDestinations().map((entry) => entry.destination)).not.toContainEqual({ kind: 'thread', nodeId: 'node-studio', threadId: 't-showcase-live' })
    } finally {
      steer.mockRestore()
      setSendModeWhileReplying('queue')
    }
  })

  it('keeps a missing computer’s destinations while the computer list is partial', async () => {
    const { FakeMousseConnection } = await import('../../src/ui/dev/fakeConnection')
    const proto = FakeMousseConnection.prototype as { computersComplete?: () => boolean }
    localStorage.setItem('mousse.shareShortcuts.v1', JSON.stringify([...saved, { id: 's00000000000000b1', destination: { kind: 'thread', nodeId: 'node-legacy', threadId: 't-1' }, name: 'Laptop work', at: 4 }]))
    resetRecentDestinations()
    proto.computersComplete = () => false
    try {
      renderApp({ signedIn: true })
      // The archived thread still goes: its computer listed it as archived.
      await waitFor(() => expect(recentDestinations().map((entry) => entry.id)).not.toContain('s00000000000000a3'))
      expect(recentDestinations().map((entry) => entry.id)).toContain('s00000000000000b1')
    } finally {
      delete proto.computersComplete
    }
  })

  it('drops a missing computer’s destinations once the computer list is whole', async () => {
    localStorage.setItem('mousse.shareShortcuts.v1', JSON.stringify([...saved, { id: 's00000000000000b1', destination: { kind: 'thread', nodeId: 'node-legacy', threadId: 't-1' }, name: 'Laptop work', at: 4 }]))
    resetRecentDestinations()
    renderApp({ signedIn: true })
    await waitFor(() => expect(recentDestinations().map((entry) => entry.id)).not.toContain('s00000000000000b1'))
  })

  it('shows the picker for an id it does not know', async () => {
    native.pending = { id: 'share-s3', items: [photo], shortcutId: 's00000000000000ff' }
    renderApp({ signedIn: true })
    const sheet = await screen.findByRole('dialog', { name: 'Share to' })
    expect(await within(sheet).findByText('Phone app redesign')).toBeInTheDocument()
    expect(native.cleared).toEqual([])
  })

  it('shows the picker for an archived thread, and forgets it', async () => {
    native.pending = { id: 'share-s4', items: [photo], shortcutId: 's00000000000000a3' }
    renderApp({ signedIn: true })
    expect(await screen.findByRole('dialog', { name: 'Share to' })).toBeInTheDocument()
    await waitFor(() => expect(recentDestinations().map((entry) => entry.id)).not.toContain('s00000000000000a3'))
  })
})

describe('a chat already open', () => {
  it('is not opened again unless a panel covers its composer', () => {
    const route = { name: 'thread' as const, nodeId: 'n', threadId: 't' }
    expect(isShownRoute(route, route)).toBe(true)
    expect(isShownRoute({ ...route, panel: 'files' } as never, route)).toBe(false)
    expect(isShownRoute(route, { ...route, threadId: 'u' })).toBe(false)
    expect(isShownRoute({ name: 'bot', nodeId: 'n', botId: 'b' }, { name: 'bot', nodeId: 'n', botId: 'b' })).toBe(true)
    expect(isShownRoute({ name: 'bot', nodeId: 'n', botId: 'b' }, { name: 'bot', nodeId: 'm', botId: 'b' })).toBe(false)
  })
})

describe('a composer already open', () => {
  it('holds Send while shared files get ready; a text-only share can go at once', async () => {
    native.slow = true
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'thread', nodeId: 'node-studio', threadId: 't-voices' }] })
    const box = await screen.findByLabelText('Message')
    act(() => handToComposer('node-studio.t-voices', [{ kind: 'text', text: 'Look' }, doc]))
    await waitFor(() => expect(box).toHaveValue('Look'))
    expect(await screen.findByRole('status', { name: /notes\.pdf: Getting it ready/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(box).toHaveValue('Look')
    act(() => native.release())
    expect(await attached('Remove notes.pdf')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled())
    native.slow = false
    act(() => handToComposer('node-studio.t-voices', [{ kind: 'text', text: 'and more' }]))
    await waitFor(() => expect(box).toHaveValue('Look\n\nand more'))
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled()
  })

  it('keeps removed tiles removed: a queued one is never read, a read one is never attached', async () => {
    native.slow = true
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'thread', nodeId: 'node-studio', threadId: 't-voices' }] })
    await screen.findByLabelText('Message')
    const first = { ...doc, name: 'first.pdf', uri: 'content://docs/11' }
    const second = { ...doc, name: 'second.pdf', uri: 'content://docs/12' }
    const third = { ...doc, name: 'third.pdf', uri: 'content://docs/13' }
    act(() => handToComposer('node-studio.t-voices', [first, second, third]))
    await waitFor(() => expect(native.reads).toEqual(['first.pdf']))
    act(() => native.releaseOne())
    await waitFor(() => expect(native.reads).toEqual(['first.pdf', 'second.pdf']))
    // first.pdf is read and waits for the batch; third.pdf has not been read yet.
    const tile = (name: string) => screen.getByRole('status', { name: new RegExp(`^${name.replace('.', '\\.')}: Getting it ready`) })
    fireEvent.click(within(tile('first.pdf')).getByRole('button', { name: 'Remove first.pdf' }))
    fireEvent.click(within(tile('third.pdf')).getByRole('button', { name: 'Remove third.pdf' }))
    act(() => native.releaseOne())
    expect(await attached('Remove second.pdf')).toBeInTheDocument()
    expect(native.reads).toEqual(['first.pdf', 'second.pdf'])
    expect(screen.queryByRole('button', { name: 'Remove first.pdf' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Remove third.pdf' })).not.toBeInTheDocument()
  })

  it('says in one note what was over the limit and what could not be read, and keeps the rest', async () => {
    native.broken.add('broken.pdf')
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'thread', nodeId: 'node-studio', threadId: 't-voices' }] })
    await screen.findByLabelText('Message')
    const huge = { ...video, name: 'huge.mp4', uri: 'content://media/7', size: 500 * 1024 * 1024 }
    act(() => handToComposer('node-studio.t-voices', [huge, doc, { ...doc, name: 'broken.pdf', uri: 'content://docs/9' }]))
    expect(await attached('Remove notes.pdf')).toBeInTheDocument()
    const note = await screen.findByText(/huge\.mp4 wasn’t added\./)
    expect(note.closest('p')?.textContent).toMatch(/broken\.pdf couldn’t be added/)
  })

  it('never reads a file over the limits, reads the rest one at a time, and keeps the limit note', async () => {
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'thread', nodeId: 'node-studio', threadId: 't-voices' }] })
    await screen.findByLabelText('Message')
    const huge = { ...video, name: 'huge.mp4', uri: 'content://media/7', size: 500 * 1024 * 1024 }
    const second = { ...doc, name: 'second.pdf', uri: 'content://docs/8' }
    act(() => handToComposer('node-studio.t-voices', [huge, doc, second]))
    expect(await attached('Remove notes.pdf')).toBeInTheDocument()
    expect(await attached('Remove second.pdf')).toBeInTheDocument()
    expect(native.reads).toEqual(['notes.pdf', 'second.pdf'])
    expect(native.mostAtOnce).toBe(1)
    expect(screen.queryByRole('button', { name: 'Remove huge.mp4' })).not.toBeInTheDocument()
    expect(await screen.findByText(/huge\.mp4 wasn’t added\./)).toBeInTheDocument()
  })

  it('lets a removed file’s room go to the files read after it', async () => {
    native.slow = true
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'thread', nodeId: 'node-studio', threadId: 't-voices' }] })
    await screen.findByLabelText('Message')
    const mb = 1024 * 1024
    const first = { ...doc, name: 'first.pdf', uri: 'content://docs/21', size: 6 * mb }
    const second = { ...doc, name: 'second.pdf', uri: 'content://docs/22', size: 2 * mb }
    const third = { ...doc, name: 'third.pdf', uri: 'content://docs/23', size: 1 * mb }
    act(() => handToComposer('node-studio.t-voices', [first, second, third]))
    await waitFor(() => expect(native.reads).toEqual(['first.pdf']))
    act(() => native.releaseOne())
    await waitFor(() => expect(native.reads).toEqual(['first.pdf', 'second.pdf']))
    const full = native.budgets['first.pdf']!
    expect(native.budgets['second.pdf']).toBe(full - first.size)
    fireEvent.click(within(screen.getByRole('status', { name: /^first\.pdf: Getting it ready/ })).getByRole('button', { name: 'Remove first.pdf' }))
    act(() => native.releaseOne())
    await waitFor(() => expect(native.reads).toEqual(['first.pdf', 'second.pdf', 'third.pdf']))
    expect(native.budgets['third.pdf']).toBe(full - second.size)
    act(() => native.release())
    expect(await attached('Remove third.pdf')).toBeInTheDocument()
  })

  it('says why a file of unknown size went over, counting the files read before it', async () => {
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'thread', nodeId: 'node-studio', threadId: 't-voices' }] })
    await screen.findByLabelText('Message')
    const big = { ...doc, name: 'big.pdf', uri: 'content://docs/31', size: 12 * 1024 * 1024 }
    const stream = { ...video, name: 'stream.mp4', uri: 'content://media/32', size: -1 }
    native.overBudget.add('stream.mp4')
    act(() => handToComposer('node-studio.t-voices', [big, stream]))
    expect(await attached('Remove big.pdf')).toBeInTheDocument()
    expect(await screen.findByText(/stream\.mp4 wasn’t added\./)).toBeInTheDocument()
  })

  it('still explains a refusal when a file its budget counted is removed during its read', async () => {
    native.slow = true
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'thread', nodeId: 'node-studio', threadId: 't-voices' }] })
    await screen.findByLabelText('Message')
    const big = { ...doc, name: 'big.pdf', uri: 'content://docs/41', size: 12 * 1024 * 1024 }
    const stream = { ...video, name: 'stream.mp4', uri: 'content://media/42', size: -1 }
    native.overBudget.add('stream.mp4')
    act(() => handToComposer('node-studio.t-voices', [big, stream]))
    await waitFor(() => expect(native.reads).toEqual(['big.pdf']))
    act(() => native.releaseOne())
    await waitFor(() => expect(native.reads).toEqual(['big.pdf', 'stream.mp4']))
    fireEvent.click(within(screen.getByRole('status', { name: /^big\.pdf: Getting it ready/ })).getByRole('button', { name: 'Remove big.pdf' }))
    act(() => native.release())
    expect(await screen.findByText(/stream\.mp4 wasn’t added\./)).toBeInTheDocument()
  })

  it('keeps an unfinished share for its own chat when the composer goes away, and goes on when it comes back', async () => {
    native.slow = true
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'thread', nodeId: 'node-studio', threadId: 't-voices' }] })
    await screen.findByLabelText('Message')
    const first = { ...doc, name: 'first.pdf', uri: 'content://docs/51' }
    const second = { ...doc, name: 'second.pdf', uri: 'content://docs/52' }
    act(() => handToComposer('node-studio.t-voices', [first, second]))
    await waitFor(() => expect(native.reads).toEqual(['first.pdf']))
    act(() => native.releaseOne())
    await waitFor(() => expect(native.reads).toEqual(['first.pdf', 'second.pdf']))
    // Mid-read: the chat closes, so its composer goes away.
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    await waitFor(() => expect(screen.queryByLabelText('Message')).not.toBeInTheDocument())
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)) })
    native.slow = false
    act(() => native.release())
    // Nothing for the same thread id on another computer.
    expect(realItems.takeHandoff('node-laptop.t-voices')).toBeUndefined()
    fireEvent.click(await screen.findByText('Fetch extra Kokoro voices on first use'))
    expect(await attached('Remove first.pdf')).toBeInTheDocument()
    expect(await attached('Remove second.pdf')).toBeInTheDocument()
  })

  it('hands back a picture still being prepared when the chat closes, and adds it once when it opens again', async () => {
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'thread', nodeId: 'node-studio', threadId: 't-voices' }] })
    await screen.findByLabelText('Message')
    native.holdPictures = true
    act(() => handToComposer('node-studio.t-voices', [photo]))
    await waitFor(() => expect(native.pictureWaits).toHaveLength(1))
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    await waitFor(() => expect(screen.queryByLabelText('Message')).not.toBeInTheDocument())
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)) })
    // The left composer's preparation ends: it adds nothing.
    native.holdPictures = false
    await act(async () => { for (const go of native.pictureWaits.splice(0)) go(); await new Promise((resolve) => setTimeout(resolve, 10)) })
    fireEvent.click(await screen.findByText('Fetch extra Kokoro voices on first use'))
    expect(await attached('Remove beach.jpg')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Remove beach.jpg' })).toHaveLength(1)
  })

  it('takes a share handed to it at once', async () => {
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'thread', nodeId: 'node-studio', threadId: 't-voices' }] })
    const box = await screen.findByLabelText('Message')
    act(() => handToComposer('node-studio.t-voices', [{ kind: 'text', text: 'https://example.com/x' }, doc]))
    await waitFor(() => expect(box).toHaveValue('https://example.com/x'))
    expect(await attached('Remove notes.pdf')).toBeInTheDocument()
  })
})

describe('the thread composer’s key', () => {
  it('names the computer too, so a read still going never lands in another computer’s thread of the same id', async () => {
    const { threadComposerKey } = await import('../../src/ui/screens/ThreadView')
    expect(threadComposerKey('node-a', 't-1')).not.toBe(threadComposerKey('node-b', 't-1'))
  })
})

describe('a shared file’s type', () => {
  it('is told when read for a picture whose lookup did not finish, and a picture of unknown type is not sent', async () => {
    const body = () => new ReadableStream<Uint8Array<ArrayBuffer>>({ start(c) { c.enqueue(new Uint8Array([1, 2, 3])); c.close() } })
    const late = { ...photo, mimeType: 'image/*', size: -1 }
    const fromHeader = await realItems.loadSharedFile({ ...late, name: 'shot' }, { convert: capacitorConvert, fetcher: async () => ({ ok: true, body: body(), blob: async () => new Blob(), headers: new Headers({ 'content-type': 'image/png' }) }) })
    expect(fromHeader.type).toBe('image/png')
    const fromName = await realItems.loadSharedFile({ ...late, name: 'beach.webp' }, { convert: capacitorConvert, fetcher: async () => ({ ok: true, body: body(), blob: async () => new Blob() }) })
    expect(fromName.type).toBe('image/webp')
    await expect(realItems.loadSharedFile({ ...late, name: 'shot' }, { convert: capacitorConvert, fetcher: async () => ({ ok: true, body: body(), blob: async () => new Blob() }) }))
      .rejects.toMatchObject({ reason: 'unreadable' })
    expect(realItems.exactType({ ...doc, mimeType: '*/*' }, 'application/pdf')).toBe('application/pdf')
    // The intent's exact type, kept over a wildcard clip type: an extensionless picture with no header still loads.
    const exact = await realItems.loadSharedFile({ ...late, name: 'shot', mimeType: 'image/jpeg' }, { convert: capacitorConvert, fetcher: async () => ({ ok: true, body: body(), blob: async () => new Blob() }) })
    expect(exact.type).toBe('image/jpeg')
    expect(realItems.exactType({ ...photo, name: 'shot.png', mimeType: '' })).toBe('image/png')
  })
})

describe('a pictures-only chat', () => {
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])
  const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46])
  const picturesOnly = () => vi.spyOn(FakeSession.prototype, 'threadFiles').mockResolvedValue({ files: false, videos: false, maxFiles: 10, maxBytes: 18 * 1024 * 1024 })
  afterEach(() => vi.restoreAllMocks())

  async function open() {
    picturesOnly()
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'thread', nodeId: 'node-studio', threadId: 't-voices' }] })
    await screen.findByLabelText('Message')
  }

  it('takes a picture the share called application/octet-stream', async () => {
    await open()
    native.bytes['shot.png'] = PNG
    act(() => handToComposer('node-studio.t-voices', [{ ...photo, name: 'shot.png', mimeType: 'application/octet-stream', size: -1 }]))
    expect(await attached('Remove shot.png')).toBeInTheDocument()
  })

  it('tells a picture by its first bytes in a mixed share whose lookup never ran', async () => {
    await open()
    native.bytes.IMG_0001 = PNG
    act(() => handToComposer('node-studio.t-voices', [{ ...photo, name: 'IMG_0001', mimeType: '', size: -1 }, { ...doc, mimeType: '*/*', size: -1 }]))
    expect(await attached('Remove IMG_0001')).toBeInTheDocument()
    expect(native.reads).toContain('IMG_0001')
  })

  it('still refuses a real PDF with the usual note', async () => {
    await open()
    act(() => handToComposer('node-studio.t-voices', [doc]))
    expect(await screen.findByText(/Studio Mac can’t receive files\./)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Remove notes.pdf' })).not.toBeInTheDocument()
    expect(native.reads).not.toContain('notes.pdf')
  })

  it('sends a file with no type and JPEG bytes as image/jpeg', async () => {
    const body = () => new ReadableStream<Uint8Array<ArrayBuffer>>({ start(c) { c.enqueue(new Uint8Array(JPEG)); c.close() } })
    const file = await realItems.loadSharedFile({ ...photo, name: 'IMG_0002', mimeType: '', size: -1 }, { convert: capacitorConvert, fetcher: async () => ({ ok: true, body: body(), blob: async () => new Blob() }) })
    expect(file.type).toBe('image/jpeg')
    expect(realItems.sniffPicture(PNG)).toBe('image/png')
    // A first piece of only 2 bytes: the signature is gathered across pieces.
    const split = () => new ReadableStream<Uint8Array<ArrayBuffer>>({ start(c) { c.enqueue(PNG.slice(0, 2)); c.enqueue(PNG.slice(2)); c.close() } })
    const png = await realItems.loadSharedFile({ ...photo, name: 'IMG_0003', mimeType: 'image/*', size: -1 }, { convert: capacitorConvert, fetcher: async () => ({ ok: true, body: split(), blob: async () => new Blob() }) })
    expect(png.type).toBe('image/png')
  })
})
