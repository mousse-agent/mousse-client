import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildReportDraft, finalDraft, withoutSignature, type ReportDraft } from '../../src/reports/draft'
import { Reports, type ReportListStorage, type ReportTokenStorage } from '../../src/reports/filedReports'
import { REPORTS_TIMEOUT_MS } from '../../src/reports/reportsApi'
import { createFakeReportsServer, type FakeReportsOptions } from '../../src/ui/dev/fakePlus'

function memoryStorage() {
  let text: string | null = null
  let failWrites = false
  const tokens = new Map<string, string>()
  const list: ReportListStorage = {
    read: async () => text,
    write: async (next) => {
      if (failWrites) throw new Error('Preferences are full')
      text = next
    },
  }
  const tokenStorage: ReportTokenStorage = {
    get: async (id) => tokens.get(id) ?? null,
    set: async (id, token) => { tokens.set(id, token) },
    remove: async (id) => { tokens.delete(id) },
  }
  return { list, tokens: tokenStorage, saved: tokens, listText: () => text, failWrites: (fail: boolean) => { failWrites = fail } }
}

function setup(options: FakeReportsOptions = {}, now: () => number = () => Date.UTC(2026, 11, 17, 10)) {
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

/** A report the person wrote in Settings › Report a problem. */
function written(title: string, body: string): ReportDraft {
  const built = buildReportDraft({ kind: 'person', title: '', message: '', surface: 'settings' })
  return finalDraft(built, { title, body }, undefined, true)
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
    // The revoke token is kept apart, in secure storage under the filing's own id, and nowhere in the list.
    const token = server.issues.get(412)!.revokeToken
    expect(listed.id).toMatch(/^[0-9a-f]{24}$/)
    expect(storage.saved.get(listed.id)).toBe(token)
    expect(storage.listText()).not.toContain(token)
    expect(JSON.stringify(outcome)).not.toContain(token)
  })

  it('adds to an issue already open, and marks it so Revoke takes back only the +1', async () => {
    const { reports } = setup({ file: 'existing' })
    expect(await reports.file(draft())).toEqual({ status: 'existing', number: 377, url: 'https://github.com/mousse-agent/mousse-client/issues/377' })
    expect((await reports.list())[0]).toMatchObject({ number: 377, existing: true })
  })

  it('sends the same error once a day, and shows the earlier report again', async () => {
    const { server, reports } = setup()
    await reports.file(draft('boom 1'))
    expect(await reports.file(draft('boom 2'))).toMatchObject({ status: 'filed', number: 412 })
    expect(server.requests).toHaveLength(1)
  })

  it('always sends a report the person wrote, with its own words and a signature no other report has', async () => {
    const { server, reports } = setup()
    const first = written('App crashes', 'It crashes when I open Settings.')
    const second = written('App crashes', 'It crashes on start.')
    expect(first.signature).toMatch(/^mousse-note-[0-9a-f]{16}$/)
    expect(second.signature).not.toBe(first.signature)
    // The same title and body twice still differ: a random value goes into each.
    expect(written('App crashes', 'It crashes on start.').signature).not.toBe(second.signature)
    expect(await reports.file(first)).toMatchObject({ status: 'filed', number: 412 })
    expect(await reports.file(second)).toMatchObject({ status: 'filed', number: 413 })
    expect(server.requests.map((request) => request.body.signature)).toEqual([first.signature, second.signature])
    expect(server.issues.get(413)!.body).toContain('It crashes on start.')
    expect(await reports.list()).toHaveLength(2)
  })

  it('waits longer than Plus’s slowest answer before it gives a report up', async () => {
    // Plus: 30 s for a request, 2 s more to store what GitHub did, 5 s more to take back an issue it couldn't store.
    expect(REPORTS_TIMEOUT_MS).toBeGreaterThan(37_000)
    const { server, reports } = setup()
    await reports.file(draft())
    expect(server.requests[0].timeoutMs).toBe(REPORTS_TIMEOUT_MS)
  })

  it('keeps each filing and its token apart, so a +1 on an issue this phone filed never replaces the filing', async () => {
    let now = Date.UTC(2026, 11, 17, 10)
    const { server, storage, reports } = setup({ existingNumber: 412 }, () => now)
    await reports.file(draft())
    const filedToken = server.filings[0].revokeToken
    // A day later the same error goes again, and Plus finds the issue this phone opened.
    now += 25 * 3_600_000
    server.set({ file: 'existing' })
    expect(await reports.file(draft())).toMatchObject({ status: 'existing', number: 412 })
    const plusOneToken = server.filings[1].revokeToken
    const [plusOne, filed] = await reports.list()
    expect(plusOne).toMatchObject({ number: 412, existing: true })
    expect(filed).toMatchObject({ number: 412 })
    expect(filed.existing).toBeUndefined()
    expect(plusOne.id).not.toBe(filed.id)
    expect(storage.saved.get(filed.id)).toBe(filedToken)
    expect(storage.saved.get(plusOne.id)).toBe(plusOneToken)
    // Revoke on the first filing sends its own token, and takes back only that filing.
    expect(await reports.revoke(filed.id)).toEqual({ status: 'revoked' })
    expect(server.requests.at(-1)!.body).toMatchObject({ action: 'revoke', number: 412, revokeToken: filedToken })
    expect((await reports.list()).map((entry) => entry.id)).toEqual([plusOne.id])
    expect(storage.saved.get(plusOne.id)).toBe(plusOneToken)
  })

  it('still says it was filed when the list can’t be saved after, and keeps no token for it', async () => {
    const { server, storage, reports } = setup()
    storage.failWrites(true)
    const outcome = await reports.file(draft())
    expect(outcome).toEqual({ status: 'filed', number: 412, url: 'https://github.com/mousse-agent/mousse-client/issues/412', unlisted: true })
    expect(server.requests).toHaveLength(1)
    expect(storage.saved.size).toBe(0)
  })

  it('takes a token out of secure storage when its report drops off the end of the list', async () => {
    let now = Date.UTC(2026, 11, 17, 10)
    const { storage, reports } = setup({}, () => now)
    for (let index = 0; index < 201; index++) {
      now += 60_000
      await reports.file(written(`Problem ${index}`, 'x'))
    }
    const list = await reports.list()
    expect(list).toHaveLength(200)
    expect(list.at(-1)!.title).toBe('Problem 1')
    expect(storage.saved.size).toBe(200)
    expect([...storage.saved.keys()].sort()).toEqual(list.map((entry) => entry.id).sort())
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
  async function fileOne(options: FakeReportsOptions = {}) {
    const made = setup(options)
    await made.reports.file(draft())
    const [entry] = await made.reports.list()
    return { ...made, entry }
  }

  it('takes it back with its token, then drops it from the list and forgets the token (200)', async () => {
    const { server, storage, reports, entry } = await fileOne()
    const token = server.issues.get(412)!.revokeToken
    expect(await reports.revoke(entry.id)).toEqual({ status: 'revoked' })
    expect(server.requests[1].body).toEqual({ repository: 'mousse-agent/mousse-client', action: 'revoke', number: 412, revokeToken: token })
    expect(server.issues.get(412)!.open).toBe(false)
    expect(await reports.list()).toEqual([])
    expect(storage.saved.size).toBe(0)
  })

  it('says so calmly and keeps the report when Plus refuses the token (403)', async () => {
    const { server, reports, entry } = await fileOne()
    server.set({ revoke: 'forbidden' })
    const outcome = await reports.revoke(entry.id)
    expect(outcome).toEqual({ status: 'failed', message: 'Mousse didn’t accept this phone’s key for #412, so the report stays as it is.' })
    expect(await reports.list()).toHaveLength(1)
  })

  it('says so calmly when Plus doesn’t know the report (404), and lets it be removed from the list', async () => {
    const { server, storage, reports, entry } = await fileOne()
    server.set({ revoke: 'missing' })
    expect(await reports.revoke(entry.id)).toEqual({
      status: 'failed',
      removable: true,
      message: 'Mousse doesn’t know #412 any more, so there is nothing to revoke from here.',
    })
    expect(await reports.list()).toHaveLength(1)
    const sent = server.requests.length
    await reports.remove(entry.id)
    expect(await reports.list()).toEqual([])
    expect(storage.saved.size).toBe(0)
    // Removing sends nothing.
    expect(server.requests).toHaveLength(sent)
  })

  it('lets a report whose token is gone be removed from the list', async () => {
    const { server, storage, reports, entry } = await fileOne()
    storage.saved.clear()
    expect(await reports.revoke(entry.id)).toMatchObject({ status: 'failed', removable: true, message: expect.stringContaining('no key for #412') })
    expect(server.requests).toHaveLength(1)
    await reports.remove(entry.id)
    expect(await reports.list()).toEqual([])
  })

  it('tells a key it couldn’t read apart from a missing one, and never offers to forget it', async () => {
    const { server, storage, reports, entry } = await fileOne()
    const get = storage.tokens.get
    storage.tokens.get = async () => { throw new Error('Keystore is locked') }
    const outcome = await reports.revoke(entry.id)
    expect(outcome).toEqual({ status: 'failed', message: 'This phone couldn’t read its key for #412 just now. Try again.' })
    expect(server.requests).toHaveLength(1)
    // Once it reads again, Revoke works with the key that was there all along.
    storage.tokens.get = get
    expect(await reports.revoke(entry.id)).toEqual({ status: 'revoked' })
  })

  it('lets a report whose key Plus refuses again be removed from the list (403 twice)', async () => {
    const { server, storage, reports, entry } = await fileOne()
    server.set({ revoke: 'forbidden' })
    expect(await reports.revoke(entry.id)).not.toHaveProperty('removable')
    expect(await reports.revoke(entry.id)).toEqual({
      status: 'failed',
      removable: true,
      message: 'Mousse didn’t accept this phone’s key for #412, so the report stays as it is.',
    })
    await reports.remove(entry.id)
    expect(await reports.list()).toEqual([])
    expect(storage.saved.size).toBe(0)
  })

  it.each([
    [200, '<html>Sign in to the hotel Wi-Fi</html>'],
    [403, '<html>Blocked by your network</html>'],
    [403, { status: 'forbidden', message: 'Access denied' }],
    [404, { message: 'Not here' }],
    [404, { status: 'not_found' }],
  ])('takes only Plus’s own answer for Revoke, not a %s from a portal or proxy', async (status, data) => {
    const { server, storage, reports, entry } = await fileOne()
    const real = server.http
    const portal = async () => ({ status, data })
    const options = (reports as unknown as { options: { http: typeof real } }).options
    options.http = portal
    for (let attempt = 0; attempt < 3; attempt++) {
      expect(await reports.revoke(entry.id)).toEqual({ status: 'failed', message: 'Mousse can’t revoke reports right now. Try again later.' })
    }
    // Nothing was dropped or offered for removal, and the key still works once Plus answers.
    expect(await reports.list()).toHaveLength(1)
    expect(storage.saved.get(entry.id)).toBe(server.issues.get(412)!.revokeToken)
    options.http = real
    expect(await reports.revoke(entry.id)).toEqual({ status: 'revoked' })
  })

  it('shows Plus’s own message when too many revokes came (429), and keeps the report', async () => {
    const { server, reports, entry } = await fileOne()
    server.set({ revoke: 'limited' })
    expect(await reports.revoke(entry.id)).toEqual({
      status: 'failed',
      message: 'Too many revokes from this network. Try again in a few minutes.',
      retryAt: Date.UTC(2026, 11, 17, 10) + 300_000,
    })
    expect(await reports.list()).toHaveLength(1)
  })

  it('never logs the token', async () => {
    const { server, reports, entry } = await fileOne()
    const token = server.issues.get(412)!.revokeToken
    server.set({ revoke: 'forbidden' })
    await reports.revoke(entry.id)
    server.set({ file: 'offline' })
    await reports.revoke(entry.id)
    expect(JSON.stringify(consoleCalls)).not.toContain(token)
  })
})
