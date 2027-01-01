import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { endUpload, reportUpload, resetUploads } from '../../src/connection/uploadProgress'
import { holdUpload, KEEP_ALIVE_LINGER_MS, resetUploadHolds, startUploadKeepAlive, uploadSummary, type UploadSummary } from '../../src/connection/uploadKeepAlive'

function sink() {
  const log: Array<'prepare' | 'hide' | UploadSummary> = []
  return { log, prepare: () => log.push('prepare'), show: (summary: UploadSummary) => log.push(summary), hide: () => log.push('hide') }
}

beforeEach(() => {
  vi.useFakeTimers()
  resetUploads()
  resetUploadHolds()
})
afterEach(() => { vi.useRealTimers() })

describe('keeping sends going in the background', () => {
  it('shows the notification when a send starts, updates it as bytes go and hides it once none is left', async () => {
    const out = sink()
    const stop = startUploadKeepAlive(out)
    expect(out.log).toEqual([])
    reportUpload('m1', 0, 3_600_000)
    expect(out.log).toEqual(['prepare', { count: 1, sent: 0, total: 3_600_000 }])
    reportUpload('m1', 1_000_000, 3_600_000)
    reportUpload('m1', 1_800_000, 3_600_000)
    // At most once a second while bytes go up, with the latest.
    expect(out.log).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(out.log.at(-1)).toEqual({ count: 1, sent: 1_800_000, total: 3_600_000 })
    endUpload('m1')
    await vi.advanceTimersByTimeAsync(KEEP_ALIVE_LINGER_MS)
    expect(out.log.at(-1)).toBe('hide')
    stop()
  })

  it('stays while a dropped send waits to be tried again', async () => {
    const out = sink()
    const stop = startUploadKeepAlive(out)
    const release = holdUpload('m1')
    reportUpload('m1', 0, 1_000)
    // The link dropped: the attempt ended, its retry is still to come.
    endUpload('m1')
    await vi.advanceTimersByTimeAsync(KEEP_ALIVE_LINGER_MS * 3)
    expect(out.log).not.toContain('hide')
    expect(uploadSummary()).toEqual({ count: 1, sent: 0, total: 0 })
    release()
    await vi.advanceTimersByTimeAsync(KEEP_ALIVE_LINGER_MS)
    expect(out.log.at(-1)).toBe('hide')
    stop()
  })

  it('keeps it through a retry that starts right after a drop', async () => {
    const out = sink()
    const stop = startUploadKeepAlive(out)
    reportUpload('m1', 500, 1_000)
    endUpload('m1')
    await vi.advanceTimersByTimeAsync(KEEP_ALIVE_LINGER_MS - 1)
    reportUpload('m1', 500, 1_000)
    await vi.advanceTimersByTimeAsync(KEEP_ALIVE_LINGER_MS * 2)
    expect(out.log).not.toContain('hide')
    expect(out.log.filter((entry) => entry === 'prepare')).toHaveLength(1)
    stop()
    expect(out.log.at(-1)).toBe('hide')
  })

  it('counts several messages together', () => {
    const out = sink()
    const stop = startUploadKeepAlive(out)
    reportUpload('a', 100, 1_000)
    holdUpload('b')
    expect(uploadSummary()).toEqual({ count: 2, sent: 100, total: 1_000 })
    stop()
  })

  it('does nothing where there is nothing to keep alive', () => {
    const stop = startUploadKeepAlive(undefined)
    reportUpload('a', 1, 2)
    stop()
  })
})

describe('the outbox keeps the app going for its sends with files', () => {
  it('holds each waiting message by its own key, so a message counts once with its bytes', async () => {
    const { ComputerStore, memoryListsCache } = await import('../../src/connection/computerStore')
    const store = new ComputerStore({ nodeId: 'node', accountId: 'acct', cache: memoryListsCache(), drop: () => undefined, open: () => new Promise(() => undefined) })
    void store.outbox.enqueue('bot.send', 'k1', { files: [{ name: 'a.jpg' }] }, async () => 'ok').catch(() => undefined)
    void store.outbox.enqueue('bot.send', 'k2', { text: 'no files' }, async () => 'ok').catch(() => undefined)
    reportUpload('k1', 10, 100)
    expect(uploadSummary()).toEqual({ count: 1, sent: 10, total: 100 })
    store.dispose()
    endUpload('k1')
    expect(uploadSummary().count).toBe(0)
  })

  it('says what else keeps the app going, without asking to notify, and a message goes first', async () => {
    const out = sink()
    const stop = startUploadKeepAlive(out)
    const words = { title: 'Sending your changes', text: 'Your computer is working on it' }
    const release = holdUpload('commit.node', words)
    expect(out.log).toEqual([{ count: 1, sent: 0, total: 0, words }])
    const sent = holdUpload('m1')
    expect(uploadSummary()).toEqual({ count: 1, sent: 0, total: 0 })
    await vi.advanceTimersByTimeAsync(1_000)
    // A message asks, also when something else kept the app going before it.
    expect(out.log.filter((entry) => entry === 'prepare')).toHaveLength(1)
    sent()
    expect(uploadSummary()).toEqual({ count: 1, sent: 0, total: 0, words })
    release()
    await vi.advanceTimersByTimeAsync(KEEP_ALIVE_LINGER_MS)
    expect(out.log.at(-1)).toBe('hide')
    stop()
  })
})
