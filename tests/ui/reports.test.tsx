import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Reports, type ReportListStorage, type ReportTokenStorage } from '../../src/reports/filedReports'
import { createFakeReportsServer, type FakeReportsOptions } from '../../src/ui/dev/fakePlus'
import { reportError, resetReports } from '../../src/ui/reports/reportStore'
import { ReportOutcome, retryText } from '../../src/ui/reports/ReportSheet'
import { Timeline } from '../../src/ui/timeline/Timeline'
import type { ChatItem } from '../../src/connection/types'
import { installMatchMedia, renderApp } from './helpers'

function setup(options: FakeReportsOptions = {}) {
  const server = createFakeReportsServer(options)
  let text: string | null = null
  const tokens = new Map<number, string>()
  const list: ReportListStorage = { read: async () => text, write: async (next) => { text = next } }
  const tokenStorage: ReportTokenStorage = {
    get: async (number) => tokens.get(number) ?? null,
    set: async (number, token) => { tokens.set(number, token) },
    remove: async (number) => { tokens.delete(number) },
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
    expect(url.searchParams.get('body')).toMatch(/^It stops after a minute\.\n\n<!-- mousse-sig-[0-9a-f]{12} -->$/)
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
})

describe('your reports', () => {
  async function fileOne(reports: Reports) {
    await reports.file({ title: 'Voice stops', body: 'It stops.\n\n<!-- mousse-sig-0123456789ab -->', signature: 'mousse-sig-0123456789ab' })
  }

  it('lists the reports filed here, and Revoke takes one back after asking (200)', async () => {
    const { server, reports, tokens } = setup()
    await fileOne(reports)
    renderApp({ signedIn: true, routes: [...SETTINGS, { name: 'reports' }], reports })
    const list = await screen.findByRole('list', { name: 'Your reports' })
    expect(list).toHaveTextContent('Voice stops')
    expect(list).toHaveTextContent('#412')
    fireEvent.click(within(list).getByRole('button', { name: 'Revoke #412' }))
    const confirm = await screen.findByRole('dialog', { name: 'Revoke this report?' })
    expect(confirm).toHaveTextContent('The issue is closed on GitHub as not planned.')
    fireEvent.click(within(confirm).getByRole('button', { name: 'Revoke' }))
    expect(await screen.findByText('Report #412 revoked.')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByText('No reports yet.')).toBeInTheDocument())
    expect(server.issues.get(412)!.open).toBe(false)
    expect(tokens.size).toBe(0)
  })

  it.each([
    ['forbidden' as const, 'Mousse didn’t accept this phone’s key for #412, so the report stays as it is.'],
    ['missing' as const, 'Mousse doesn’t know #412 any more, so there is nothing to revoke from here.'],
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
