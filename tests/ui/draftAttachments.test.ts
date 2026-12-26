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

  it('forgets the attachments of the drafts it is told to, and keeps the others', async () => {
    const { dropDraftAttachments, saveDraftAttachments } = await import('../../src/ui/lib/draftAttachments')
    const image = { id: 'img-1', name: 'photo.jpg', mimeType: 'image/jpeg', data: 'AAAA', preview: '' }
    for (const key of ['desk.t1', 'desk.new', 'bot:b1', 'attic.t1']) await saveDraftAttachments(key, { images: [image], files: [] })
    await dropDraftAttachments((key) => key.startsWith('desk.') || key === 'bot:b1')
    expect([...fake.rows.keys()]).toEqual(['attic.t1'])
  })

  it('says whether a draft it is asked about keeps attachments', async () => {
    const { keepsDraftAttachments, saveDraftAttachments } = await import('../../src/ui/lib/draftAttachments')
    expect(await keepsDraftAttachments(() => true)).toBe(false)
    const image = { id: 'img-1', name: 'photo.jpg', mimeType: 'image/jpeg', data: 'AAAA', preview: '' }
    await saveDraftAttachments('attic.t1', { images: [image], files: [] })
    expect(await keepsDraftAttachments((key) => key.startsWith('desk.'))).toBe(false)
    expect(await keepsDraftAttachments((key) => key.startsWith('attic.'))).toBe(true)
  })

  it('can’t tell when the store fails to open, doesn’t answer or is missing', async () => {
    const { keepsDraftAttachments } = await import('../../src/ui/lib/draftAttachments')
    const opening = (outcome: 'error' | 'blocked' | 'never') => ({
      open: () => {
        const request: { onerror?: () => void; onblocked?: () => void } = {}
        if (outcome !== 'never') setTimeout(() => (outcome === 'error' ? request.onerror : request.onblocked)?.())
        return request
      },
    })
    vi.stubGlobal('indexedDB', opening('never'))
    expect(await keepsDraftAttachments(() => true, 10)).toBeUndefined()
    vi.resetModules()
    vi.stubGlobal('indexedDB', opening('error'))
    expect(await (await import('../../src/ui/lib/draftAttachments')).keepsDraftAttachments(() => true)).toBeUndefined()
    vi.resetModules()
    vi.stubGlobal('indexedDB', opening('blocked'))
    expect(await (await import('../../src/ui/lib/draftAttachments')).keepsDraftAttachments(() => true)).toBeUndefined()
    vi.resetModules()
    vi.stubGlobal('indexedDB', undefined)
    expect(await (await import('../../src/ui/lib/draftAttachments')).keepsDraftAttachments(() => true)).toBeUndefined()
  })

  it('sees a draft’s attachments again once a store that was missing for a while comes back', async () => {
    const { keepsDraftAttachments, saveDraftAttachments } = await import('../../src/ui/lib/draftAttachments')
    const image = { id: 'img-1', name: 'photo.jpg', mimeType: 'image/jpeg', data: 'AAAA', preview: '' }
    await saveDraftAttachments('desk.t1', { images: [image], files: [] })
    const factory = globalThis.indexedDB
    vi.stubGlobal('indexedDB', undefined)
    expect(await keepsDraftAttachments((key) => key.startsWith('desk.'))).toBeUndefined()
    vi.stubGlobal('indexedDB', factory)
    expect(await keepsDraftAttachments((key) => key.startsWith('desk.'))).toBe(true)
  })

  describe('dropped while a message box opens again', () => {
    const old = { id: 'img-old', name: 'owner.jpg', mimeType: 'image/jpeg', data: 'AAAA', preview: '' }
    /** The draft store as IndexedDB runs it, a transaction at a time; Desk's draft holds the last person's picture. */
    async function store() {
      fake = fakeIndexedDb({ ordered: true })
      vi.stubGlobal('indexedDB', fake.factory)
      const attachments = await import('../../src/ui/lib/draftAttachments')
      await attachments.saveDraftAttachments('desk.t1', { images: [old], files: [] })
      return attachments
    }

    it('gives a box that reads meanwhile none of the dropped pictures', async () => {
      const { dropDraftAttachments, loadDraftAttachments } = await store()
      const dropped = dropDraftAttachments((key) => key.startsWith('desk.'))
      const read = loadDraftAttachments('desk.t1')
      await dropped
      expect((await read).images).toEqual([])
    })

    it('keeps what a box saves meanwhile', async () => {
      const { dropDraftAttachments, saveDraftAttachments } = await store()
      const next = { ...old, id: 'img-new', name: 'guest.jpg' }
      const dropped = dropDraftAttachments((key) => key.startsWith('desk.'))
      const saved = saveDraftAttachments('desk.t1', { images: [next], files: [] })
      await Promise.all([dropped, saved])
      expect((fake.rows.get('desk.t1') as { images: { id: string }[] } | undefined)?.images.map((image) => image.id)).toEqual(['img-new'])
    })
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
