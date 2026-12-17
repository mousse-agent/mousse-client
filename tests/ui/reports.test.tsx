import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Reports, type ReportListStorage, type ReportTokenStorage } from '../../src/reports/filedReports'
import { createFakeReportsServer, type FakeReportsOptions } from '../../src/ui/dev/fakePlus'
import { reportError, resetReports } from '../../src/ui/reports/reportStore'
import { ReportOutcome, retryText, STILL_READING_TEXT } from '../../src/ui/reports/ReportSheet'
import { readReportContext, REPORT_TIMING } from '../../src/ui/reports/reportContext'
import { revokeText } from '../../src/ui/reports/YourReportsScreen'
import type { FiledReport } from '../../src/reports/filedReports'
import type { EngineReach } from '../../src/net/engine/contract'
import { Timeline } from '../../src/ui/timeline/Timeline'
import type { ChatItem, Computer, MousseConnection } from '../../src/connection/types'
import { installMatchMedia, renderApp } from './helpers'

function setup(options: FakeReportsOptions = {}) {
  const server = createFakeReportsServer(options)
  let text: string | null = null
  const tokens = new Map<string, string>()
  const list: ReportListStorage = { read: async () => text, write: async (next) => { text = next } }
  const tokenStorage: ReportTokenStorage = {
    get: async (id) => tokens.get(id) ?? null,
    set: async (id, token) => { tokens.set(id, token) },
    remove: async (id) => { tokens.delete(id) },
  }
  const reports = new Reports({ http: server.http, plusUrl: () => 'https://api.mousse.work', list, tokens: tokenStorage, appVersion: '0.5.0', platform: 'android' })
  return { server, reports, tokens }
}

const logged: unknown[][] = []
const SETTINGS = [{ name: 'home' as const }, { name: 'settings' as const }]

beforeEach(() => {
  installMatchMedia()
  resetReports()
  logged.length = 0
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => { logged.push(args) })
  }
})
afterEach(() => {
  vi.restoreAllMocks()
  resetReports()
})

async function openReportAProblem() {
  const group = (await screen.findByRole('heading', { level: 2, name: 'Error reports' })).closest('section')!
  fireEvent.click(within(group).getByRole('button', { name: /Report a problem/ }))
  return screen.findByRole('dialog', { name: 'Report a problem' })
}

