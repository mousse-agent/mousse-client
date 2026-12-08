import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** Just enough of IndexedDB for one object store: open with an upgrade, then get, put and delete by key. */
function fakeIndexedDb() {
  const rows = new Map<string, unknown>()
  let created = false
  const request = <T>(result: () => T) => {
    const pending: { result?: T; onsuccess?: () => void; onerror?: () => void } = {}
    queueMicrotask(() => {
      pending.result = result()
      pending.onsuccess?.()
    })
    return pending
  }
  const store = {
    get: (key: string) => request(() => rows.get(key)),
    put: (value: unknown, key: string) => request(() => { rows.set(key, value); return key }),
    delete: (key: string) => request(() => { rows.delete(key); return undefined }),
  }
  const db = {
    createObjectStore: () => { created = true; return store },
    transaction: () => ({ objectStore: () => { if (!created) throw new Error('no store'); return store } }),
  }
  return {
    rows,
    factory: {
      open: () => {
        const opening: { result?: typeof db; onupgradeneeded?: () => void; onsuccess?: () => void } = {}
        queueMicrotask(() => {
          opening.result = db
          if (!created) opening.onupgradeneeded?.()
          opening.onsuccess?.()
        })
        return opening
      },
    },
  }
}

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
    await saveDraftAttachments('node.thread', { images: [image], files: [{ id: 'file-1', name: 'notes.txt', file }] })

    const kept = await loadDraftAttachments('node.thread')
    expect(kept.images).toEqual([image])
    expect(kept.files.map((entry) => [entry.id, entry.name])).toEqual([['file-1', 'notes.txt']])
    expect(kept.files[0].file).toBe(file)
    expect(await loadDraftAttachments('node.other')).toEqual({ images: [], files: [] })

    await saveDraftAttachments('node.thread', { images: [], files: [] })
    expect(fake.rows.has('node.thread')).toBe(false)
  })

  it('works without IndexedDB, keeping nothing', async () => {
    vi.stubGlobal('indexedDB', undefined)
    const { loadDraftAttachments, saveDraftAttachments } = await import('../../src/ui/lib/draftAttachments')
    await saveDraftAttachments('node.thread', { images: [{ id: 'i', name: 'a.png', mimeType: 'image/png', data: 'AA', preview: '' }], files: [] })
    expect(await loadDraftAttachments('node.thread')).toEqual({ images: [], files: [] })
  })
})
