import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { App } from '../../src/ui/App'
import { PlusProvider, usePlus } from '../../src/ui/hooks/plus'
import { EngineMousseConnection } from '../../src/connection/engineConnection'
import type { BootStorage } from '../../src/connection/bootCache'
import type { SessionLink } from '../../src/net/session'
import type { MousseNetPluginInterface, PlusStatus } from '../../src/net/engine/contract'
import { createFakePlus, fakePlusFromQuery } from '../../src/ui/dev/fakePlus'
import { resetPlusAddressCache, setPlusAddress } from '../../src/plus/plusAddress'
import * as native from '../../src/ui/groups/native'
import { groupCreationPreview } from './groupCreationPreview'
import { installMatchMedia, renderApp } from './helpers'
import { plusLinked } from '../../src/net/engine/contract'
import { pairLinks } from '../../src/ui/links/pairLinks'

const browser = vi.hoisted(() => ({ open: vi.fn(async (_options: { url: string }) => undefined), close: vi.fn(async () => undefined) }))
vi.mock('@capacitor/browser', () => ({ Browser: browser }))
const forgetUnsent = vi.hoisted(() => vi.fn())
vi.mock('../../src/ui/groups/unsentStore', async original => ({ ...await original<typeof import('../../src/ui/groups/unsentStore')>(), forgetUnsent }))

/** Settings › Account, over Settings. */
const ACCOUNT = [{ name: 'home' as const }, { name: 'settings' as const }, { name: 'settings' as const, page: 'account' as const }]

beforeEach(() => {
  installMatchMedia()
  browser.open.mockClear()
})
afterEach(() => {
  setPlusAddress('')
  resetPlusAddressCache()
})

function memoryStorage(): BootStorage {
  const data = new Map<string, string>()
  return { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v), removeItem: (k) => void data.delete(k) }
}

/** An engine connection whose plugin answers Plus as `plusStatus` says (or not at all). */
function engineApp(plusStatus: (() => Promise<PlusStatus>) | 'none') {
  const plugin = {
    start: vi.fn(async () => ({ protocol: '1.4', minor: 4, bytePath: { url: 'ws://127.0.0.1:1/bytes', token: 't', port: 1 } })),
    stop: vi.fn(async () => undefined),
    engineProtocol: vi.fn(async () => ({ protocol: '1.4', minor: 4 })),
    listComputers: vi.fn(async () => ({ revision: 1, computers: [] })),
    parsePairingInput: vi.fn(),
    startPairing: vi.fn(),
    pairWithIp: vi.fn(),
    cancelPairing: vi.fn(),
    onForeground: vi.fn(), onBackground: vi.fn(), onNetworkChange: vi.fn(),
    perfSpans: vi.fn(async () => ({ spans: [] })),
    plusStatus: plusStatus === 'none'
      ? vi.fn(async () => { throw Object.assign(new Error('not implemented'), { code: 'UNIMPLEMENTED' }) })
      : vi.fn(plusStatus),
    addListener: vi.fn(async () => ({ remove: async () => undefined })),
  }
  const connection = new EngineMousseConnection({
    plugin: plugin as unknown as MousseNetPluginInterface,
    openSessionLink: async () => ({}) as SessionLink,
    bootStorage: memoryStorage(),
    threadCache: null,
  })
  render(<App connection={connection} />)
  return plugin
}

