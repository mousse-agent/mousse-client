import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeIndexedDb } from './fakeIndexedDb'

describe('draft attachments', () => {
  let fake: ReturnType<typeof fakeIndexedDb>
  beforeEach(() => {
    vi.resetModules()
    fake = fakeIndexedDb()
    vi.stubGlobal('indexedDB', fake.factory)
  })
  afterEach(() => vi.unstubAllGlobals())

  it('keeps a draft\'s images and files, gives them their thumbnails back, and forgets them once empty', async () => {
    const { loadDraftAttachments, saveDraftAttachments } = await import('../../src/ui/lib/draftAttachments')
    const image = { id: 'img-1', name: 'photo.jpg', mimeType: 'image/jpeg', data: 'AAAA', preview: 'data:image/jpeg;base64,AAAA' }
    const file = new File(['hello'], 'notes.txt', { type: 'text/plain' })
    await saveDraftAttachments('node.thread', { images: [image], files: [{ id: 'file-1', name: 'notes.txt', file, kind: 'file' }] })

    const kept = await loadDraftAttachments('node.thread')
    expect(kept.images).toEqual([image])
    expect(kept.files.map((entry) => [entry.id, entry.name])).toEqual([['file-1', 'notes.txt']])
    expect(kept.files[0].file).toBe(file)
    expect(await loadDraftAttachments('node.other')).toEqual({ images: [], files: [] })

    await saveDraftAttachments('node.thread', { images: [], files: [] })
    expect(fake.rows.has('node.thread')).toBe(false)
  })

  it('never copies a large video into the draft store: it stays in the composer and goes from where it is', async () => {
    const { loadDraftAttachments, saveDraftAttachments, DRAFT_FILE_MAX_BYTES } = await import('../../src/ui/lib/draftAttachments')
    const big = Object.defineProperty(new File(['x'], 'holiday.mp4', { type: 'video/mp4' }), 'size', { value: 500 * 1024 * 1024 })
    const small = new File(['hello'], 'notes.txt', { type: 'text/plain' })
    expect(big.size).toBeGreaterThan(DRAFT_FILE_MAX_BYTES)
    await saveDraftAttachments('node.thread', { images: [], files: [{ id: 'big', name: 'holiday.mp4', file: big, kind: 'video' }, { id: 'small', name: 'notes.txt', file: small, kind: 'file' }] })
    expect((await loadDraftAttachments('node.thread')).files.map((entry) => entry.id)).toEqual(['small'])
    // A draft of only a large video keeps nothing.
    await saveDraftAttachments('node.thread', { images: [], files: [{ id: 'big', name: 'holiday.mp4', file: big, kind: 'video' }] })
    expect(fake.rows.has('node.thread')).toBe(false)
  })

  it('works without IndexedDB, keeping nothing', async () => {
    vi.stubGlobal('indexedDB', undefined)
    const { loadDraftAttachments, saveDraftAttachments } = await import('../../src/ui/lib/draftAttachments')
    await saveDraftAttachments('node.thread', { images: [{ id: 'i', name: 'a.png', mimeType: 'image/png', data: 'AA', preview: '' }], files: [] })
    expect(await loadDraftAttachments('node.thread')).toEqual({ images: [], files: [] })
  })
})