describe('reporting a problem', () => {
  it('shows the exact draft first, cleans what was typed before it can go, then files it anonymously', async () => {
    const { server, reports } = setup()
    renderApp({ signedIn: true, routes: SETTINGS, reports })
    const sheet = await openReportAProblem()
    expect(sheet).toHaveTextContent('Sent anonymously through Mousse. You see it first.')
    const title = await within(sheet).findByLabelText('Title')
    const details = within(sheet).getByLabelText('Details')
    const send = within(sheet).getByRole('button', { name: 'File on GitHub' })
    expect(send).toBeDisabled()

    fireEvent.change(title, { target: { value: 'Voice stops on Studio Mac' } })
    fireEvent.change(details, { target: { value: 'After a minute at 10.9.8.7, mail me at alex@example.com' } })
    fireEvent.click(send)
    // Nothing went: the person sees the cleaned draft first.
    expect(await within(sheet).findByText(/Some details were taken out/)).toBeInTheDocument()
    expect(server.requests).toHaveLength(0)
    expect(title).toHaveValue('Voice stops on [computer]')
    expect(details).toHaveValue('After a minute at [ip], mail me at [email]')

    fireEvent.click(send)
    expect(await screen.findByText(/Reported ·/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '#412' })).toBeInTheDocument()
    expect(server.requests).toHaveLength(1)
    const body = server.requests[0].body
    expect(body).toMatchObject({ repository: 'mousse-agent/mousse-client', action: 'file', title: 'Voice stops on [computer]', appVersion: '0.5.0', platform: 'android' })
    // What went is what was shown, with only the hidden signature line after it.
    expect(body.body).toBe(`After a minute at [ip], mail me at [email]\n\n<!-- ${body.signature} -->`)
    expect(JSON.stringify(body)).not.toMatch(/Studio Mac|10\.9\.8|alex@/)

    const token = server.issues.get(412)!.revokeToken
    expect(document.body.innerHTML).not.toContain(token)
    expect(JSON.stringify(logged)).not.toContain(token)
  })

  it('adds diagnostics only when turned on, cleaned and shown before they go', async () => {
    const { server, reports } = setup()
    renderApp({ signedIn: true, routes: SETTINGS, reports })
    const sheet = await openReportAProblem()
    fireEvent.change(await within(sheet).findByLabelText('Title'), { target: { value: 'Slow to connect' } })
    fireEvent.click(within(sheet).getByRole('checkbox', { name: /Include diagnostics/ }))
    const preview = within(sheet).getByLabelText('Diagnostics that will be added')
    expect(preview).toHaveTextContent(/App: Mousse for phones/)
    expect(preview).toHaveTextContent(/\[computer\]/)
    expect(preview.textContent).not.toMatch(/Studio Mac|Linux workstation/)
    fireEvent.click(within(sheet).getByRole('button', { name: 'File on GitHub' }))
    await screen.findByText(/Reported ·/)
    const sent = server.requests[0].body.body as string
    expect(sent).toContain('### Diagnostics')
    expect(sent).not.toMatch(/Studio Mac|Linux workstation/)
  })

  it('shows Plus’s message and when to try again when too many reports came', async () => {
    const { reports } = setup({ file: 'limited' })
    renderApp({ signedIn: true, routes: SETTINGS, reports })
    const sheet = await openReportAProblem()
    fireEvent.change(await within(sheet).findByLabelText('Title'), { target: { value: 'Voice stops' } })
    fireEvent.click(within(sheet).getByRole('button', { name: 'File on GitHub' }))
    expect(await screen.findByText('Not sent')).toBeInTheDocument()
    expect(screen.getByText('Too many reports from this network. Try again in a few minutes.')).toBeInTheDocument()
    expect(screen.getByText('You can try again in 10 minutes.')).toBeInTheDocument()
  })

  it.each([
    ['unavailable' as const, 'Mousse can’t send reports right now.'],
    ['offline' as const, 'Couldn’t reach Mousse. The phone may be offline.'],
  ])('offers GitHub’s prefilled page when Mousse is %s', async (file, why) => {
    const { reports } = setup({ file })
    const opened = vi.spyOn(window, 'open').mockImplementation(() => null)
    renderApp({ signedIn: true, routes: SETTINGS, reports })
    const sheet = await openReportAProblem()
    fireEvent.change(await within(sheet).findByLabelText('Title'), { target: { value: 'Voice stops' } })
    fireEvent.change(within(sheet).getByLabelText('Details'), { target: { value: 'It stops after a minute.' } })
    fireEvent.click(within(sheet).getByRole('button', { name: 'File on GitHub' }))
    expect(await screen.findByText(new RegExp(why.replace(/[.]/g, '\\.')))).toBeInTheDocument()
    expect(screen.getByText(/submit it there from your GitHub account/)).toBeInTheDocument()
    const done = screen.getByRole('dialog', { name: 'Report a problem' })
    fireEvent.click(within(done).getByRole('button', { name: 'Open on GitHub' }))
    const url = new URL(opened.mock.calls[0][0] as string)
    expect(`${url.origin}${url.pathname}`).toBe('https://github.com/mousse-agent/mousse-client/issues/new')
    expect(url.searchParams.get('title')).toBe('Voice stops')
    expect(url.searchParams.get('body')).toMatch(/^It stops after a minute\.\n\n<!-- mousse-note-[0-9a-f]{16} -->$/)
    // Back keeps the draft for another try.
    fireEvent.click(within(done).getByRole('button', { name: 'Back' }))
    expect(await within(screen.getByRole('dialog', { name: 'Report a problem' })).findByLabelText('Title')).toHaveValue('Voice stops')
  })
})