describe('the first screen', () => {
  it('signs in with Mousse ID, shows Signed in until Continue, then opens the app', async () => {
    const plus = createFakePlus()
    renderApp({ plus })
    expect(await screen.findByRole('heading', { name: 'Your computers, anywhere.' })).toBeInTheDocument()
    expect(screen.queryByText(/Mousse Plus/)).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with Mousse ID' }))
    await screen.findByRole('heading', { name: 'Finish in your browser' })
    expect(browser.open).toHaveBeenCalledWith({ url: 'https://dash.mousse.work/link/r/demo#v=demo' })
    act(() => plus.finish('approved'))
    expect(await screen.findByRole('heading', { name: 'Signed in to Mousse ID' })).toBeInTheDocument()
    // The status now says linked; the screen stays until Continue.
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(screen.queryByRole('button', { name: 'Settings' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    expect(await screen.findByRole('button', { name: 'Settings' })).toBeInTheDocument()
  })

  it('goes straight in when the phone is already signed in to Mousse ID', async () => {
    renderApp({ plus: createFakePlus({ linked: true }) })
    expect(await screen.findByRole('button', { name: 'Settings' })).toBeInTheDocument()
  })

  it('on the engine, offers pairing with a code instead, and Back returns to sign-in', async () => {
    engineApp(async () => ({ state: 'unlinked', fetchedAt: 0 }))
    fireEvent.click(await screen.findByRole('button', { name: 'Pair with a code instead' }))
    expect(await screen.findByRole('heading', { name: 'Pair a computer' })).toBeInTheDocument()
    expect(screen.queryByText(/Mousse Plus/)).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(await screen.findByRole('button', { name: 'Sign in with Mousse ID' })).toBeInTheDocument()
  })

  it('a pairing link that opened the app goes to pairing, not sign-in', async () => {
    pairLinks.open('mousse://pair#code1')
    const plugin = engineApp(async () => ({ state: 'unlinked', fetchedAt: 0 }))
    plugin.parsePairingInput.mockResolvedValue({ kind: 'link', requiresCode: true })
    expect(await screen.findByLabelText('Pairing code')).toBeInTheDocument()
    expect(plugin.parsePairingInput).toHaveBeenCalledWith({ raw: 'mousse://pair#code1' })
    expect(screen.queryByRole('button', { name: 'Sign in with Mousse ID' })).not.toBeInTheDocument()
  })

  it('offers Groups beside idle pairing when Plus is unavailable and keeps pairing exclusive once started', async () => {
    const { session } = groupCreationPreview()
    const listen = vi.fn(async () => () => {})
    const source = vi.spyOn(native, 'nativeGroups').mockReturnValue({ session: async () => session, listen })
    try {
      const plugin = engineApp('none')
      fireEvent.click(await screen.findByRole('button', { name: 'Open Groups' }))
      await screen.findByRole('button', { name: 'New Group' })
      fireEvent.click(screen.getByRole('button', { name: 'Back to start' }))
      expect(screen.getByRole('heading', { name: 'Pair a computer' })).toBeVisible()
      expect(plugin.startPairing).not.toHaveBeenCalled()
      fireEvent.click(screen.getByRole('button', { name: 'Paste link' }))
      plugin.parsePairingInput.mockResolvedValue({ kind: 'link', requiresCode: true })
      fireEvent.change(screen.getByLabelText('Pairing link'), { target: { value: 'sample' } })
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
      await screen.findByLabelText('Pairing code')
      expect(screen.queryByRole('button', { name: 'Open Groups' })).toBeNull()
      expect(listen).toHaveBeenCalledOnce()
    } finally {
      source.mockRestore()
    }
  })

  it('on an engine build with no Plus calls, offers pairing alone', async () => {
    engineApp('none')
    expect(await screen.findByRole('heading', { name: 'Pair a computer' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Sign in with Mousse ID' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Back' })).not.toBeInTheDocument()
    expect(screen.queryByText(/Mousse Plus/)).not.toBeInTheDocument()
  })
})

describe('the account email in Settings › Account', () => {
  it('is scrambled and blurred until the eye is tapped, and hidden again on the way out of the app', async () => {
    const plus = createFakePlus({ linked: true })
    renderApp({ signedIn: true, plus, routes: ACCOUNT })
    const email = await screen.findByTestId('account-email')
    expect(email).toHaveTextContent('al•••@e•••.com')
    expect(email).toHaveClass('m-email__text--hidden')
    expect(email).toHaveAccessibleName('Email hidden')
    expect(document.body).not.toHaveTextContent('alex.morgan@example.com')

    fireEvent.click(screen.getByRole('button', { name: 'Show email' }))
    expect(screen.getByTestId('account-email')).toHaveTextContent('alex.morgan@example.com')
    expect(screen.getByTestId('account-email')).not.toHaveClass('m-email__text--hidden')
    expect(screen.getByRole('button', { name: 'Hide email' })).toHaveAttribute('aria-pressed', 'true')

    // The app goes to the background: hidden again.
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    visibility.mockRestore()
    expect(screen.getByTestId('account-email')).toHaveTextContent('al•••@e•••.com')

    // Shown, then Hide email.
    fireEvent.click(screen.getByRole('button', { name: 'Show email' }))
    fireEvent.click(screen.getByRole('button', { name: 'Hide email' }))
    expect(screen.getByTestId('account-email')).toHaveTextContent('al•••@e•••.com')
  })

  it('is hidden again after leaving the page and coming back', async () => {
    const plus = createFakePlus({ linked: true })
    renderApp({ signedIn: true, plus, routes: ACCOUNT })
    fireEvent.click(await screen.findByRole('button', { name: 'Show email' }))
    expect(screen.getByTestId('account-email')).toHaveTextContent('alex.morgan@example.com')
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    // Settings names the account by its Mousse ID, with no email on it at all.
    const card = await screen.findByTestId('account-card')
    expect(card).toHaveTextContent(/alex.*Renews (1 Jan|Jan 1).*Plus/)
    expect(screen.queryByTestId('account-email')).not.toBeInTheDocument()
    fireEvent.click(card)
    expect(await screen.findByTestId('account-email')).toHaveTextContent('al•••@e•••.com')
    expect(document.body).not.toHaveTextContent('alex.morgan@example.com')
  })
})

describe('Settings › Account with Mousse ID', () => {
  it('shows the email, plan and dashboard, and Sign out unlinks the phone', async () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    const plus = createFakePlus({ linked: true, plan: 'active' })
    renderApp({ signedIn: true, plus, routes: ACCOUNT })
    const account = await screen.findByTestId('plus-account')
    // The account by its Mousse ID and picture; the email shows here, in Settings › Account, only.
    expect(await within(account).findByText('alex')).toBeInTheDocument()
    expect(account).toHaveTextContent('al•••@e•••.com')
    expect(within(account).queryByText('alex.morgan@example.com')).not.toBeInTheDocument()
    expect(within(account).getByTestId('plus-profile')).toHaveTextContent('ID and picture')
    expect(within(account).getByTestId('plus-plan')).toHaveTextContent(/^PlanActive · renews/)
    expect(within(account).queryByText('Mousse Plus')).not.toBeInTheDocument()
    fireEvent.click(within(account).getByRole('button', { name: /Manage in dashboard/ }))
    expect(open).toHaveBeenCalledWith('https://dash.mousse.work', '_blank', 'noopener,noreferrer')

    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    await waitFor(() => expect(plus.calls).toContain('unlink'))
    // A legacy session keeps the app open here: back home.
    expect(await screen.findByRole('button', { name: 'Settings' })).toBeInTheDocument()
    open.mockRestore()
  })

  it('after Sign out with nothing else to go on, goes back to the first screen', async () => {
    const plus = createFakePlus({ linked: true })
    renderApp({ plus, routes: ACCOUNT })
    fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }))
    expect(await screen.findByRole('button', { name: 'Sign in with Mousse ID' })).toBeInTheDocument()
  })

  it('signs out only the account shown: after a switch to another Plus URL it says so and unlinks nothing', async () => {
    const plus = createFakePlus({ linked: true })
    renderApp({ signedIn: true, plus, routes: ACCOUNT })
    await screen.findByTestId('plus-account')
    // A code the browser brought back switched the engine to another Plus URL, after Settings read its status.
    await plus.open('https://plus.example.test')
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    expect(await screen.findByText(/switched to another address/)).toBeInTheDocument()
    expect((await plus.status()).state).toBe('connected')
  })

  it('says when Sign out failed and stays signed in', async () => {
    const plus = createFakePlus({ linked: true })
    plus.unlink = async () => { throw Object.assign(new Error('x'), { code: 'unreachable' }) }
    renderApp({ signedIn: true, plus, routes: ACCOUNT })
    await screen.findByTestId('plus-account')
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    expect(await screen.findByText(/Couldn’t sign out/)).toBeInTheDocument()
    expect(screen.getByTestId('plus-account')).toHaveTextContent('al•••@e•••.com')
  })

  it('a phone that came in by pairing signs in from Settings', async () => {
    const plus = createFakePlus()
    renderApp({ signedIn: true, plus, routes: [{ name: 'home' }, { name: 'settings' }] })
    // One quiet card: the app needs no account.
    expect(await screen.findByRole('region', { name: 'Account' })).toHaveTextContent('No account needed')
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with Mousse ID' }))
    expect(await screen.findByRole('heading', { name: 'Finish in your browser' })).toBeInTheDocument()
    expect(plus.calls).toContain('linkStart')
    act(() => plus.finish('approved'))
    fireEvent.click(await screen.findByRole('button', { name: 'Continue' }))
    expect(await screen.findByTestId('account-card')).toHaveTextContent('alex')
  })

  it('after a sign-in from Settings that sent no event, shows the account on return', async () => {
    const plus = createFakePlus()
    const silent = { ...plus, onChanged: () => () => undefined }
    renderApp({ signedIn: true, plus: silent, routes: [{ name: 'home' }, { name: 'settings' }] })
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in with Mousse ID' }))
    await screen.findByRole('heading', { name: 'Finish in your browser' })
    plus.finish('approved')
    // No event: the screen finds out by reading the status.
    fireEvent.click(await screen.findByRole('button', { name: 'Continue' }, { timeout: 4000 }))
    expect(await screen.findByTestId('account-card')).toHaveTextContent('alex')
  })

  it('About › Advanced sets the Mousse ID address, with no old Mousse ID server field', async () => {
    renderApp({ signedIn: true, plus: createFakePlus({ linked: true }), routes: [{ name: 'home' }, { name: 'settings', page: 'about' }] })
    fireEvent.click(await screen.findByRole('button', { name: 'Advanced' }))
    const field = await screen.findByLabelText('Mousse ID address')
    expect(field).toHaveValue('')
    expect(field).toHaveAttribute('placeholder', 'https://api.mousse.work')
    expect(screen.queryByText('Mousse ID server')).not.toBeInTheDocument()
  })
})

