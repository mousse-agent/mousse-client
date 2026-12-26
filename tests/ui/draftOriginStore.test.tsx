// A bot's draft names no computer, so the computer its chat writes it for is saved beside it: here, how the draft store
// (IndexedDB) answers for its pictures and files (botDraftOrigin.test.tsx for the message box).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeIndexedDb } from './fakeIndexedDb'

let fake: ReturnType<typeof fakeIndexedDb>
beforeEach(() => {
  vi.resetModules()
  fake = fakeIndexedDb()
  vi.stubGlobal('indexedDB', fake.factory)
})
afterEach(() => vi.unstubAllGlobals())

/**
 * A bot's draft names no computer, so the computer its chat writes it for is saved beside it (`ensureDraftOrigin`):
 * saved only after its picture is, and forgotten only once the store confirms the draft keeps none.
 */
describe('the computer saved beside a bot draft', () => {
  const image = { id: 'img-1', name: 'photo.jpg', mimeType: 'image/jpeg', data: 'AAAA', preview: '' }
  const origin = () => localStorage.getItem('mousse.composer.origin.bot:b1')
  beforeEach(() => localStorage.clear())
  afterEach(() => localStorage.clear())

  type Store = Record<string, (...args: never[]) => unknown>
  /** The fake store with some of its requests changed, as `change` makes them for each transaction. */
  function changed(change: (store: Store, transaction: { onabort?: () => void }) => Partial<Store>) {
    const wrap = (db: { createObjectStore: () => unknown; transaction: () => { objectStore: () => Store; onabort?: () => void } }) => ({
      createObjectStore: () => db.createObjectStore(),
      transaction: () => {
        const transaction = db.transaction()
        const base = transaction.objectStore
        transaction.objectStore = () => { const store = base(); return { ...store, ...change(store, transaction) } as Store }
        return transaction
      },
    })
    return {
      open: () => {
        const inner = fake.factory.open() as { result?: Parameters<typeof wrap>[0]; onupgradeneeded?: () => void; onsuccess?: () => void }
        const outer: { result?: ReturnType<typeof wrap>; onupgradeneeded?: () => void; onsuccess?: () => void } = {}
        inner.onupgradeneeded = () => { outer.result = wrap(inner.result!); outer.onupgradeneeded?.() }
        inner.onsuccess = () => { outer.result = wrap(inner.result!); outer.onsuccess?.() }
        return outer
      },
    }
  }
  const failing = () => { const request: { onerror?: () => void } = {}; queueMicrotask(() => request.onerror?.()); return request }
  /** From `full()` on, localStorage refuses the computer saved beside a draft, as a full storage does. */
  function storageFills() {
    const prototype = Object.getPrototypeOf(localStorage) as Storage
    const setItem = prototype.setItem
    let full = false
    vi.spyOn(prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
      if (full && key.startsWith('mousse.composer.origin.')) throw new DOMException('Storage is full', 'QuotaExceededError')
      setItem.call(this, key, value)
    })
    return () => { full = true }
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20))
  afterEach(() => vi.restoreAllMocks())

  it('puts no picture when the computer cannot be saved before it', async () => {
    let puts = 0
    vi.stubGlobal('indexedDB', changed((store) => ({ put: (...args: never[]) => { puts += 1; return store.put!(...args) } })))
    storageFills()()
    const { saveDraftAttachments } = await import('../../src/ui/lib/draftAttachments')
    await saveDraftAttachments('bot:b1', { images: [image], files: [] }, 'desk')
    expect(puts).toBe(0)
    expect(fake.rows.has('bot:b1')).toBe(false)
    expect(origin()).toBeNull()
  })

  it('puts no picture when there is no localStorage to save the computer in', async () => {
    let puts = 0
    vi.stubGlobal('indexedDB', changed((store) => ({ put: (...args: never[]) => { puts += 1; return store.put!(...args) } })))
    const { saveDraftAttachments } = await import('../../src/ui/lib/draftAttachments')
    const { ensureDraftOrigin } = await import('../../src/ui/lib/composerPrefs')
    const storage = globalThis.localStorage
    vi.stubGlobal('localStorage', undefined)
    let saved: boolean
    try {
      saved = ensureDraftOrigin('bot:b1', 'desk')
      await saveDraftAttachments('bot:b1', { images: [image], files: [] }, 'desk')
    } finally {
      vi.stubGlobal('localStorage', storage)
    }
    expect(saved).toBe(false)
    expect(puts).toBe(0)
    expect(fake.rows.has('bot:b1')).toBe(false)
    expect(origin()).toBeNull()
  })

  it('saves the computer again after its picture, when a check found nothing kept before the picture was', async () => {
    const { forgetDraftOrigin, saveDraftAttachments } = await import('../../src/ui/lib/draftAttachments')
    fake.holdWrites()
    const saving = saveDraftAttachments('bot:b1', { images: [image], files: [] }, 'desk')
    await settle()
    expect(origin()).toBe('["desk"]')
    await forgetDraftOrigin('bot:b1')
    expect(origin()).toBeNull()
    fake.releaseWrites()
    await saving
    expect(fake.rows.has('bot:b1')).toBe(true)
    expect(origin()).toBe('["desk"]')
  })

  it('takes its picture back when the computer cannot be saved again after it', async () => {
    const full = storageFills()
    const { forgetDraftOrigin, saveDraftAttachments } = await import('../../src/ui/lib/draftAttachments')
    fake.holdWrites()
    const saving = saveDraftAttachments('bot:b1', { images: [image], files: [] }, 'desk')
    await settle()
    await forgetDraftOrigin('bot:b1')
    full()
    fake.releaseWrites()
    await saving
    await settle()
    expect(fake.rows.has('bot:b1')).toBe(false)
    expect(origin()).toBeNull()
  })

  it('leaves a newer picture saved for the draft meanwhile when it takes its own back', async () => {
    const full = storageFills()
    const { forgetDraftOrigin, saveDraftAttachments } = await import('../../src/ui/lib/draftAttachments')
    fake.holdWrites()
    const saving = saveDraftAttachments('bot:b1', { images: [image], files: [] }, 'desk')
    await settle()
    const newer = { ...image, id: 'img-2' }
    const savingNewer = saveDraftAttachments('bot:b1', { images: [newer], files: [] })
    await settle()
    await forgetDraftOrigin('bot:b1')
    full()
    fake.releaseWrites()
    await Promise.all([saving, savingNewer])
    await settle()
    expect((fake.rows.get('bot:b1') as { images: Array<{ id: string }> } | undefined)?.images.map((entry) => entry.id)).toEqual(['img-2'])
  })

  it('saves no computer for a picture whose save lands after the phone changed hands', async () => {
    fake = fakeIndexedDb({ ordered: true })
    vi.stubGlobal('indexedDB', fake.factory)
    const { dropDraftAttachments, saveDraftAttachments } = await import('../../src/ui/lib/draftAttachments')
    const { handOverComposers } = await import('../../src/ui/lib/composerPrefs')
    const saving = saveDraftAttachments('bot:b1', { images: [image], files: [] }, 'desk')
    const dropping = dropDraftAttachments(handOverComposers('desk', ['b1']))
    await Promise.all([saving, dropping])
    expect(fake.rows.has('bot:b1')).toBe(false)
    expect(origin()).toBeNull()
  })

  it('saves no computer for a picture whose save failed', async () => {
    vi.stubGlobal('indexedDB', changed((_, transaction) => ({ put: () => { const request = failing(); queueMicrotask(() => transaction.onabort?.()); return request } })))
    const { saveDraftAttachments } = await import('../../src/ui/lib/draftAttachments')
    await saveDraftAttachments('bot:b1', { images: [image], files: [] }, 'desk')
    expect(fake.rows.has('bot:b1')).toBe(false)
    expect(origin()).toBeNull()
  })

  it('forgets the computer only once the store says no picture is kept, without reading them', async () => {
    let reads = 0
    vi.stubGlobal('indexedDB', changed((store) => ({ get: (...args: never[]) => { reads += 1; return store.get!(...args) } })))
    const { forgetDraftOrigin, saveDraftAttachments } = await import('../../src/ui/lib/draftAttachments')
    await saveDraftAttachments('bot:b1', { images: [image], files: [{ id: 'file-1', name: 'notes.txt', file: new File(['hello'], 'notes.txt'), kind: 'file' }] }, 'desk')
    expect(origin()).toBe('["desk"]')
    await forgetDraftOrigin('bot:b1')
    expect(origin()).toBe('["desk"]')
    await saveDraftAttachments('bot:b1', { images: [], files: [] })
    await forgetDraftOrigin('bot:b1')
    expect(origin()).toBeNull()
    expect(reads).toBe(0)
  })

  it.each([
    ['fails to answer', () => changed(() => ({ count: failing }))],
    ['does not answer in time', () => changed(() => ({ count: () => ({}) }))],
    ['cannot be opened', () => ({ open: failing })],
  ])('keeps the computer when the store %s whether a picture is kept', async (_, store) => {
    vi.stubGlobal('indexedDB', store())
    const { forgetDraftOrigin } = await import('../../src/ui/lib/draftAttachments')
    localStorage.setItem('mousse.composer.origin.bot:b1', '["desk"]')
    await forgetDraftOrigin('bot:b1', 20)
    expect(origin()).toBe('["desk"]')
  })

  it('keeps it while IndexedDB is missing, as it may come back with the picture', async () => {
    const { forgetDraftOrigin, saveDraftAttachments } = await import('../../src/ui/lib/draftAttachments')
    await saveDraftAttachments('bot:b1', { images: [image], files: [] }, 'desk')
    const factory = fake.factory
    vi.stubGlobal('indexedDB', undefined)
    await forgetDraftOrigin('bot:b1', 20)
    expect(origin()).toBe('["desk"]')
    vi.stubGlobal('indexedDB', factory)
    expect(fake.rows.has('bot:b1')).toBe(true)
  })

  it('reads the store once it is back, after a check while it was missing, and forgets the computer then', async () => {
    const factory = fake.factory
    vi.stubGlobal('indexedDB', undefined)
    const { forgetDraftOrigin } = await import('../../src/ui/lib/draftAttachments')
    localStorage.setItem('mousse.composer.origin.bot:b1', '["desk"]')
    await forgetDraftOrigin('bot:b1', 20)
    expect(origin()).toBe('["desk"]')
    vi.stubGlobal('indexedDB', factory)
    await forgetDraftOrigin('bot:b1', 20)
    expect(origin()).toBeNull()
  })

  it('keeps it when IndexedDB was missing from the start', async () => {
    vi.stubGlobal('indexedDB', undefined)
    const { forgetDraftOrigin } = await import('../../src/ui/lib/draftAttachments')
    localStorage.setItem('mousse.composer.origin.bot:b1', '["desk"]')
    await forgetDraftOrigin('bot:b1', 20)
    expect(origin()).toBe('["desk"]')
  })
})