describe('an error’s Report', () => {
  const failed: ChatItem = {
    id: 'f', role: 'assistant', kind: 'message', text: '', createdAt: Date.UTC(2026, 11, 17), status: 'error',
    error: { message: '529 Overloaded at /home/alex/app. Reference: ab-12', code: 'provider_overloaded' },
  }

  it('is offered on a failed request', () => {
    render(<Timeline items={[failed]} display={{ questions: [] }} active={false} />)
    expect(within(screen.getByRole('alert')).getByRole('button', { name: 'Report this error' })).toBeInTheDocument()
    cleanup()
  })

  it('opens the error’s draft, cleaned, and reads Reported · #N once filed', async () => {
    const { reports } = setup()
    renderApp({ signedIn: true, routes: SETTINGS, reports })
    await screen.findByRole('heading', { level: 2, name: 'Error reports' })
    act(() => reportError({ title: 'Provider error', message: failed.error!.message, code: 'provider_overloaded', surface: 'thread' }))
    const sheet = await screen.findByRole('dialog', { name: 'Report a problem' })
    const details = await within(sheet).findByLabelText('Details')
    expect(within(sheet).getByLabelText('Title')).toHaveValue('Provider error')
    expect((details as HTMLTextAreaElement).value).toContain('529 Overloaded at ~/app.')
    expect((details as HTMLTextAreaElement).value).toContain('- Reference: `ab-12`')
    expect((details as HTMLTextAreaElement).value).not.toContain('alex')
    // The draft it opens with is already clean: one press sends it.
    fireEvent.click(within(sheet).getByRole('button', { name: 'File on GitHub' }))
    expect(await screen.findByText(/Reported ·/)).toBeInTheDocument()
    expect(screen.queryByText(/Some details were taken out/)).toBeNull()
  })

  it('sends a screen’s iOS stack in one press, its frames kept', async () => {
    const { server, reports } = setup()
    renderApp({ signedIn: true, routes: SETTINGS, reports })
    await screen.findByRole('heading', { level: 2, name: 'Error reports' })
    act(() => reportError({
      title: 'Something went wrong',
      message: 'undefined is not an object',
      stack: 'render@capacitor://localhost/assets/index-AbC123.js:12:3\n@capacitor://localhost/assets/vendor-Xy9.js:40:7',
      surface: 'screen',
    }))
    const sheet = await screen.findByRole('dialog', { name: 'Report a problem' })
    const details = await within(sheet).findByLabelText('Details')
    expect((details as HTMLTextAreaElement).value).toContain('render (index-AbC123.js:12:3)\nvendor-Xy9.js:40:7')
    fireEvent.click(within(sheet).getByRole('button', { name: 'File on GitHub' }))
    expect(await screen.findByText(/Reported ·/)).toBeInTheDocument()
    expect(server.requests[0].body.body).toContain('render (index-AbC123.js:12:3)')
    expect(server.requests[0].body.body).not.toContain('[email]')
  })

  it('cleans the computers’ names out of a draft that opened before the computer list came', async () => {
    const { reports } = setup()
    renderApp({ signedIn: true, routes: SETTINGS, reports, latencyMs: 150 })
    act(() => reportError({ title: 'Couldn’t reach Studio Mac', message: 'Studio Mac didn’t answer.', surface: 'thread' }))
    const sheet = await screen.findByRole('dialog', { name: 'Report a problem' })
    const title = await within(sheet).findByLabelText('Title')
    await waitFor(() => expect(title).toHaveValue('Couldn’t reach [computer]'))
    expect((within(sheet).getByLabelText('Details') as HTMLTextAreaElement).value).toContain('[computer] didn’t answer.')
  })
})

