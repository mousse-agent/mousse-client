import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Reports, type ReportAttemptStorage, type ReportListStorage, type ReportTokenStorage } from '../../src/reports/filedReports'
import { createFakeReportsServer, type FakeReportsOptions } from '../../src/ui/dev/fakePlus'
import { reportError, resetReports } from '../../src/ui/reports/reportStore'
import { ReportHost, ReportOutcome, retryText, STILL_READING_TEXT } from '../../src/ui/reports/ReportSheet'
import { ReportsProvider } from '../../src/ui/reports/reportsContext'
import { ConnectionProvider, useComputers } from '../../src/ui/hooks/connection'
import { createFakeConnection } from '../../src/ui/dev/fakeConnection'
import { readReportContext, REPORT_TIMING } from '../../src/ui/reports/reportContext'
import { revokeText } from '../../src/ui/reports/YourReportsScreen'
import type { FiledReport } from '../../src/reports/filedReports'
import { REPORT_BODY_MAX } from '../../src/reports/draft'
import type { ListsCache } from '../../src/connection/computerStore'
import type { EngineReach, MousseNetPluginInterface } from '../../src/net/engine/contract'
import { EngineMousseConnection } from '../../src/connection/engineConnection'
import { Timeline } from '../../src/ui/timeline/Timeline'
import type { ChatItem, Computer, MousseConnection } from '../../src/connection/types'
import { installMatchMedia, renderApp } from './helpers'

