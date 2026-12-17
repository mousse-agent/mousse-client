import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildReportDraft, prepareReport, REPORT_BODY_MAX, withoutSignature, type ReportDraft } from '../../src/reports/draft'
import { Reports, type ReportAttemptStorage, type ReportListStorage, type ReportTokenStorage, type ReportsOptions } from '../../src/reports/filedReports'
import { REPORTS_TIMEOUT_MS } from '../../src/reports/reportsApi'
import { createFakeReportsServer, type FakeReportsOptions } from '../../src/ui/dev/fakePlus'

function memoryStorage() {
  let text: string | null = null
  let failWrites = false
  const tokens = new Map<string, string>()
  const pending = new Map<string, string>()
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
  const attempts: ReportAttemptStorage = {
    get: async (key) => pending.get(key) ?? null,
    set: async (key, signature) => { pending.set(key, signature) },
    remove: async (key) => { pending.delete(key) },
    keys: async () => [...pending.keys()],
  }
  return { list, tokens: tokenStorage, saved: tokens, attempts, pending, listText: () => text, failWrites: (fail: boolean) => { failWrites = fail } }
}

function setup(options: FakeReportsOptions = {}, now: () => number = () => Date.UTC(2026, 11, 17, 10), overrides: Partial<ReportsOptions> = {}) {
  const server = createFakeReportsServer(options)
  const storage = memoryStorage()
  const reports = new Reports({
    http: server.http,
    plusUrl: () => 'https://api.mousse.work/',
    list: storage.list,
    tokens: storage.tokens,
    attempts: storage.attempts,
    appVersion: '0.5.0',
    platform: 'android',
    now,
    ...overrides,
  })
  return { server, storage, reports }
}

function draft(message = 'The run failed: boom'): ReportDraft {
  const built = buildReportDraft({ kind: 'button', title: 'The run failed', message, surface: 'thread' })
  return prepareReport(built, { title: built.title, body: withoutSignature(built) }).draft
}