describe('what a report knows to clean', () => {
  const computers: Computer[] = [{ nodeId: 'node-studio', name: 'Studio Mac', kind: 'computer', online: true, enrolled: true }]

  it('goes on without the addresses when the computers take too long, so the draft is never stuck', async () => {
    const never = () => new Promise<never>(() => undefined)
    const connection = { speedDemo: { connectionInfo: never, reaches: never } } as unknown as MousseConnection
    const context = await readReportContext({ connection, computers, lastCrash: async () => null, userAgent: 'Mozilla/5.0 (Linux; Android 15; wv) Chrome/131.0' }, 30)
    expect(context.clean.names).toContainEqual({ text: 'Studio Mac', as: '[computer]' })
    expect(context.clean.addresses).toEqual([])
    expect(context.diagnostics).toMatchObject({ os: 'Android 15', runtime: 'WebView 131', connections: [] })
  })

  it('still cleans every computer’s name when one computer’s store can’t be read', async () => {
    const connection = {} as MousseConnection
    const two: Computer[] = [...computers, { nodeId: 'node-laptop', name: 'Travel laptop', kind: 'computer', online: true, enrolled: true }]
    const lists = { projects: [{ id: 'p', name: 'acme-billing', path: '/Users/alex/acme' }], threads: [], chats: [], bots: [] }
    const store = ((nodeId: string) => {
      if (nodeId === 'node-studio') throw new Error('closed')
      return { view: () => ({ lists }) }
    }) as unknown as Parameters<typeof readReportContext>[0]['store']
    const context = await readReportContext({ connection, computers: two, store, lastCrash: async () => null, userAgent: '' }, 30)
    expect(context.clean.names).toEqual([
      { text: 'Studio Mac', as: '[computer]' },
      { text: 'node-studio', as: '[computer]' },
      { text: 'Travel laptop', as: '[computer]' },
      { text: 'node-laptop', as: '[computer]' },
      { text: 'acme-billing', as: '[project]' },
      { text: '/Users/alex/acme', as: '[folder]' },
    ])
  })

  it('answers in time without slow addresses, and brings them when they land', async () => {
    let land: (reaches: EngineReach[]) => void = () => undefined
    const late = new Promise<EngineReach[]>((resolve) => { land = resolve })
    const connection = { speedDemo: { connectionInfo: async () => undefined, reaches: () => late } } as unknown as MousseConnection
    const context = await readReportContext({ connection, computers, lastCrash: async () => null, userAgent: '' }, 30)
    expect(context.clean.addresses).toEqual([])
    expect(context.later).toBeInstanceOf(Promise)
    land([{ kind: 'network', host: 'alexs-mbp.local:7443', last: true } as EngineReach])
    const whole = await context.later!
    expect(whole.clean.addresses).toEqual(['alexs-mbp.local:7443'])
    expect(whole.later).toBeUndefined()
  })

  it('doesn’t hold the addresses back for a slow connection line', async () => {
    const never = () => new Promise<never>(() => undefined)
    const connection = { speedDemo: { connectionInfo: never, reaches: async () => [{ kind: 'network', host: 'studio.tail1234.ts.net:7443', last: true }] } } as unknown as MousseConnection
    const context = await readReportContext({ connection, computers, lastCrash: async () => null, userAgent: '' }, 30)
    expect(context.later).toBeUndefined()
    expect(context.clean.addresses).toEqual(['studio.tail1234.ts.net:7443'])
  })
})