describe('the ?plus demo route', () => {
  it('walks sign-in, the app, the Settings card and Sign out', async () => {
    expect(fakePlusFromQuery('?signedIn')).toBeUndefined()
    const plus = fakePlusFromQuery('?plus')!
    renderApp({ plus })
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in with Mousse ID' }))
    await screen.findByRole('heading', { name: 'Finish in your browser' })
    act(() => plus.finish('approved'))
    fireEvent.click(await screen.findByRole('button', { name: 'Continue' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Settings' }))
    fireEvent.click(await screen.findByTestId('account-card'))
    expect(await screen.findByTestId('plus-account')).toHaveTextContent('al•••@e•••.com')
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    expect(await screen.findByRole('heading', { name: 'Your computers, anywhere.' })).toBeInTheDocument()
  })
})

describe('the Plus status', () => {
  it('keeps the newest read when reads finish out of order', async () => {
    const plus = createFakePlus({ linked: true })
    const pending: Array<(status: PlusStatus) => void> = []
    const api = { ...plus, status: () => new Promise<PlusStatus>((resolve) => pending.push(resolve)) }
    let refresh!: () => Promise<void>
    function Probe() {
      const state = usePlus()
      refresh = state.refresh
      return <p data-testid="linked">{state.status === undefined ? 'reading' : String(plusLinked(state.status))}</p>
    }
    render(<PlusProvider api={api}><Probe /></PlusProvider>)
    await waitFor(() => expect(pending).toHaveLength(1))
    act(() => void refresh())
    await waitFor(() => expect(pending).toHaveLength(2))
    // The newer read (after a sign-out) lands first; the older one (still linked) lands after it.
    await act(async () => pending[1]({ state: 'unlinked', fetchedAt: 0 }))
    await act(async () => pending[0]({ state: 'connected', fetchedAt: 0 }))
    expect(screen.getByTestId('linked')).toHaveTextContent('false')
  })

  it('deletes the unsent Group messages on this phone after a sign-out or another account, not while Plus can’t be opened', async () => {
    const url = 'https://plus.example.test', one: PlusStatus = { state: 'connected', url, linkedAccount: 'one', fetchedAt: 0 }
    let status = one, refresh!: () => Promise<void>
    function Probe() {
      refresh = usePlus().refresh
      return null
    }
    render(<PlusProvider api={{ ...createFakePlus({ linked: true }), status: async () => status }}><Probe /></PlusProvider>)
    forgetUnsent.mockClear()
    const becomes = async (next: PlusStatus) => {
      status = next
      await act(() => refresh())
      return forgetUnsent.mock.calls.splice(0).flat()
    }
    expect(await becomes({ state: 'unlinked', fetchedAt: 0 })).toEqual([])
    expect(await becomes(one)).toEqual([])
    expect(await becomes({ ...one, linkedAccount: 'two' })).toEqual(['groups:hosted'])
    expect(await becomes({ state: 'unlinked', url, fetchedAt: 0 })).toEqual(['groups:hosted'])
  })
})

describe('Manage in dashboard', () => {
  it('follows the Plus the account is linked to, not the address kept for the next sign-in', async () => {
    setPlusAddress('https://plus.example.test')
    renderApp({ signedIn: true, plus: createFakePlus({ linked: true }), routes: ACCOUNT })
    await screen.findByTestId('plus-account')
    expect(screen.getByRole('button', { name: /Manage in dashboard/ })).toBeInTheDocument()
  })

  it('is not offered for an account on another Plus', async () => {
    const plus = createFakePlus({ linked: true })
    await plus.open('https://plus.example.test')
    renderApp({ signedIn: true, plus, routes: ACCOUNT })
    await screen.findByTestId('plus-account')
    expect(screen.queryByRole('button', { name: /Manage in dashboard/ })).not.toBeInTheDocument()
  })
})