function setup(options: FakeReportsOptions = {}, online = () => true, beforeAttemptCompletes?: () => Promise<void>) {
  const server = createFakeReportsServer(options)
  let text: string | null = null
  const tokens = new Map<string, string>()
  const list: ReportListStorage = { read: async () => text, write: async (next) => { text = next } }
  const tokenStorage: ReportTokenStorage = {
    get: async (id) => tokens.get(id) ?? null,
    set: async (id, token) => { tokens.set(id, token) },
    remove: async (id) => { tokens.delete(id) },
  }
  const pending = new Map<string, string>()
  const attempts: ReportAttemptStorage = {
    get: async (id) => pending.get(id) ?? null,
    set: async (id, signature) => {
      pending.set(id, signature)
      await beforeAttemptCompletes?.()
    },
    remove: async (id) => { pending.delete(id) },
    keys: async () => [...pending.keys()],
  }
  const reports = new Reports({ http: server.http, plusUrl: () => 'https://api.mousse.work', list, tokens: tokenStorage, attempts, appVersion: '0.5.0', platform: 'android', online })
  return { server, reports, tokens, list }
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
    await waitFor(() => expect(preview).toHaveTextContent(/\[computer\]/))
    expect(preview.textContent).not.toMatch(/Studio Mac|Linux workstation/)
    fireEvent.click(within(sheet).getByRole('button', { name: 'File on GitHub' }))
    await screen.findByText(/Reported ·/)
    const sent = server.requests[0].body.body as string
    expect(sent).toContain('### Diagnostics')
    expect(sent).not.toMatch(/Studio Mac|Linux workstation/)
  })

  it('shows the final sized details and sends exactly the previewed diagnostics', async () => {
    const { server, reports } = setup()
    renderApp({ signedIn: true, routes: SETTINGS, reports })
    const sheet = await openReportAProblem()
    fireEvent.change(await within(sheet).findByLabelText('Title'), { target: { value: 'Synthetic problem' } })
    const details = within(sheet).getByLabelText('Details') as HTMLTextAreaElement
    fireEvent.change(details, { target: { value: 'x'.repeat(REPORT_BODY_MAX) } })
    fireEvent.click(within(sheet).getByRole('checkbox', { name: /Include diagnostics/ }))
    const diagnostics = within(sheet).getByLabelText('Diagnostics that will be added')
    await waitFor(() => expect(diagnostics).toHaveTextContent('Connection:'))
    fireEvent.click(within(sheet).getByRole('button', { name: 'File on GitHub' }))
    await within(sheet).findByText(/Details were shortened/)
    expect(server.requests).toHaveLength(0)
    const shown = details.value
    const preview = diagnostics.textContent
    expect(shown.length).toBeLessThan(REPORT_BODY_MAX)
    fireEvent.click(within(sheet).getByRole('button', { name: 'File on GitHub' }))
    await screen.findByText(/Reported ·/)
    const sent = server.requests[0].body
    expect(sent.body).toBe(`${shown}\n\n${preview}\n\n<!-- ${sent.signature} -->`)
    expect(String(sent.body).length).toBeLessThanOrEqual(REPORT_BODY_MAX)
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

  it('offers GitHub’s prefilled page when the phone is offline before trying to send', async () => {
    const { reports, server } = setup({}, () => false)
    const opened = vi.spyOn(window, 'open').mockImplementation(() => null)
    renderApp({ signedIn: true, routes: SETTINGS, reports })
    const sheet = await openReportAProblem()
    fireEvent.change(await within(sheet).findByLabelText('Title'), { target: { value: 'Voice stops' } })
    fireEvent.change(within(sheet).getByLabelText('Details'), { target: { value: 'It stops after a minute.' } })
    fireEvent.click(within(sheet).getByRole('button', { name: 'File on GitHub' }))
    expect(await screen.findByText('The phone is offline.')).toBeInTheDocument()
    expect(server.requests).toHaveLength(0)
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

  it('shows unconfirmed delivery without a second filing route', async () => {
    const { reports, server } = setup({ file: 'unavailable' })
    renderApp({ signedIn: true, routes: SETTINGS, reports })
    const sheet = await openReportAProblem()
    fireEvent.change(await within(sheet).findByLabelText('Title'), { target: { value: 'Synthetic problem' } })
    fireEvent.click(within(sheet).getByRole('button', { name: 'File on GitHub' }))
    expect(await screen.findByText('Delivery unconfirmed')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Open on GitHub' })).toBeNull()
    expect(server.requests).toHaveLength(1)
  })

  it('requires a deliberate second attempt when a recreated written report uses another diagnostics budget', async () => {
    const { reports, server } = setup({ file: 'unavailable' })
    renderApp({ signedIn: true, routes: SETTINGS, reports })
    const text = 'x'.repeat(REPORT_BODY_MAX) + 'The sample computer went offline.'
    const fillAndFile = async (includeDiagnostics: boolean) => {
      const sheet = await openReportAProblem()
      fireEvent.change(await within(sheet).findByLabelText('Title'), { target: { value: 'Synthetic issue' } })
      fireEvent.change(within(sheet).getByLabelText('Details'), { target: { value: text } })
      if (includeDiagnostics) {
        fireEvent.click(within(sheet).getByRole('checkbox', { name: /Include diagnostics/ }))
        await waitFor(() => expect(within(sheet).getByLabelText('Diagnostics that will be added')).toHaveTextContent('Connection:'))
      }
      fireEvent.click(within(sheet).getByRole('button', { name: 'File on GitHub' }))
      await within(sheet).findByText(/Details were shortened/)
      fireEvent.click(within(sheet).getByRole('button', { name: 'File on GitHub' }))
      await within(sheet).findByText('Delivery unconfirmed')
      return sheet
    }
    const first = await fillAndFile(true)
    fireEvent.click(within(first).getByRole('button', { name: 'Done' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Report a problem' })).toBeNull())
    const reopened = await fillAndFile(false)
    expect(server.requests).toHaveLength(1)
    fireEvent.click(within(reopened).getByRole('button', { name: 'Review another attempt' }))
    expect(await within(reopened).findByText(/The earlier attempt may already be on GitHub/)).toBeInTheDocument()
    expect(server.requests).toHaveLength(1)
    server.set({ file: 'filed' })
    fireEvent.click(within(reopened).getByRole('button', { name: 'Send another attempt' }))
    await within(reopened).findByText(/Reported ·/)
    expect(server.requests).toHaveLength(2)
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
  const reach = (host: string) => ({ kind: 'network', host, last: true }) as EngineReach
  const engine = (reaches: () => unknown, connectionInfo: () => Promise<unknown> = async () => undefined) =>
    ({ speedDemo: { connectionInfo, reaches } }) as unknown as MousseConnection

  it('goes on without the addresses when the computers take too long, so the draft is never stuck', async () => {
    const never = () => new Promise<never>(() => undefined)
    const context = await readReportContext({ connection: engine(never, never), computers, lastCrash: async () => null, userAgent: 'Mozilla/5.0 (Linux; Android 15; wv) Chrome/131.0' }, 30)
    expect(context.clean.names).toContainEqual({ text: 'Studio Mac', as: '[computer]' })
    expect(context.clean.addresses).toEqual([])
    expect(context.complete).toBe(false)
    expect(context.diagnostics).toMatchObject({ os: 'Android 15', runtime: 'WebView 131', connections: [] })
  })

  it('still cleans every computer’s name when one computer’s store can’t be read, and says it isn’t complete', async () => {
    const two: Computer[] = [...computers, { nodeId: 'node-laptop', name: 'Travel laptop', kind: 'computer', online: true, enrolled: true }]
    const lists = { projects: [{ id: 'p', name: 'acme-billing', path: '/Users/alex/acme' }], threads: [], chats: [], bots: [] }
    const store = ((nodeId: string) => {
      if (nodeId === 'node-studio') throw new Error('closed')
      return { view: () => ({ lists }) }
    }) as unknown as Parameters<typeof readReportContext>[0]['store']
    const context = await readReportContext({ connection: {} as MousseConnection, computers: two, store, lastCrash: async () => null, userAgent: '' }, 30)
    expect(context.clean.names).toEqual([
      { text: 'Studio Mac', as: '[computer]' },
      { text: 'node-studio', as: '[computer]' },
      { text: 'Travel laptop', as: '[computer]' },
      { text: 'node-laptop', as: '[computer]' },
      { text: 'acme-billing', as: '[project]' },
      { text: '/Users/alex/acme', as: '[folder]' },
    ])
    expect(context.complete).toBe(false)
  })

  it('isn’t complete before the computer list has loaded', async () => {
    const context = await readReportContext({ connection: {} as MousseConnection, computers: undefined, lastCrash: async () => null, userAgent: '' }, 30)
    expect(context).toMatchObject({ clean: { names: [], addresses: [] }, complete: false })
    const loaded = await readReportContext({ connection: {} as MousseConnection, computers, lastCrash: async () => null, userAgent: '' }, 30)
    expect(loaded.complete).toBe(true)
  })

  it('requires a successful native list read even with computer names already on the phone', async () => {
    const listComputers = vi.fn()
      .mockRejectedValueOnce(new Error('Synthetic native list failure'))
      .mockResolvedValueOnce({ revision: 1, computers: [] })
    const connection = new EngineMousseConnection({
      plugin: { listComputers } as unknown as MousseNetPluginInterface,
      openSessionLink: async () => { throw new Error('The report should not open a session') },
      threadCache: null,
    })
    const input = { connection, computers, lastCrash: async () => null, userAgent: '' }
    const failed = await readReportContext(input)
    expect(failed.complete).toBe(false)
    expect(failed.clean.names).toContainEqual({ text: 'Studio Mac', as: '[computer]' })
    expect((await readReportContext(input)).complete).toBe(true)
    expect(listComputers).toHaveBeenCalledTimes(2)
  })

  it('answers in time without slow addresses, and brings them when they land', async () => {
    let land: (reaches: EngineReach[]) => void = () => undefined
    const late = new Promise<EngineReach[]>((resolve) => { land = resolve })
    const context = await readReportContext({ connection: engine(() => late), computers, lastCrash: async () => null, userAgent: '' }, 30)
    expect(context.clean.addresses).toEqual([])
    expect(context.complete).toBe(false)
    land([reach('alexs-mbp.local:7443')])
    const whole = await context.later!
    expect(whole.clean.addresses).toEqual(['alexs-mbp.local:7443'])
    expect(whole).toMatchObject({ complete: true })
    expect(whole.later).toBeUndefined()
  })

  it('keeps the addresses an earlier read knew, so a slow re-read never drops them', async () => {
    const never = () => new Promise<never>(() => undefined)
    const known = { names: [{ text: 'Old Mac', as: '[computer]' }], addresses: ['alexs-mbp.local:7443'] }
    const context = await readReportContext({ connection: engine(never), computers, known, lastCrash: async () => null, userAgent: '' }, 30)
    expect(context.clean.addresses).toEqual(['alexs-mbp.local:7443'])
    expect(context.clean.names).toEqual(expect.arrayContaining([{ text: 'Old Mac', as: '[computer]' }, { text: 'Studio Mac', as: '[computer]' }]))
  })

  it('doesn’t hold the addresses back for a slow connection line', async () => {
    const never = () => new Promise<never>(() => undefined)
    const context = await readReportContext({ connection: engine(async () => [reach('studio.tail1234.ts.net:7443')], never), computers, lastCrash: async () => null, userAgent: '' }, 30)
    expect(context.later).toBeUndefined()
    expect(context).toMatchObject({ complete: true, clean: { addresses: ['studio.tail1234.ts.net:7443'] } })
  })

  it.each([
    ['rejects', () => Promise.reject(new Error('engine gone'))],
    ['throws at once', () => { throw new Error('engine gone') }],
    ['answers something that isn’t a list', async () => ({ reaches: 'nope' })],
    ['answers a list with an unreadable entry', async () => [{ kind: 'network' }]],
    ['answers nothing', async () => undefined],
  ])('never rejects when reading the addresses %s, and says it isn’t complete', async (_how, reaches) => {
    const context = await readReportContext({ connection: engine(reaches), computers, lastCrash: async () => null, userAgent: '' }, 30)
    const whole = context.later ? await context.later : context
    expect(whole).toMatchObject({ complete: false, clean: { addresses: [] } })
  })
})

describe('when File waits for the context', () => {
  const timing = { ...REPORT_TIMING }
  beforeEach(() => { Object.assign(REPORT_TIMING, { contextMs: 40, fileWaitMs: 300 }) })
  afterEach(() => { Object.assign(REPORT_TIMING, timing) })

  type Speed = { reaches: (id: string) => Promise<unknown>; connectionInfo: (id: string) => Promise<unknown> }
  const speed = (connection: unknown) => (connection as { speedDemo: Speed }).speedDemo

  /** The fake connection's computers answer their saved ways in only when `land` is called. */
  function slowReaches(connection: unknown) {
    let land: () => void = () => undefined
    const late = new Promise<EngineReach[]>((resolve) => {
      land = () => resolve([{ kind: 'network', host: 'studio.tail1234.ts.net:7443', last: true } as EngineReach])
    })
    speed(connection).reaches = () => late
    return () => act(() => land())
  }

  function renderReportHost(connection: MousseConnection, reports: Reports, listsCache?: ListsCache) {
    function ReloadComputers() {
      const { reload, data } = useComputers()
      return <button onClick={reload}>Reload computers ({data?.length ?? 'loading'})</button>
    }
    render(
      <ConnectionProvider connection={connection} listsCache={listsCache}>
        <ReportsProvider reports={reports}>
          <ReloadComputers />
          <ReportHost />
        </ReportsProvider>
      </ConnectionProvider>,
    )
  }

  it('waits for a refreshed computer list even while the previous context is complete', async () => {
    const { server, reports } = setup()
    const connection = createFakeConnection({ signedIn: true })
    connection.listComputers = async () => []
    renderReportHost(connection, reports)
    await screen.findByRole('button', { name: 'Reload computers (0)' })
    act(() => reportError({ title: 'Request failed', message: 'No response', surface: 'thread' }))
    const sheet = await screen.findByRole('dialog', { name: 'Report a problem' })
    const title = await within(sheet).findByLabelText('Title')
    fireEvent.change(title, { target: { value: 'No response from studio.tail1234.ts.net' } })

    const land = slowReaches(connection)
    connection.listComputers = async () => [{ nodeId: 'new-studio', name: 'New Studio', kind: 'computer', online: true, enrolled: true }]
    fireEvent.click(screen.getByRole('button', { name: 'Reload computers (0)', hidden: true }))
    await screen.findByRole('button', { name: 'Reload computers (1)', hidden: true })
    fireEvent.click(within(sheet).getByRole('button', { name: 'File on GitHub' }))
    await within(sheet).findByRole('button', { name: 'Checking…' })
    expect(server.requests).toHaveLength(0)
    await land()
    await within(sheet).findByText(/Some details were taken out/)
    expect(title).toHaveValue('No response from [address]')
    expect(server.requests).toHaveLength(0)
    fireEvent.click(within(sheet).getByRole('button', { name: 'File on GitHub' }))
    await screen.findByText(/Reported ·/)
    expect(server.requests).toHaveLength(1)
  })

  it.each(['pending', 'failed'] as const)('holds while a %s refresh retains the previous computer list', async (refresh) => {
    const { server, reports } = setup()
    const connection = createFakeConnection({ signedIn: true })
    connection.listComputers = async () => []
    renderReportHost(connection, reports)
    await screen.findByRole('button', { name: 'Reload computers (0)' })
    act(() => reportError({ title: 'Request failed', message: 'No response', surface: 'thread' }))
    const sheet = await screen.findByRole('dialog', { name: 'Report a problem' })
    const title = await within(sheet).findByLabelText('Title')
    fireEvent.change(title, { target: { value: 'Synthetic connection failure' } })
    fireEvent.click(within(sheet).getByRole('checkbox', { name: /Include diagnostics/ }))
    connection.listComputers = refresh === 'pending'
      ? () => new Promise(() => undefined)
      : async () => { throw new Error('Synthetic list failure') }
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Reload computers (0)', hidden: true })))
    fireEvent.click(within(sheet).getByRole('button', { name: 'File on GitHub' }))
    await within(sheet).findByText(STILL_READING_TEXT)
    expect(server.requests).toHaveLength(0)
    fireEvent.click(within(sheet).getByRole('button', { name: 'Send without computer details' }))
    expect(within(sheet).queryByLabelText('Diagnostics that will be added')).toBeNull()
    expect(server.requests).toHaveLength(0)
    fireEvent.click(within(sheet).getByRole('button', { name: 'File on GitHub' }))
    await screen.findByText(/Reported ·/)
    expect(server.requests).toHaveLength(1)
    expect(server.requests[0].body.body).not.toContain('Diagnostics')
  })

  it('redacts an edited preview of a path-like title with mixed address redactions when the thread arrives late', async () => {
    const { server, reports } = setup()
    const connection = createFakeConnection({ signedIn: true })
    const privateTitle = 'Build /Users/demo/quartz-lab on studio.example.test and 192.0.2.71:7443'
    const earlyTitle = 'Build ~/quartz-lab on [address] and [ip]:7443'
    const first: Computer = { nodeId: 'first-node', name: 'Synthetic first computer', kind: 'computer', online: false, enrolled: true }
    const second: Computer = { nodeId: 'second-node', name: 'Synthetic second computer', kind: 'computer', online: false, enrolled: true }
    let load: (computers: Computer[]) => void = () => undefined
    const pending = new Promise<Computer[]>((resolve) => { load = resolve })
    connection.listComputers = async () => [first]
    speed(connection).reaches = async (nodeId) => [{ kind: 'network', host: nodeId === first.nodeId ? 'studio.example.test' : '192.0.2.71:7443', last: true }]
    renderReportHost(connection, reports, {
      read: (_account, nodeId) => nodeId === first.nodeId ? undefined : ({ projects: [], chats: [], bots: [], status: {}, receivedAt: 0,
        threads: [{ id: 'synthetic-thread', title: privateTitle, createdAt: 0, updatedAt: 0, order: 0, pinned: false, settled: true, started: true }],
      }),
      readChanges: () => ({}), writeChanges: () => undefined, write: () => undefined, remove: () => undefined, clearAccount: () => undefined,
    })
    act(() => reportError({ title: privateTitle, message: 'Synthetic failure', surface: 'thread' }))
    const sheet = await screen.findByRole('dialog', { name: 'Report a problem' })
    const title = await within(sheet).findByLabelText('Title')
    const details = within(sheet).getByLabelText('Details')
    await waitFor(() => expect(title).toHaveValue(earlyTitle))
    fireEvent.change(details, { target: { value: `Seen in ${earlyTitle}` } })
    connection.listComputers = () => pending
    fireEvent.click(screen.getByRole('button', { name: 'Reload computers (1)', hidden: true }))
    fireEvent.click(within(sheet).getByRole('button', { name: 'File on GitHub' }))
    await within(sheet).findByRole('button', { name: 'Checking…' })
    await act(() => load([first, second]))
    await within(sheet).findByText(/Some details were taken out/)
    expect(title).toHaveValue('[thread]')
    expect(details).toHaveValue('Seen in [thread]')
    expect(server.requests).toHaveLength(0)
    fireEvent.click(within(sheet).getByRole('button', { name: 'File on GitHub' }))
    await screen.findByText(/Reported ·/)
    expect(server.requests[0].body).toMatchObject({ title: '[thread]', body: expect.stringMatching(/^Seen in \[thread\]\n\n<!--/) })
    expect(JSON.stringify(server.requests[0].body)).not.toMatch(/quartz-lab|studio\.example\.test|192\.0\.2\.71/)
  })

  it.each(['before fallback', 'after fallback', 'during request preparation'] as const)('uses an address read %s while another computer never answers', async (when) => {
    let markSaving: () => void = () => undefined
    let finishSaving: () => void = () => undefined
    const saving = new Promise<void>((resolve) => { markSaving = resolve })
    const saved = new Promise<void>((resolve) => { finishSaving = resolve })
    const { server, reports } = setup({}, undefined, async () => {
      if (when !== 'during request preparation') return
      markSaving()
      await saved
    })
    const connection = createFakeConnection({ signedIn: true })
    const first: Computer = { nodeId: 'first-node', name: 'Synthetic first computer', kind: 'computer', online: false, enrolled: true }
    const second = { ...first, nodeId: 'second-node', name: 'Synthetic second computer' }
    connection.listComputers = async () => [first, second]
    let deliver: (value: unknown) => void = () => undefined
    const partial = when === 'before fallback'
      ? Promise.resolve([{ host: 'studio.example.test:7443', kind: 'network', last: true }])
      : new Promise((resolve) => { deliver = resolve })
    speed(connection).reaches = (id) => id === first.nodeId ? partial : new Promise(() => undefined)
    renderReportHost(connection, reports)
    act(() => reportError({ title: 'Connection failed', message: 'Sample error', surface: 'thread' }))
    const sheet = await screen.findByRole('dialog', { name: 'Report a problem' })
    const details = await within(sheet).findByLabelText('Details')
    fireEvent.change(details, { target: { value: 'Synthetic error at studio.example.test:7443.' } })
    fireEvent.click(within(sheet).getByRole('button', { name: 'File on GitHub' }))
    await within(sheet).findByText(STILL_READING_TEXT)
    fireEvent.click(within(sheet).getByRole('button', { name: 'Send without computer details' }))
    if (when === 'during request preparation') {
      fireEvent.click(within(sheet).getByRole('button', { name: 'File on GitHub' }))
      await saving
      await act(() => deliver([{ host: 'studio.example.test:7443', kind: 'network', last: true }]))
      await act(() => finishSaving())
      await within(sheet).findByText(/Some details were taken out/)
    }
    if (when === 'after fallback') {
      await act(() => deliver([{ host: 'studio.example.test:7443', kind: 'network', last: true }]))
      fireEvent.click(within(sheet).getByRole('button', { name: 'File on GitHub' }))
      await within(sheet).findByText(/Some details were taken out/)
    }
    expect(details).toHaveValue('Synthetic error at [address].')
    expect(server.requests).toHaveLength(0)
    fireEvent.click(within(sheet).getByRole('button', { name: 'File on GitHub' }))
    await within(sheet).findByText(/Reported ·/)
    expect(server.requests[0].body.body).toMatch(/^Synthetic error at \[address\]\.\n\n<!--/)
  })

  it('takes late addresses out of a draft nobody has touched when they land', async () => {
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

  it('waits for late addresses, then shows what they took out before anything goes', async () => {
    const { server, reports } = setup()
    const { connection } = renderApp({ signedIn: true, routes: SETTINGS, reports })
    const land = slowReaches(connection)
    const sheet = await openReportAProblem()
    fireEvent.change(await within(sheet).findByLabelText('Title'), { target: { value: 'Slow from studio.tail1234.ts.net' } })
    fireEvent.click(within(sheet).getByRole('button', { name: 'File on GitHub' }))
    expect(await within(sheet).findByRole('button', { name: 'Checking…' })).toBeDisabled()
    // Cancel still works while File waits.
    expect(within(sheet).getByRole('button', { name: 'Cancel' })).toBeEnabled()
    await land()
    expect(await within(sheet).findByText(/Some details were taken out/)).toBeInTheDocument()
    expect(within(sheet).getByLabelText('Title')).toHaveValue('Slow from [address]')
    expect(server.requests).toHaveLength(0)
    fireEvent.click(within(sheet).getByRole('button', { name: 'File on GitHub' }))
    await screen.findByText(/Reported ·/)
    expect(JSON.stringify(server.requests[0].body)).not.toContain('tail1234')
  })

  it('shows diagnostics that changed during the wait, and sends only on a second press', async () => {
    const { server, reports } = setup()
    const { connection } = renderApp({ signedIn: true, routes: SETTINGS, reports })
    const land = slowReaches(connection)
    const sheet = await openReportAProblem()
    fireEvent.change(await within(sheet).findByLabelText('Title'), { target: { value: 'Slow to connect' } })
    fireEvent.click(within(sheet).getByRole('checkbox', { name: /Include diagnostics/ }))
    const before = within(sheet).getByLabelText('Diagnostics that will be added').textContent
    fireEvent.click(within(sheet).getByRole('button', { name: 'File on GitHub' }))
    await within(sheet).findByRole('button', { name: 'Checking…' })
    await land()
    expect(await within(sheet).findByText('The diagnostics changed while they were read. Check them and send again.')).toBeInTheDocument()
    expect(server.requests).toHaveLength(0)
    const after = within(sheet).getByLabelText('Diagnostics that will be added').textContent
    expect(after).not.toBe(before)
    expect(after).toContain('Connection:')
    fireEvent.click(within(sheet).getByRole('button', { name: 'File on GitHub' }))
    await screen.findByText(/Reported ·/)
    expect(server.requests).toHaveLength(1)
    expect(server.requests[0].body.body).toContain(after)
  })

  it('holds when the addresses never come, then can send without the computers’ details, shown first', async () => {
    const { server, reports } = setup()
    const { connection } = renderApp({ signedIn: true, routes: SETTINGS, reports })
    slowReaches(connection)
    const sheet = await openReportAProblem()
    fireEvent.change(await within(sheet).findByLabelText('Title'), { target: { value: 'Slow on Studio Mac' } })
    fireEvent.click(within(sheet).getByRole('checkbox', { name: /Include diagnostics/ }))
    fireEvent.click(within(sheet).getByRole('button', { name: 'File on GitHub' }))
    expect(await within(sheet).findByText(STILL_READING_TEXT)).toBeInTheDocument()
    expect(within(sheet).getByRole('button', { name: 'File on GitHub' })).toBeEnabled()
    expect(server.requests).toHaveLength(0)
    // The way out: the computers' details and the diagnostics are left out, and the cleaned text is shown again.
    fireEvent.click(within(sheet).getByRole('button', { name: 'Send without computer details' }))
    expect(within(sheet).getByText(/Your computers’ details are left out, and so are the diagnostics/)).toBeInTheDocument()
    expect(within(sheet).getByLabelText('Title')).toHaveValue('Slow on [computer]')
    expect(within(sheet).getByRole('checkbox', { name: /Include diagnostics/ })).not.toBeChecked()
    expect(within(sheet).getByRole('checkbox', { name: /Include diagnostics/ })).toBeDisabled()
    expect(server.requests).toHaveLength(0)
    fireEvent.click(within(sheet).getByRole('button', { name: 'File on GitHub' }))
    await screen.findByText(/Reported ·/)
    expect(server.requests[0].body).toMatchObject({ title: 'Slow on [computer]' })
    expect(server.requests[0].body.body).not.toContain('Diagnostics')
  })

  it('holds when reading the addresses fails, and goes back to editing', async () => {
    const { server, reports } = setup()
    const { connection } = renderApp({ signedIn: true, routes: SETTINGS, reports })
    speed(connection).reaches = async () => { throw new Error('engine gone') }
    const sheet = await openReportAProblem()
    fireEvent.change(await within(sheet).findByLabelText('Title'), { target: { value: 'Voice stops' } })
    fireEvent.click(within(sheet).getByRole('button', { name: 'File on GitHub' }))
    expect(await within(sheet).findByText(STILL_READING_TEXT)).toBeInTheDocument()
    expect(within(sheet).getByLabelText('Title')).toBeEnabled()
    expect(server.requests).toHaveLength(0)
  })

  it('sends nothing when Cancel is pressed while File waits', async () => {
    const { server, reports } = setup()
    const { connection } = renderApp({ signedIn: true, routes: SETTINGS, reports })
    const land = slowReaches(connection)
    const sheet = await openReportAProblem()
    fireEvent.change(await within(sheet).findByLabelText('Title'), { target: { value: 'Voice stops' } })
    fireEvent.click(within(sheet).getByRole('button', { name: 'File on GitHub' }))
    await within(sheet).findByRole('button', { name: 'Checking…' })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Report a problem' })).toBeNull())
    await land()
    expect(server.requests).toHaveLength(0)
  })
})

describe('your reports', () => {
  async function fileOne(reports: Reports) {
    await reports.file({ title: 'Voice stops', body: 'It stops.\n\n<!-- mousse-sig-0123456789ab -->', signature: 'mousse-sig-0123456789ab' })
  }

  it('says so when a report went but couldn’t be added to Your reports', () => {
    render(<ReportOutcome outcome={{ status: 'filed', number: 412, url: 'https://github.com/mousse-agent/mousse-client/issues/412', listingPending: 'synthetic-filing' }} />)
    expect(screen.getByRole('status')).toHaveTextContent('Reported · #412')
    expect(screen.getByRole('status')).toHaveTextContent('The report was confirmed. Save it to Your reports so you can revoke it from this phone.')
  })

  it('lets the person finish saving a confirmed report without sending it again', async () => {
    const { reports, server, list } = setup()
    const write = list.write
    list.write = async () => { throw new Error('Synthetic preferences failure') }
    renderApp({ signedIn: true, routes: SETTINGS, reports })
    const sheet = await openReportAProblem()
    fireEvent.change(await within(sheet).findByLabelText('Title'), { target: { value: 'Synthetic problem' } })
    fireEvent.click(within(sheet).getByRole('button', { name: 'File on GitHub' }))
    const save = await within(sheet).findByRole('button', { name: 'Save to Your reports' })
    expect(within(sheet).getByRole('status')).toHaveTextContent('Reported · #412')
    list.write = write
    fireEvent.click(save)
    expect(await within(sheet).findByText(/You can find or revoke it in Settings/)).toBeInTheDocument()
    expect(server.requests).toHaveLength(1)
    expect(await reports.list()).toMatchObject([{ number: 412 }])
  })

  it('says what Revoke does to the issue, and that it stays open while this phone’s own +1 is there', () => {
    const entry = (id: string, existing?: boolean): FiledReport => ({ id, number: 412, title: 'Voice stops', signature: 'mousse-sig-0123456789ab', filedAt: '2026-12-17T10:00:00Z', ...(existing ? { existing } : {}) })
    const filed = entry('a'.repeat(24))
    const plusOne = entry('b'.repeat(24), true)
    expect(revokeText(filed, [filed])).toBe('The issue is closed on GitHub as not planned, unless others added a +1 to it.')
    expect(revokeText(filed, [plusOne, filed])).toBe('This phone also added a +1 to #412, so the issue stays open until you revoke that too, and no one else added one.')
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
    ['missing' as const, 'Mousse doesn’t know #412 any more, so there is nothing to revoke from here. Remove from list forgets this phone’s key for it, so it can’t be revoked from this phone after.'],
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
    const remove = await within(confirm).findByRole('button', { name: 'Remove from list' })
    // Said plainly before Remove: the key goes, and it can't be revoked after.
    expect(confirm).toHaveTextContent('Remove from list forgets this phone’s key for it, so it can’t be revoked from this phone after.')
    fireEvent.click(remove)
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