describe('addresses that come late', () => {
  const timing = { ...REPORT_TIMING }
  beforeEach(() => { Object.assign(REPORT_TIMING, { contextMs: 40, fileWaitMs: 300 }) })
  afterEach(() => { Object.assign(REPORT_TIMING, timing) })

  /** The fake connection's computers answer their saved ways in only when `land` is called. */
  function slowReaches(connection: unknown) {
    let land: () => void = () => undefined
    const late = new Promise<EngineReach[]>((resolve) => {
      land = () => resolve([{ kind: 'network', host: 'studio.tail1234.ts.net:7443', last: true } as EngineReach])
    })
    ;(connection as { speedDemo: { reaches: () => Promise<EngineReach[]> } }).speedDemo.reaches = () => late
    return () => act(() => land())
  }

  it('are taken out of a draft nobody has touched when they land', async () => {
    const { reports } = setup()
    const { connection } = renderApp({ signedIn: true, routes: SETTINGS, reports })
    await screen.findByRole('heading', { level: 2, name: 'Error reports' })
    const land = slowReaches(connection)
    act(() => reportError({ title: 'Request failed', message: 'No answer from studio.tail1234.ts.net:7443.', surface: 'thread' }))
    const details = await within(await screen.findByRole('dialog', { name: 'Report a problem' })).findByLabelText('Details')
    expect((details as HTMLTextAreaElement).value).toContain('studio.tail1234.ts.net')
    await land()
    await waitFor(() => expect((details as HTMLTextAreaElement).value).toContain('No answer from [address].'))
  })

  it('make File wait for them, then show what they took out before anything goes', async () => {
    const { server, reports } = setup()
    const { connection } = renderApp({ signedIn: true, routes: SETTINGS, reports })
    const land = slowReaches(connection)
    const sheet = await openReportAProblem()
    fireEvent.change(await within(sheet).findByLabelText('Title'), { target: { value: 'Slow from studio.tail1234.ts.net' } })
    fireEvent.click(within(sheet).getByRole('button', { name: 'File on GitHub' }))
    expect(await within(sheet).findByRole('button', { name: 'Sending…' })).toBeDisabled()
    await land()
    expect(await within(sheet).findByText(/Some details were taken out/)).toBeInTheDocument()
    expect(within(sheet).getByLabelText('Title')).toHaveValue('Slow from [address]')
    expect(server.requests).toHaveLength(0)
    fireEvent.click(within(sheet).getByRole('button', { name: 'File on GitHub' }))
    await screen.findByText(/Reported ·/)
    expect(JSON.stringify(server.requests[0].body)).not.toContain('tail1234')
  })

  it('never send without them: File says it is still reading', async () => {
    const { server, reports } = setup()
    const { connection } = renderApp({ signedIn: true, routes: SETTINGS, reports })
    slowReaches(connection)
    const sheet = await openReportAProblem()
    fireEvent.change(await within(sheet).findByLabelText('Title'), { target: { value: 'Slow from studio.tail1234.ts.net' } })
    fireEvent.click(within(sheet).getByRole('button', { name: 'File on GitHub' }))
    expect(await within(sheet).findByText(STILL_READING_TEXT)).toBeInTheDocument()
    expect(within(sheet).getByRole('button', { name: 'File on GitHub' })).toBeEnabled()
    expect(server.requests).toHaveLength(0)
  })
})

