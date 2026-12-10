import { beforeEach, describe, expect, it, vi } from 'vitest'

const native = vi.hoisted(() => ({
  isNative: true,
  platform: 'android',
  writeFile: vi.fn(async (_options: { path: string; data: string; directory: string; recursive: boolean }) => ({ uri: 'file:///cache/bot-files/x/report.pdf' })),
  rmdir: vi.fn(async (_options: { path: string; directory: string; recursive: boolean }) => {}),
  share: vi.fn(async (_options: { title?: string; files?: string[] }) => ({})),
  open: vi.fn(async (_options: { uri: string; mimeType: string }) => {}),
}))

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => native.isNative, getPlatform: () => native.platform, convertFileSrc: (uri: string) => uri },
  registerPlugin: () => ({ open: native.open }),
}))
vi.mock('@capacitor/filesystem', () => ({
  Directory: { Cache: 'CACHE' },
  Filesystem: { writeFile: native.writeFile, rmdir: native.rmdir, deleteFile: vi.fn(async () => {}) },
}))
vi.mock('@capacitor/share', () => ({ Share: { share: native.share } }))

import { isBotFileKept, openBotFile, resetBotFiles, savedName, shareBotFile, storeBotFile } from '../../src/ui/bots/saveBotFile'
import { downloadPercent } from '../../src/ui/bots/BotImages'

const file = { mime: 'application/octet-stream', bytes: new TextEncoder().encode('%PDF') }

describe('a bot file on the phone', () => {
  beforeEach(() => {
    native.isNative = true
    native.platform = 'android'
    resetBotFiles()
    for (const mock of [native.writeFile, native.rmdir, native.share, native.open]) mock.mockClear()
  })

  it('writes it to the app cache and opens it in the phone’s app for its type, not the share sheet', async () => {
    const stored = await storeBotFile('report.pdf', file)
    expect(native.rmdir).toHaveBeenCalledWith({ path: 'bot-files', directory: 'CACHE', recursive: true })
    const written = native.writeFile.mock.calls[0]![0]
    expect(written).toMatchObject({ data: btoa('%PDF'), directory: 'CACHE', recursive: true })
    expect(written.path).toMatch(/^bot-files\/[^/]+\/report\.pdf$/)
    expect(stored).toMatchObject({ name: 'report.pdf', size: 4, mimeType: 'application/pdf', uri: 'file:///cache/bot-files/x/report.pdf' })
    await openBotFile(stored)
    expect(native.open).toHaveBeenCalledWith({ uri: 'file:///cache/bot-files/x/report.pdf', mimeType: 'application/pdf' })
    expect(native.share).not.toHaveBeenCalled()
  })

  it('opens an .apk as a package for the installer', async () => {
    await openBotFile(await storeBotFile('avasave-debug.apk', file))
    expect(native.open).toHaveBeenCalledWith(expect.objectContaining({ mimeType: 'application/vnd.android.package-archive' }))
  })

  it('offers the share sheet when no app opens it, and when asked to share', async () => {
    const stored = await storeBotFile('report.pdf', file)
    native.open.mockRejectedValueOnce(new Error('No app on this phone opens this file.'))
    await openBotFile(stored)
    expect(native.share).toHaveBeenCalledTimes(1)
    await shareBotFile(stored)
    expect(native.share).toHaveBeenLastCalledWith({ title: 'report.pdf', files: ['file:///cache/bot-files/x/report.pdf'] })
  })

  it('keeps one file at a time', async () => {
    const first = await storeBotFile('a.pdf', file)
    expect(isBotFileKept(first)).toBe(true)
    const second = await storeBotFile('b.pdf', file)
    expect(isBotFileKept(first)).toBe(false)
    expect(isBotFileKept(second)).toBe(true)
  })

  it('opens in a new tab on the web, so the chat stays put, and downloads when shared', async () => {
    native.isNative = false
    native.platform = 'web'
    Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:x'), revokeObjectURL: vi.fn() })
    const clicked: Array<{ href: string; target: string; rel: string; download: string }> = []
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicked.push({ href: this.href, target: this.target, rel: this.rel, download: this.download })
    })
    const stored = await storeBotFile('report.pdf', file)
    await openBotFile(stored)
    expect(clicked[0]).toEqual({ href: 'blob:x', target: '_blank', rel: 'noopener', download: '' })
    await shareBotFile(stored)
    expect(clicked[1]).toMatchObject({ target: '', download: 'report.pdf' })
    expect(native.writeFile).not.toHaveBeenCalled()
    expect(native.open).not.toHaveBeenCalled()
    click.mockRestore()
  })

  it('downloads HTML and SVG on the web instead of opening them in the app’s origin', async () => {
    native.isNative = false
    native.platform = 'web'
    Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:x'), revokeObjectURL: vi.fn() })
    const clicked: Array<{ target: string; download: string }> = []
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicked.push({ target: this.target, download: this.download })
    })
    await openBotFile(await storeBotFile('page.html', file))
    await openBotFile(await storeBotFile('art.svg', { mime: 'image/svg+xml', bytes: file.bytes }))
    await openBotFile(await storeBotFile('art2.svg', { mime: 'audio/example+xml', bytes: file.bytes }))
    expect(clicked).toEqual([{ target: '', download: 'page.html' }, { target: '', download: 'art.svg' }, { target: '', download: 'art2.svg' }])
    click.mockRestore()
  })

  it('opens only exact known types in a tab', async () => {
    const { opensInTab } = await import('../../src/ui/bots/saveBotFile')
    for (const safe of ['application/pdf', 'image/png', 'video/mp4', 'audio/mpeg', 'text/plain']) expect(opensInTab(safe)).toBe(true)
    for (const unsafe of ['text/html', 'image/svg+xml', 'audio/example+xml', 'video/x+xml', 'application/xhtml+xml', 'text/xml']) expect(opensInTab(unsafe)).toBe(false)
  })

  it('counts progress in whole percents', () => {
    expect(downloadPercent(0)).toBeUndefined()
    expect(downloadPercent(42, 100)).toBe(42)
    expect(downloadPercent(1, 3)).toBe(33)
    expect(downloadPercent(5, 4)).toBe(100)
  })

  it('keeps names free of folders', () => {
    expect(savedName('../a/b.pdf')).toBe('.._a_b.pdf')
    expect(savedName('  ')).toBe('file')
  })
})

describe('the kept bot file', () => {
  it('tells listeners when another file replaces it', async () => {
    native.isNative = true
    resetBotFiles()
    const { onBotFileKeptChange } = await import('../../src/ui/bots/saveBotFile')
    const first = await storeBotFile('a.pdf', file)
    const heard: boolean[] = []
    const stop = onBotFileKeptChange(() => heard.push(isBotFileKept(first)))
    await storeBotFile('b.pdf', file)
    stop()
    expect(heard).toContain(false)
    expect(isBotFileKept(first)).toBe(false)
  })
})
