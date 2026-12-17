import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildReportDraft, finalDraft, withoutSignature, type ReportDraft } from '../../src/reports/draft'
import { Reports, type ReportListStorage, type ReportTokenStorage } from '../../src/reports/filedReports'
import { createFakeReportsServer, type FakeReportsOptions } from '../../src/ui/dev/fakePlus'

function memoryStorage() {
  let text: string | null = null
  const tokens = new Map<number, string>()
  const list: ReportListStorage = { read: async () => text, write: async (next) => { text = next } }
  const tokenStorage: ReportTokenStorage = {
    get: async (number) => tokens.get(number) ?? null,
    set: async (number, token) => { tokens.set(number, token) },
    remove: async (number) => { tokens.delete(number) },
  }
  return { list, tokens: tokenStorage, saved: tokens, listText: () => text }
}

function setup(options: FakeReportsOptions = {}, now = () => Date.UTC(2026, 11, 17, 10)) {
  const server = createFakeReportsServer(options)
  const storage = memoryStorage()
  const reports = new Reports({
    http: server.http,
    plusUrl: () => 'https://api.mousse.work/',
    list: storage.list,
    tokens: storage.tokens,
    appVersion: '0.5.0',
    platform: 'android',
    now,
  })
  return { server, storage, reports }
}

function draft(message = 'The run failed: boom'): ReportDraft {
  const built = buildReportDraft({ kind: 'button', title: 'The run failed', message, surface: 'thread' })
  return finalDraft(built, { title: built.title, body: withoutSignature(built) })
}

const consoleCalls: unknown[][] = []

beforeEach(() => {
  consoleCalls.length = 0
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => { consoleCalls.push(args) })
  }
})
afterEach(() => vi.restoreAllMocks())

describe('filing a report through Mousse', () => {
  it('posts the draft to <Plus URL>/v1/reports for the phone’s repository, and lists what was filed', async () => {
    const { server, storage, reports } = setup()
    const sent = draft()
    const outcome = await reports.file(sent)
    expect(outcome).toEqual({ status: 'filed', number: 412, url: 'https://github.com/mousse-agent/mousse-client/issues/412' })
    expect(server.requests).toHaveLength(1)
    expect(server.requests[0].url).toBe('https://api.mousse.work/v1/reports')
    expect(server.requests[0].body).toEqual({
      repository: 'mousse-agent/mousse-client',
      action: 'file',
      title: sent.title,
      body: sent.body,
      signature: sent.signature,
      appVersion: '0.5.0',
      platform: 'android',
    })
    const [listed] = await reports.list()
    expect(listed).toMatchObject({ number: 412, title: 'The run failed', signature: sent.signature })
    // The revoke token is kept apart, in secure storage, and nowhere in the list.
    const token = server.issues.get(412)!.revokeToken
    expect(storage.saved.get(412)).toBe(token)
    expect(storage.listText()).not.toContain(token)
    expect(JSON.stringify(outcome)).not.toContain(token)
  })

  it('adds to an issue already open, and marks it so Revoke takes back only the +1', async () => {
    const { reports } = setup({ file: 'existing' })
    expect(await reports.file(draft())).toEqual({ status: 'existing', number: 377, url: 'https://github.com/mousse-agent/mousse-client/issues/377' })
    expect((await reports.list())[0]).toMatchObject({ number: 377, existing: true })
  })

  it('sends the same problem once a day, and shows the earlier report again', async () => {
    const { server, reports } = setup()
    await reports.file(draft('boom 1'))
    expect(await reports.file(draft('boom 2'))).toMatchObject({ status: 'filed', number: 412 })
    expect(server.requests).toHaveLength(1)
  })

  it('shows Plus’s message when too many reports came, and when one may go again', async () => {
    const { reports } = setup({ file: 'limited' })
    const outcome = await reports.file(draft())
    expect(outcome).toEqual({
      status: 'limited',
      message: 'Too many reports from this network. Try again in a few minutes.',
      retryAt: Date.UTC(2026, 11, 17, 10) + 600_000,
    })
    expect(await reports.list()).toEqual([])
  })

  it('offers GitHub’s prefilled page with the same draft when Plus can’t file reports (503)', async () => {
    const { reports } = setup({ file: 'unavailable' })
    const sent = draft()
    const outcome = await reports.file(sent)
    expect(outcome).toMatchObject({ status: 'browser', why: 'unavailable', message: 'Reports are paused for maintenance.' })
    const url = new URL((outcome as { url: string }).url)
    expect(`${url.origin}${url.pathname}`).toBe('https://github.com/mousse-agent/mousse-client/issues/new')
    expect(url.searchParams.get('title')).toBe(sent.title)
    expect(url.searchParams.get('body')).toBe(sent.body)
    expect(await reports.list()).toEqual([])
  })

  it('offers the same page when the phone is offline or Plus doesn’t answer', async () => {
    const { reports } = setup({ file: 'offline' })
    const outcome = await reports.file(draft())
    expect(outcome).toMatchObject({ status: 'browser', why: 'offline' })
    expect(await reports.list()).toEqual([])
  })
})

describe('revoking a report', () => {
  it('takes it back with its token, then drops it from the list and forgets the token (200)', async () => {
    const { server, storage, reports } = setup()
    await reports.file(draft())
    const token = server.issues.get(412)!.revokeToken
    expect(await reports.revoke(412)).toEqual({ status: 'revoked' })
    expect(server.requests[1].body).toEqual({ repository: 'mousse-agent/mousse-client', action: 'revoke', number: 412, revokeToken: token })
    expect(server.issues.get(412)!.open).toBe(false)
    expect(await reports.list()).toEqual([])
    expect(storage.saved.has(412)).toBe(false)
  })

  it('says so calmly and keeps the report when Plus refuses the token (403)', async () => {
    const { server, reports } = setup()
    await reports.file(draft())
    server.set({ revoke: 'forbidden' })
    const outcome = await reports.revoke(412)
    expect(outcome).toEqual({ status: 'failed', message: 'Mousse didn’t accept this phone’s key for #412, so the report stays as it is.' })
    expect(await reports.list()).toHaveLength(1)
  })

  it('says so calmly when Plus doesn’t know the report (404)', async () => {
    const { server, reports } = setup()
    await reports.file(draft())
    server.set({ revoke: 'missing' })
    expect(await reports.revoke(412)).toEqual({ status: 'failed', message: 'Mousse doesn’t know #412 any more, so there is nothing to revoke from here.' })
    expect(await reports.list()).toHaveLength(1)
  })

  it('never logs the token', async () => {
    const { server, reports } = setup()
    await reports.file(draft())
    const token = server.issues.get(412)!.revokeToken
    server.set({ revoke: 'forbidden' })
    await reports.revoke(412)
    server.set({ file: 'offline' })
    await reports.revoke(412)
    expect(JSON.stringify(consoleCalls)).not.toContain(token)
  })
})