describe('your reports', () => {
  async function fileOne(reports: Reports) {
    await reports.file({ title: 'Voice stops', body: 'It stops.\n\n<!-- mousse-sig-0123456789ab -->', signature: 'mousse-sig-0123456789ab' })
  }

  it('says so when a report went but couldn’t be added to Your reports', () => {
    render(<ReportOutcome outcome={{ status: 'filed', number: 412, url: 'https://github.com/mousse-agent/mousse-client/issues/412', unlisted: true }} />)
    expect(screen.getByRole('status')).toHaveTextContent('Reported · #412')
    expect(screen.getByRole('status')).toHaveTextContent('It couldn’t be added to Your reports on this phone, so it can’t be revoked from here.')
  })

  it('says what Revoke does to the issue, and that it stays open while this phone’s own +1 is there', () => {
    const entry = (id: string, existing?: boolean): FiledReport => ({ id, number: 412, title: 'Voice stops', signature: 'mousse-sig-0123456789ab', filedAt: '2026-12-17T10:00:00Z', ...(existing ? { existing } : {}) })
    const filed = entry('a'.repeat(24))
    const plusOne = entry('b'.repeat(24), true)
    expect(revokeText(filed, [filed])).toBe('The issue is closed on GitHub as not planned, unless others added a +1 to it.')
    expect(revokeText(filed, [plusOne, filed])).toBe('This phone also added a +1 to #412, so the issue stays open until you revoke that too.')
    expect(revokeText(plusOne, [plusOne, filed])).toBe('Your +1 is taken back. The issue stays open for the person who filed it.')
  })

  it('lists the reports filed here, and Revoke takes one back after asking (200)', async () => {
    const { server, reports, tokens } = setup()
    await fileOne(reports)
    renderApp({ signedIn: true, routes: [...SETTINGS, { name: 'reports' }], reports })
    const list = await screen.findByRole('list', { name: 'Your reports' })
    expect(list).toHaveTextContent('Voice stops')
    expect(list).toHaveTextContent('#412')
    fireEvent.click(within(list).getByRole('button', { name: 'Revoke #412' }))
    const confirm = await screen.findByRole('dialog', { name: 'Revoke this report?' })
    expect(confirm).toHaveTextContent('The issue is closed on GitHub as not planned, unless others added a +1 to it.')
    fireEvent.click(within(confirm).getByRole('button', { name: 'Revoke' }))
    expect(await screen.findByText('Report #412 revoked.')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByText('No reports yet.')).toBeInTheDocument())
    expect(server.issues.get(412)!.open).toBe(false)
    expect(tokens.size).toBe(0)
  })

  it.each([
    ['forbidden' as const, 'Mousse didn’t accept this phone’s key for #412, so the report stays as it is.'],
    ['missing' as const, 'Mousse doesn’t know #412 any more, so there is nothing to revoke from here.'],
    ['limited' as const, 'Too many revokes from this network. Try again in a few minutes. You can try again in 5 minutes.'],
  ])('says so calmly and keeps the report when Revoke is %s', async (revoke, message) => {
    const { server, reports } = setup()
    await fileOne(reports)
    server.set({ revoke })
    renderApp({ signedIn: true, routes: [...SETTINGS, { name: 'reports' }], reports })
    const list = await screen.findByRole('list', { name: 'Your reports' })
    fireEvent.click(within(list).getByRole('button', { name: 'Revoke #412' }))
    const confirm = await screen.findByRole('dialog', { name: 'Revoke this report?' })
    fireEvent.click(within(confirm).getByRole('button', { name: 'Revoke' }))
    const notice = await within(confirm).findByText(message)
    // Calm: a status, not an alert.
    expect(notice.closest('[role]')).toHaveAttribute('role', 'status')
    expect(screen.getByRole('list', { name: 'Your reports' })).toHaveTextContent('Voice stops')
    expect(document.body.innerHTML).not.toContain(server.issues.get(412)!.revokeToken)
    expect(JSON.stringify(logged)).not.toContain(server.issues.get(412)!.revokeToken)
  })

  it('lets a report Mousse doesn’t know be removed from the list (404)', async () => {
    const { server, reports, tokens } = setup()
    await fileOne(reports)
    server.set({ revoke: 'missing' })
    renderApp({ signedIn: true, routes: [...SETTINGS, { name: 'reports' }], reports })
    const list = await screen.findByRole('list', { name: 'Your reports' })
    fireEvent.click(within(list).getByRole('button', { name: 'Revoke #412' }))
    const confirm = await screen.findByRole('dialog', { name: 'Revoke this report?' })
    fireEvent.click(within(confirm).getByRole('button', { name: 'Revoke' }))
    fireEvent.click(await within(confirm).findByRole('button', { name: 'Remove from list' }))
    expect(await screen.findByText('#412 removed from Your reports.')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByText('No reports yet.')).toBeInTheDocument())
    expect(tokens.size).toBe(0)
    // Removing sent nothing more: the revoke was the last call.
    expect(server.requests.at(-1)!.body.action).toBe('revoke')
  })
})

describe('when a limited report may go again', () => {
  const now = Date.UTC(2026, 11, 17, 10)
  it('reads in minutes, then as a time', () => {
    expect(retryText(undefined, now)).toBe('Try again later.')
    expect(retryText(now + 30_000, now)).toBe('You can try again in a minute.')
    expect(retryText(now + 10 * 60_000, now)).toBe('You can try again in 10 minutes.')
    expect(retryText(now + 3 * 3_600_000, now)).toMatch(/^You can try again (after|on) /)
  })

  it('shows Plus’s own words', () => {
    render(<ReportOutcome outcome={{ status: 'limited', message: 'Slow down.', retryAt: now + 120_000 }} now={now} />)
    expect(screen.getByText('Slow down.')).toBeInTheDocument()
    expect(screen.getByText('You can try again in 2 minutes.')).toBeInTheDocument()
  })
})
