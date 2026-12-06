import { beforeEach, describe, expect, it, vi } from 'vitest'

const native = vi.hoisted(() => ({
  isNative: true,
  writeFile: vi.fn(async (_options: { path: string; data: string; directory: string; recursive: boolean }) => ({ uri: 'file:///cache/bot-files/x/report.pdf' })),
  deleteFile: vi.fn(async (_options: { path: string; directory: string }) => {}),
  rmdir: vi.fn(async (_options: { path: string; directory: string; recursive: boolean }) => {}),
  share: vi.fn(async (_options: { title?: string; files?: string[] }) => ({})),
}))

vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => native.isNative } }))
vi.mock('@capacitor/filesystem', () => ({
  Directory: { Cache: 'CACHE' },
  Filesystem: { writeFile: native.writeFile, deleteFile: native.deleteFile, rmdir: native.rmdir },
}))
vi.mock('@capacitor/share', () => ({ Share: { share: native.share } }))

import { saveBotFile, savedName } from '../../src/ui/bots/saveBotFile'

const file = { mime: 'application/pdf', bytes: new TextEncoder().encode('%PDF') }

describe('saving a bot file on the phone', () => {
  beforeEach(() => {
    native.isNative = true
    for (const mock of [native.writeFile, native.deleteFile, native.rmdir, native.share]) mock.mockClear()
  })

  it('writes it to the app cache and reports success only after the share sheet resolves', async () => {
    let finish: () => void = () => {}
    native.share.mockImplementationOnce(() => new Promise((resolve) => { finish = () => resolve({}) }))
    const saving = saveBotFile('report.pdf', file)
    let settled = false
    void saving.then(() => (settled = true))
    await vi.waitFor(() => expect(native.share).toHaveBeenCalled())
    expect(settled).toBe(false)
    finish()
    expect(await saving).toBe('shared')
    expect(native.rmdir).toHaveBeenCalledWith({ path: 'bot-files', directory: 'CACHE', recursive: true })
    const written = native.writeFile.mock.calls[0]![0]
    expect(written).toMatchObject({ data: btoa('%PDF'), directory: 'CACHE', recursive: true })
    expect(written.path).toMatch(/^bot-files\/[^/]+\/report\.pdf$/)
    expect(native.share).toHaveBeenCalledWith({ title: 'report.pdf', files: ['file:///cache/bot-files/x/report.pdf'] })
  })

  it('deletes the file when the share sheet is closed or fails', async () => {
    native.share.mockRejectedValueOnce(new Error('Share canceled'))
    expect(await saveBotFile('report.pdf', file)).toBe('cancelled')
    expect(native.deleteFile).toHaveBeenCalledTimes(1)
    native.share.mockRejectedValueOnce(new Error('No app'))
    await expect(saveBotFile('report.pdf', file)).rejects.toThrow(/couldn’t be shared/)
    expect(native.deleteFile).toHaveBeenCalledTimes(2)
  })

  it('starts a download on the web without claiming it saved', async () => {
    native.isNative = false
    Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:x'), revokeObjectURL: vi.fn() })
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    expect(await saveBotFile('report.pdf', file)).toBe('download')
    expect(click).toHaveBeenCalled()
    expect(native.writeFile).not.toHaveBeenCalled()
    click.mockRestore()
  })

  it('keeps names free of folders', () => {
    expect(savedName('../a/b.pdf')).toBe('.._a_b.pdf')
    expect(savedName('  ')).toBe('file')
  })
})
