import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { installMatchMedia, renderApp } from './helpers'
import type { PendingShare, SharedFile } from '../../src/ui/lib/sharedItems'

const native = vi.hoisted(() => ({
  pending: undefined as PendingShare | undefined,
  cleared: [] as string[],
  broken: new Set<string>()
}))

vi.mock('../../src/ui/lib/sharedItems', async (original) => {
  const real = await original<typeof import('../../src/ui/lib/sharedItems')>()
  return {
    ...real,
    pendingShare: async () => native.pending,
    onShareReceived: () => () => undefined,
    clearShare: async (id: string) => { native.cleared.push(id); native.pending = undefined },
    loadSharedFile: async (item: SharedFile) => {
      if (native.broken.has(item.name)) throw new real.SharedFileError('space', item.name)
      return new File([new Uint8Array(Math.max(1, item.size))], item.name, { type: item.mimeType })
    }
  }
})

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
})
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
    const file = await realItems.loadSharedFile({ ...video, size: bytes.length }, { fetcher: async () => ({ ok: true, body, blob: async () => new Blob() }), onProgress: (read) => seen.push(read) })
    expect(seen.at(-1)).toBe(bytes.length)
    expect(realItems.readyingText(seen[2]!, bytes.length)).toBe('Getting it ready… 45%')
    expect(file).toBeInstanceOf(File)
    expect(file.name).toBe('trip.mp4')
    expect(file.type).toBe('video/mp4')
    expect(file.size).toBe(bytes.length)
  })

  it('fails a file that is not readable or comes short, with a calm note', async () => {
    await expect(realItems.loadSharedFile(video, { fetcher: async () => ({ ok: false, body: null, blob: async () => new Blob() }) })).rejects.toMatchObject({ reason: 'unreadable' })
    await expect(realItems.loadSharedFile(video, { fetcher: async () => ({ ok: true, body: null, blob: async () => new Blob([new Uint8Array(10)]) }) })).rejects.toMatchObject({ reason: 'space' })
    expect(sharedLoadNote([{ name: 'clip.mp4', reason: 'space' }])).toBe('clip.mp4 couldn’t be added: your phone is short of space to get it ready. Free some space, or attach it from Files.')
    expect(sharedLoadNote([{ name: 'a', reason: 'unreadable' }, { name: 'b', reason: 'unreadable' }])).toBe('2 shared files couldn’t be added: Mousse couldn’t read them. Share them again, or attach them from Files.')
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
    expect(await screen.findByRole('button', { name: 'Remove trip.mp4' })).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: 'Remove notes.pdf' })).toBeInTheDocument()
    expect(native.cleared).toEqual(['share-4'])
  })

  it('puts a photo into the picked bot chat’s composer, and says calmly which file could not be read', async () => {
    native.broken.add('broken.mov')
    const sheet = await openPicker({ id: 'share-5', items: [photo, { ...video, name: 'broken.mov', uri: 'content://media/9' }] })
    fireEvent.click(await within(sheet).findByText('Pip'))
    expect(await screen.findByRole('button', { name: 'Remove beach.jpg' }, { timeout: 4000 })).toBeInTheDocument()
    expect(await screen.findByText(/broken\.mov couldn’t be added: your phone is short of space/)).toBeInTheDocument()
  })
})

describe('a composer already open', () => {
  it('takes a share handed to it at once', async () => {
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'thread', nodeId: 'node-studio', threadId: 't-voices' }] })
    const box = await screen.findByLabelText('Message')
    act(() => handToComposer('node-studio.t-voices', [{ kind: 'text', text: 'https://example.com/x' }, doc]))
    await waitFor(() => expect(box).toHaveValue('https://example.com/x'))
    expect(await screen.findByRole('button', { name: 'Remove notes.pdf' })).toBeInTheDocument()
  })
})