/** A report the person wrote in Settings › Report a problem. */
function written(title: string, body: string): ReportDraft {
  const built = buildReportDraft({ kind: 'person', title: '', message: '', surface: 'settings' })
  return prepareReport(built, { title, body }).draft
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
    expect(JSON.parse(storage.saved.get(listed.id)!)).toMatchObject({ origin: 'https://api.mousse.work', token })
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
    const third = written('App crashes', 'It crashes on start.')
    expect(third.signature).not.toBe(second.signature)
    expect(await reports.file(first)).toMatchObject({ status: 'filed', number: 412 })
    expect(await reports.file(second)).toMatchObject({ status: 'filed', number: 413 })
    expect(await reports.file(third)).toMatchObject({ status: 'filed', number: 414 })
    expect(server.requests.map((request) => request.body.signature)).toEqual([first.signature, second.signature, third.signature])
    expect(server.issues.get(413)!.body).toContain('It crashes on start.')
    expect(await reports.list()).toHaveLength(3)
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
    expect(JSON.parse(storage.saved.get(filed.id)!)).toMatchObject({ token: filedToken })
    expect(JSON.parse(storage.saved.get(plusOne.id)!)).toMatchObject({ token: plusOneToken })
    // Revoke on the first filing sends its own token, and takes back only that filing.
    expect(await reports.revoke(filed.id)).toEqual({ status: 'revoked' })
    expect(server.requests.at(-1)!.body).toMatchObject({ action: 'revoke', number: 412, revokeToken: filedToken })
    expect((await reports.list()).map((entry) => entry.id)).toEqual([plusOne.id])
    expect(JSON.parse(storage.saved.get(plusOne.id)!)).toMatchObject({ token: plusOneToken })
  })

  it('keeps a confirmed filing and key when the list can’t be written', async () => {
    const { server, storage, reports } = setup()
    storage.failWrites(true)
    const outcome = await reports.file(draft())
    expect(outcome).toEqual({ status: 'filed', number: 412, url: 'https://github.com/mousse-agent/mousse-client/issues/412', listingPending: expect.any(String) })
    expect(server.requests).toHaveLength(1)
    expect(storage.saved.size).toBe(1)
    expect(storage.pending.size).toBe(1)
  })

  it('retains the confirmed result in memory while its protected receipt cannot be verified', async () => {
    const { reports, server, storage } = setup()
    const get = storage.tokens.get
    storage.tokens.get = async () => { throw new Error('Synthetic receipt read failure') }
    const first = written('Sample problem', 'Sample details')
    expect(await reports.file(first)).toMatchObject({ status: 'filed', listingPending: expect.any(String) })
    expect(await reports.file(first, { retryUnconfirmed: true })).toMatchObject({ status: 'filed', listingPending: expect.any(String) })
    expect(server.requests).toHaveLength(1)
    storage.tokens.get = get
    const [entry] = await reports.list()
    expect(entry.number).toBe(412)
    expect(JSON.parse(storage.saved.get(entry.id)!)).toMatchObject({ token: server.filings[0].revokeToken })
    expect(server.requests).toHaveLength(1)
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

  it('offers the whole draft in GitHub only when offline before dispatch', async () => {
    const { reports, server } = setup({}, undefined, { online: () => false })
    const sent = draft()
    const outcome = await reports.file(sent)
    expect(outcome).toMatchObject({ status: 'browser' })
    const url = new URL((outcome as { url: string }).url)
    expect(`${url.origin}${url.pathname}`).toBe('https://github.com/mousse-agent/mousse-client/issues/new')
    expect(url.searchParams.get('title')).toBe(sent.title)
    expect(url.searchParams.get('body')).toBe(sent.body)
    expect(await reports.list()).toEqual([])
    expect(server.requests).toHaveLength(0)
  })

  it.each(['unavailable', 'offline'] as const)('gives no alternate route after dispatch returns %s', async (file) => {
    const { reports, server } = setup({ file })
    expect(await reports.file(draft())).toEqual({ status: 'unconfirmed' })
    expect(await reports.file(draft())).toEqual({ status: 'unconfirmed' })
    expect(server.requests).toHaveLength(1)
  })

  it('coalesces simultaneous calls for an error and keeps the filing key when the reply arrives', async () => {
    const { reports, server, storage } = setup({ latencyMs: 20 })
    const first = reports.file(draft())
    const duplicate = reports.file(draft())
    expect(await duplicate).toEqual(await first)
    expect(await first).toMatchObject({ status: 'filed', number: 412 })
    expect(server.requests).toHaveLength(1)
    expect((await reports.list())).toHaveLength(1)
    expect(storage.saved.size).toBe(1)
  })

  it('reports an unconfirmed delivery when a filing succeeds but its reply is lost', async () => {
    const server = createFakeReportsServer()
    const { reports } = setup({}, undefined, { http: async (request) => {
      await server.http(request)
      throw new Error('Reply lost')
    } })
    expect(await reports.file(draft())).toEqual({ status: 'unconfirmed' })
    expect(await reports.file(draft())).toEqual({ status: 'unconfirmed' })
    expect(server.issues.size).toBe(1)
    expect(server.requests).toHaveLength(1)
  })

  it('guards a recreated written report in a new instance until the person deliberately retries', async () => {
    const server = createFakeReportsServer({ file: 'unavailable' })
    const storage = memoryStorage()
    const options: ReportsOptions = {
      http: server.http, plusUrl: () => 'https://reports.example.test', list: storage.list,
      tokens: storage.tokens, attempts: storage.attempts, appVersion: '0.5.0', platform: 'android',
    }
    const first = written('Synthetic quartz project', 'A made-up account stopped responding.')
    expect(await new Reports(options).file(first)).toEqual({ status: 'unconfirmed' })
    const second = written(first.title, withoutSignature(first))
    expect(second.signature).not.toBe(first.signature)
    const reopened = new Reports(options)
    expect(await reopened.file(second)).toEqual({ status: 'unconfirmed' })
    expect(server.requests).toHaveLength(1)
    const [[key, pending]] = [...storage.pending]
    expect(key).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(JSON.parse(pending)).toEqual({ id: expect.stringMatching(/^[a-f0-9]{24}$/), signature: first.signature })
    server.set({ file: 'filed' })
    expect(await reopened.file(second, { retryUnconfirmed: true })).toMatchObject({ status: 'filed', number: 412 })
    expect(server.requests.map((request) => request.body.signature)).toEqual([first.signature, first.signature])
    expect(storage.pending.size).toBe(0)
  })

  it('uses normalized written content as the same identity across diagnostics budgets', async () => {
    const { reports, server } = setup({ file: 'unavailable' })
    const edited = { title: 'Report   from the phone', body: 'x'.repeat(REPORT_BODY_MAX) + 'Synthetic ending' }
    const rebuilt = () => buildReportDraft({ kind: 'person', title: '', message: '' })
    const withDiagnostics = prepareReport(rebuilt(), edited, {
      app: 'Test build', os: 'Android', connections: ['Synthetic connection details'],
    })
    const withoutDiagnostics = prepareReport(rebuilt(), { title: 'Report from the phone', body: edited.body })
    expect(withDiagnostics.details.length).toBeLessThan(withoutDiagnostics.details.length)
    expect(withDiagnostics.draft.writtenFingerprint).toBe(withoutDiagnostics.draft.writtenFingerprint)
    expect(await reports.file(withDiagnostics.draft)).toEqual({ status: 'unconfirmed' })
    expect(await reports.file(withoutDiagnostics.draft)).toEqual({ status: 'unconfirmed' })
    expect(server.requests).toHaveLength(1)
    const separate = prepareReport(rebuilt(), { ...edited, body: edited.body + ' for a different report' })
    expect(separate.details).toBe(withoutDiagnostics.details)
    expect(separate.draft.writtenFingerprint).not.toBe(withoutDiagnostics.draft.writtenFingerprint)
    expect(await reports.file(separate.draft)).toEqual({ status: 'unconfirmed' })
    expect(server.requests).toHaveLength(2)
  })

  it('does not mistake a prior filing of the same error for the result of a later unconfirmed attempt', async () => {
    let now = Date.UTC(2026, 11, 17, 10)
    const { reports, server } = setup({}, () => now)
    expect(await reports.file(draft())).toMatchObject({ status: 'filed', number: 412 })
    now += 25 * 3_600_000
    server.set({ file: 'unavailable' })
    expect(await reports.file(draft())).toEqual({ status: 'unconfirmed' })
    expect(await reports.file(draft())).toEqual({ status: 'unconfirmed' })
    expect(server.requests).toHaveLength(2)
  })

  it('leaves a definite pre-send failure retryable, even if saving the attempt had already written', async () => {
    const { reports, storage, server } = setup()
    const save = storage.attempts.set
    storage.attempts.set = async (key, signature) => {
      await save(key, signature)
      throw new Error('Attempt storage acknowledgment failed')
    }
    const report = written('Sample problem', 'Sample details')
    await expect(reports.file(report)).rejects.toThrow('Attempt storage acknowledgment failed')
    expect(server.requests).toHaveLength(0)
    expect(storage.pending.size).toBe(0)
    storage.attempts.set = save
    expect(await reports.file(report)).toMatchObject({ status: 'filed' })
    expect(server.requests).toHaveLength(1)
  })

  it('leaves existing entries and keys intact if preferences fail before dispatch or during append', async () => {
    const server = createFakeReportsServer()
    const storage = memoryStorage()
    const read = storage.list.read
    let failAfterSend = false
    const reports = new Reports({
      http: async (request) => {
        const answer = await server.http(request)
        if (failAfterSend) storage.list.read = async () => { throw new Error('Preferences unavailable') }
        return answer
      },
      plusUrl: () => 'https://reports.example.test',
      list: storage.list, tokens: storage.tokens, attempts: storage.attempts, appVersion: '0.5.0', platform: 'android',
    })
    await reports.file(written('First problem', 'Sample text'))
    const previous = storage.listText()
    const keys = [...storage.saved]
    storage.list.read = async () => { throw new Error('Preferences unavailable') }
    await expect(reports.file(written('Second problem', 'Sample text'))).rejects.toThrow('Preferences unavailable')
    expect(server.requests).toHaveLength(1)
    storage.list.read = read
    failAfterSend = true
    expect(await reports.file(written('Third problem', 'Sample text'))).toMatchObject({ status: 'filed', listingPending: expect.any(String) })
    expect(storage.listText()).toBe(previous)
    expect([...storage.saved]).toEqual(expect.arrayContaining(keys))
    expect(storage.saved.size).toBe(keys.length + 1)
  })

  it('keeps a key when an acknowledged filing was saved even though Preferences rejected the write', async () => {
    const { reports, storage, server } = setup()
    const write = storage.list.write
    storage.list.write = async (text) => {
      await write(text)
      throw new Error('Preferences write acknowledgment failed')
    }
    expect(await reports.file(written('Synthetic problem', 'Sample details')))
      .toEqual({ status: 'filed', number: 412, url: 'https://github.com/mousse-agent/mousse-client/issues/412' })
    const [entry] = await reports.list()
    expect(JSON.parse(storage.saved.get(entry.id)!)).toMatchObject({ token: server.filings[0].revokeToken })
    expect(await reports.revoke(entry.id)).toEqual({ status: 'revoked' })
    expect(storage.saved.has(entry.id)).toBe(false)
  })

  it.each(['saved', 'absent'] as const)('recovers a confirmed filing with its original key when the failed write left the entry %s', async (result) => {
    const server = createFakeReportsServer()
    const storage = memoryStorage()
    const write = storage.list.write
    const read = storage.list.read
    let plusUrl = 'https://reports.example.test'
    const options: ReportsOptions = {
      http: server.http, plusUrl: () => plusUrl, list: storage.list,
      tokens: storage.tokens, attempts: storage.attempts, appVersion: '0.5.0', platform: 'android',
    }
    const earlier = new Reports(options)
    await earlier.file(written('Another synthetic report', 'Keep this entry'))
    const [other] = await earlier.list()
    const otherKey = storage.saved.get(other.id)
    storage.list.write = async (text) => {
      if (result === 'saved') await write(text)
      storage.list.read = async () => { throw new Error('Preferences unavailable') }
      throw new Error('Preferences write acknowledgment failed')
    }
    const report = () => written('Synthetic problem', 'Sample details')
    const confirmed = { status: 'filed', number: 413, url: 'https://github.com/mousse-agent/mousse-client/issues/413' }
    expect(await earlier.file(report())).toEqual({ ...confirmed, listingPending: expect.any(String) })
    const [id, receipt] = [...storage.saved].find(([id]) => id !== other.id)!
    const originalToken = server.filings[1].revokeToken
    expect(JSON.parse(receipt)).toMatchObject({ origin: plusUrl, token: originalToken, confirmation: { entry: { id, number: 413 } } })
    plusUrl = 'https://changed-preference.example.test'
    const reopened = new Reports(options)
    expect(await reopened.file(report(), { retryUnconfirmed: true })).toEqual({ ...confirmed, listingPending: id })
    expect(storage.saved.get(id)).toBe(receipt)
    expect(server.requests).toHaveLength(2)
    storage.list.read = read
    storage.list.write = write
    if (result === 'absent') {
      expect(await reopened.file(report(), { retryUnconfirmed: true })).toEqual(confirmed)
    }
    // Visiting Your reports also reconciles the result, with no need to recreate the draft.
    const saved = await reopened.list()
    expect(saved.map(({ id }) => id)).toEqual([id, other.id])
    expect(server.requests).toHaveLength(2)
    expect(storage.saved.get(id)).toBe(receipt)
    expect(storage.saved.get(other.id)).toBe(otherKey)
    expect(await reopened.revoke(id)).toEqual({ status: 'revoked' })
    expect(server.requests.at(-1)).toMatchObject({
      url: 'https://reports.example.test/v1/reports', body: { action: 'revoke', number: 413, revokeToken: originalToken },
    })
    expect(storage.saved.get(other.id)).toBe(otherKey)
    expect((await reopened.list()).map(({ id }) => id)).toEqual([other.id])
  })

  it('does not restore a removed entry when both protected cleanup calls fail', async () => {
    const server = createFakeReportsServer()
    const storage = memoryStorage()
    const options: ReportsOptions = {
      http: server.http, plusUrl: () => 'https://reports.example.test', list: storage.list,
      tokens: storage.tokens, attempts: storage.attempts, appVersion: '0.5.0', platform: 'android',
    }
    storage.attempts.remove = async () => { throw new Error('Attempt deletion unavailable') }
    storage.tokens.remove = async () => { throw new Error('Key deletion unavailable') }
    const reports = new Reports(options)
    await reports.file(written('Synthetic problem', 'Sample details'))
    const [entry] = await reports.list()
    await reports.remove(entry.id)
    expect(storage.pending.size).toBe(1)
    expect(JSON.parse(storage.saved.get(entry.id)!)).toEqual({
      origin: 'https://reports.example.test', token: server.filings[0].revokeToken,
    })
    expect(await new Reports(options).list()).toEqual([])
    expect(server.requests).toHaveLength(1)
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
    expect(JSON.parse(storage.saved.get(entry.id)!)).toMatchObject({ token: server.issues.get(412)!.revokeToken })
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

  it('uses only the HTTPS origin that supplied the key, even after the preference changes', async () => {
    let plus = 'https://reports.example.test:7443/'
    const { server, reports, storage } = setup({}, undefined, { plusUrl: () => plus })
    await reports.file(draft())
    const [entry] = await reports.list()
    plus = 'https://new-preference.example.test'
    expect(await reports.revoke(entry.id)).toEqual({ status: 'revoked' })
    expect(server.requests.map((request) => request.url)).toEqual(Array(2).fill('https://reports.example.test:7443/v1/reports'))
    expect(storage.saved.size).toBe(0)
  })

  it('keeps a legacy entry and raw key without sending it anywhere', async () => {
    const { reports, entry, storage, server } = await fileOne()
    const legacyKey = server.filings[0].revokeToken
    storage.saved.set(entry.id, legacyKey)
    const outcome = await reports.revoke(entry.id)
    expect(outcome).toMatchObject({ status: 'failed', message: expect.stringContaining('Its key is still saved') })
    expect(outcome).not.toHaveProperty('removable')
    expect(server.requests).toHaveLength(1)
    expect(await reports.list()).toEqual([entry])
    expect(storage.saved.get(entry.id)).toBe(legacyKey)
  })

  it('keeps all saved entries and keys if reading preferences fails during withdrawal or removal', async () => {
    const { reports, entry, storage, server } = await fileOne()
    await reports.file(written('Another problem', 'Sample text'))
    const previous = storage.listText()
    const keys = [...storage.saved]
    storage.list.read = async () => { throw new Error('Preferences unavailable') }
    expect(await reports.revoke(entry.id)).toMatchObject({ status: 'failed' })
    await expect(reports.remove(entry.id)).rejects.toThrow('Preferences unavailable')
    expect(server.requests).toHaveLength(2)
    expect(storage.listText()).toBe(previous)
    expect([...storage.saved]).toEqual(keys)
  })

  it('preserves saved keys when withdrawal succeeds but its preferences update cannot read the list', async () => {
    const server = createFakeReportsServer()
    const storage = memoryStorage()
    const reports = new Reports({
      http: async (request) => {
        const response = await server.http(request)
        if (request.body.action === 'revoke') storage.list.read = async () => { throw new Error('Preferences unavailable') }
        return response
      },
      plusUrl: () => 'https://reports.example.test',
      list: storage.list, tokens: storage.tokens, attempts: storage.attempts, appVersion: '0.5.0', platform: 'android',
    })
    await reports.file(written('First problem', 'Sample text'))
    await reports.file(written('Second problem', 'Sample text'))
    const [entry] = await reports.list()
    const previous = storage.listText()
    const keys = [...storage.saved]
    expect(await reports.revoke(entry.id)).toEqual({ status: 'revoked', stillListed: true })
    expect(server.issues.get(entry.number)?.open).toBe(false)
    expect(storage.listText()).toBe(previous)
    expect([...storage.saved]).toEqual(keys)
  })
})
