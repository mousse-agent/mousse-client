// A file kept in the app's cache folder (a sent video, say) is written in small slices whose base64 the WebView makes
// itself: a JavaScript loop over 3 MB at a time held the page long enough to stutter every animation while it ran.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const native = vi.hoisted(() => ({
  writes: [] as Array<{ path: string; data: string; append: boolean }>,
}))

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true, getPlatform: () => 'android', convertFileSrc: (uri: string) => uri },
  registerPlugin: () => ({}),
}))
vi.mock('@capacitor/filesystem', () => ({
  Directory: { Cache: 'CACHE' },
  Filesystem: {
    writeFile: vi.fn(async ({ path, data }: { path: string; data: string }) => { native.writes.push({ path, data, append: false }); return { uri: `file:///cache/${path}` } }),
    appendFile: vi.fn(async ({ path, data }: { path: string; data: string }) => { native.writes.push({ path, data, append: true }) }),
    getUri: vi.fn(async ({ path }: { path: string }) => ({ uri: `file:///cache/${path}` })),
    deleteFile: vi.fn(async () => {}),
    stat: vi.fn(async () => ({ size: 0 })),
    rmdir: vi.fn(async () => {}),
  },
}))

import { fakeIndexedDb } from './fakeIndexedDb'
import { MEDIA_WRITE_SLICE_BYTES, keepMedia, resetMediaCacheMemory } from '../../src/ui/lib/mediaCache'

describe('a file kept in the app', () => {
  beforeEach(() => {
    native.writes = []
    vi.stubGlobal('indexedDB', fakeIndexedDb().factory)
    resetMediaCacheMemory()
  })
  afterEach(() => vi.unstubAllGlobals())

  it('is written in slices small enough for a frame, with base64 the WebView makes, byte for byte', async () => {
    const size = 2 * MEDIA_WRITE_SLICE_BYTES + 1001
    const bytes = new Uint8Array(size)
    for (let i = 0; i < size; i++) bytes[i] = (i * 7919) & 0xff
    const btoa = vi.spyOn(globalThis, 'btoa')

    const kept = await keepMedia('node-1\nbot-1\nreq-1\n0', 'clip.mp4', new Blob([bytes], { type: 'video/mp4' }), 'video/mp4')

    expect(kept).toMatchObject({ name: 'clip.mp4', size, mimeType: 'video/mp4' })
    expect(native.writes.map((write) => write.append)).toEqual([false, true, true])
    expect(new Set(native.writes.map((write) => write.path)).size).toBe(1)
    for (const write of native.writes) expect(write.data.length).toBeLessThanOrEqual((MEDIA_WRITE_SLICE_BYTES / 3) * 4)
    expect(Buffer.compare(Buffer.concat(native.writes.map((write) => Buffer.from(write.data, 'base64'))), Buffer.from(bytes))).toBe(0)
    expect(btoa).not.toHaveBeenCalled()
  })
})
