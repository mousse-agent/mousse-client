import { EngineMousseConnection } from '../../src/connection/engineConnection'
import type { MousseNetPluginInterface, PeerConnectionState } from '../../src/net/engine/contract'
import { App } from '../../src/ui/App'
import { ConnectionRoutes } from '../../src/ui/screens/ConnectionRoutes'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { FakeMousseConnection } from '../../src/ui/dev/fakeConnection'
import { sendModeWhileReplying, setSendModeWhileReplying } from '../../src/ui/lib/composerPrefs'
import { installMatchMedia, renderApp } from './helpers'

describe('settings', () => {
  beforeEach(() => installMatchMedia())

  it('is one short page: a card only for an account, no list of devices, and the rare things behind About', async () => {
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'settings' }] })

    // This build has no Mousse ID: no account card.
    expect(screen.queryByText(/Mousse Plus/)).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Account' })).not.toBeInTheDocument()
    // The devices are one row with how many are there; they open on a page of their own.
    fireEvent.click(await screen.findByRole('button', { name: 'Devices 2 online' }))
    const devices = await screen.findByRole('region', { name: 'Devices' })
    expect(within(devices).getByText('Studio Mac')).toBeInTheDocument()
    expect(screen.queryByText('Travel laptop')).not.toBeInTheDocument()
    const offline = screen.getByRole('button', { name: '1 offline' })
    expect(offline).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(offline)
    expect(within(await screen.findByRole('region', { name: 'Offline' })).getByRole('button', { name: 'Travel laptop 3 days ago' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))

    fireEvent.click(await screen.findByRole('button', { name: /^About/ }))
    expect(await screen.findByRole('button', { name: 'Your reports' })).toBeInTheDocument()
    expect(screen.queryByText(/Mousse Plus|Mousse ID server|Account id/)).not.toBeInTheDocument()
  })

  it('changes the theme on its row, and the accent in a small menu that Escape and a tap outside close', async () => {
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'settings' }] })

    const theme = screen.getByRole('radiogroup', { name: 'Theme' })
    fireEvent.click(within(theme).getByRole('radio', { name: 'Light' }))
    expect(within(theme).getByRole('radio', { name: 'Light' })).toBeChecked()
    expect(document.documentElement.dataset.theme).toBe('light')
    fireEvent.click(within(theme).getByRole('radio', { name: 'Dark' }))

    const accent = screen.getByRole('button', { name: 'Accent Purple' })
    accent.focus()
    fireEvent.click(accent)
    const colours = screen.getByRole('radiogroup', { name: 'Accent' })
    fireEvent.click(within(colours).getByRole('radio', { name: 'Teal' }))
    expect(within(colours).getByRole('radio', { name: 'Teal' })).toBeChecked()
    // It stays open, to try another; Escape closes it, and the row has the focus again.
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('radiogroup', { name: 'Accent' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Accent Teal' })).toHaveFocus()
    fireEvent.click(screen.getByRole('button', { name: 'Accent Teal' }))
    fireEvent.click(document.querySelector('.s-veil')!)
    expect(screen.queryByRole('radiogroup', { name: 'Accent' })).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1, name: 'Settings' })).toBeInTheDocument()
  })

  it('opens offline connection details and manages routes there', async () => {
    const plugin = {
      listComputers: vi.fn(),
      addListener: vi.fn(async () => ({ remove: async () => undefined })),
      engineProtocol: vi.fn(async () => ({ protocol: '1.5', minor: 5 })),
    } as unknown as MousseNetPluginInterface
    const connection = new EngineMousseConnection({ plugin, openSessionLink: vi.fn(), threadCache: null })
    vi.spyOn(connection, 'hasPairedComputers').mockReturnValue(true)
    vi.spyOn(connection, 'listComputers').mockResolvedValue([
      { nodeId: 'studio', name: 'Studio', kind: 'computer', online: false, enrolled: true },
    ])
    vi.spyOn(connection, 'connectionInfo').mockResolvedValue({ kind: 'offline', identity: 'studio', directFailed: false })
    let peer: PeerConnectionState = {
      identity: 'studio', name: 'Studio', generation: null, state: 'offline',
      path: null, reason: null, appReady: false, deadline: null, candidate: null, companion: null,
      routes: [
        { id: 'relay', host: '', kind: 'relay', cost: 30, automatic: true, enabled: true },
        { id: 'lan', host: '', kind: 'lan', cost: 10, automatic: true, enabled: true },
      ],
    }
    let snapshot = new Map([[peer.identity, peer]])
    const listeners = new Set<() => void>()
    const publish = (routes: PeerConnectionState['routes']) => {
      peer = { ...peer, routes }
      snapshot = new Map([[peer.identity, peer]])
      for (const listener of listeners) listener()
    }
    vi.spyOn(connection, 'peerSnapshot').mockImplementation(() => snapshot)
    vi.spyOn(connection, 'onPeerStatesChange').mockImplementation((listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    })
    const add = vi.spyOn(connection, 'addRoute').mockImplementation(async (_identity, kind, address) => {
      if (kind === 'quic') throw new Error('Direct QUIC needs a relay route to find public addresses; add a relay route too')
      publish([...peer.routes, { id: 'tunnel', host: address, kind: 'tunnel', cost: 25, enabled: true }])
    })
    const edit = vi.spyOn(connection, 'editRoute').mockImplementation(async (_identity, id, action) => {
      publish(action === 'remove'
        ? peer.routes.filter((route) => route.id !== id)
        : peer.routes.map((route) => route.id === id ? { ...route, enabled: action === 'enable' } : route))
    })
    render(<App connection={connection} initialRoutes={[{ name: 'home' }, { name: 'settings', page: 'devices' }]} />)

    const speed = await screen.findByRole('button', { name: 'Studio Offline' })
    expect(screen.queryByRole('button', { name: /forget/i })).not.toBeInTheDocument()
    fireEvent.click(speed)
    const routes = await screen.findByRole('region', { name: 'Routes' })
    expect(screen.getByRole('button', { name: 'Forget this computer' })).toBeInTheDocument()
    expect(within(routes).getAllByRole('listitem').map((row) => row.querySelector('strong')?.textContent)).toEqual(['LAN', 'Relay'])
    expect(within(routes).queryByRole('switch')).not.toBeInTheDocument()

    fireEvent.click(within(routes).getByRole('button', { name: 'Add route' }))
    const form = screen.getByRole('dialog', { name: 'Add route' })
    fireEvent.change(within(form).getByLabelText('Route kind'), { target: { value: 'quic' } })
    await act(async () => fireEvent.click(within(form).getByRole('button', { name: 'Add route' })))
    expect(within(form).getByRole('alert')).toHaveTextContent('Direct QUIC needs a relay route')
    fireEvent.change(within(form).getByLabelText('Route kind'), { target: { value: 'tunnel' } })
    const address = 'wss://studio.example.test/mousse-net/1'
    fireEvent.change(within(form).getByLabelText('Address'), { target: { value: address } })
    await act(async () => fireEvent.click(within(form).getByRole('button', { name: 'Add route' })))
    expect(add).toHaveBeenCalledWith('studio', 'tunnel', address)

    const toggle = within(routes).getByRole('switch', { name: `Tunnel ${address}` })
    expect(toggle).toHaveAttribute('aria-checked', 'true')
    await act(async () => fireEvent.click(toggle))
    expect(edit).toHaveBeenCalledWith('studio', 'tunnel', 'disable')
    expect(toggle).toHaveAttribute('aria-checked', 'false')
    fireEvent.click(within(routes).getByRole('button', { name: `Remove Tunnel ${address}` }))
    expect(edit).toHaveBeenCalledTimes(1)
    const confirmation = screen.getByRole('dialog', { name: 'Remove route?' })
    await act(async () => fireEvent.click(within(confirmation).getByRole('button', { name: 'Remove route' })))
    expect(edit).toHaveBeenCalledWith('studio', 'tunnel', 'remove')
    expect(within(routes).queryByRole('switch')).not.toBeInTheDocument()
  })

  it('calls a route available only once it worked on this network', async () => {
    const route = { id: 'quic', host: '', kind: 'quic', automatic: true, enabled: true } as const
    const why = 'No reply, so one of the two networks may block it'
    const rows: Array<[Partial<PeerConnectionState['routes'][number]>, string]> = [
      [{}, 'Not confirmed on this network'],
      [{ proven: true }, 'Available'],
      [{ active: true }, 'In use'],
      [{ failure: why }, `Failed · ${why}`],
      [{ enabled: false }, 'Off'],
    ]
    for (const [known, state] of rows) {
      const snapshot = new Map([['studio', { identity: 'studio', routes: [{ ...route, ...known }] } as unknown as PeerConnectionState]])
      const view = render(<ConnectionRoutes identity="studio" snapshot={() => snapshot} subscribe={() => () => undefined} addRoute={vi.fn()} editRoute={vi.fn()} />)
      expect(view.getByRole('listitem').querySelector('[data-state]')).toHaveTextContent(new RegExp(`^${state}$`))
      view.unmount()
    }
  })

  it('says how each computer is reached and what is wrong, explains Direct QUIC in its routes, and says End-to-end encrypted once', async () => {
    const plugin = {
      listComputers: vi.fn(),
      addListener: vi.fn(async () => ({ remove: async () => undefined })),
      engineProtocol: vi.fn(async () => ({ protocol: '1.5', minor: 5 })),
    } as unknown as MousseNetPluginInterface
    const connection = new EngineMousseConnection({ plugin, openSessionLink: vi.fn(), threadCache: null })
    vi.spyOn(connection, 'hasPairedComputers').mockReturnValue(true)
    vi.spyOn(connection, 'listComputers').mockResolvedValue([
      { nodeId: 'studio', name: 'Studio', kind: 'computer', online: true, enrolled: true },
      { nodeId: 'laptop', name: 'Laptop', kind: 'computer', online: true, enrolled: true },
      { nodeId: 'tower', name: 'Tower', kind: 'computer', online: false, enrolled: true },
    ])
    vi.spyOn(connection, 'connectionInfo').mockResolvedValue({ kind: 'connected', identity: 'studio', path: 'direct', directKind: 'quic', directFailed: false })
    const base = { generation: null, reason: null, appReady: true, deadline: null, candidate: null, companion: null } as const
    const snapshot = new Map<string, PeerConnectionState>([
      ['studio', { ...base, identity: 'studio', name: 'Studio', state: 'connected', path: 'quic', routes: [
        { id: 'quic', host: '', kind: 'quic', cost: 5, automatic: true, enabled: true, active: true },
        { id: 'relay', host: '', kind: 'relay', cost: 30, automatic: true, enabled: true },
      ] }],
      ['laptop', { ...base, identity: 'laptop', name: 'Laptop', state: 'connected', path: 'relay', routes: [] }],
      ['tower', { ...base, identity: 'tower', name: 'Tower', state: 'offline', reason: 'route_not_allowed', path: null, routes: [] }],
    ])
    vi.spyOn(connection, 'peerSnapshot').mockImplementation(() => snapshot)
    vi.spyOn(connection, 'onPeerStatesChange').mockImplementation(() => () => undefined)
    render(<App connection={connection} initialRoutes={[{ name: 'home' }, { name: 'settings', page: 'devices' }]} />)

    const devices = await screen.findByRole('region', { name: 'Devices' })
    expect(screen.getAllByText('End-to-end encrypted')).toHaveLength(1)
    expect(within(devices).getByRole('button', { name: 'Laptop Relay' })).toBeInTheDocument()
    // One that is off only because of its route stays in sight, not behind the offline ones.
    expect(within(devices).getByRole('button', { name: 'Tower Route not allowed' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /offline$/ })).not.toBeInTheDocument()

    fireEvent.click(within(devices).getByRole('button', { name: 'Studio Direct QUIC' }))
    const routes = await screen.findByRole('region', { name: 'Routes' })
    const [quic, relay] = within(routes).getAllByRole('listitem')
    expect(within(relay).queryByRole('button', { name: 'About Direct QUIC' })).not.toBeInTheDocument()
    const info = within(quic).getByRole('button', { name: 'About Direct QUIC' })
    expect(info).toHaveAttribute('aria-haspopup', 'dialog')

    info.focus()
    fireEvent.click(info)
    const sheet = screen.getByRole('dialog', { name: 'Direct QUIC' })
    expect(sheet).toHaveTextContent('Your phone found a direct path to your computer, with nothing in between')
    expect(sheet).toHaveTextContent('a relay passes the connection along instead')
    expect(sheet).toHaveTextContent('Either way it’s end-to-end encrypted, so only your phone and your computer can read it.')
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Direct QUIC' })).not.toBeInTheDocument())
    expect(info).toHaveFocus()
  })

  it('has no Voice row when there is no computer to pick for speech and no floating pill', async () => {
    vi.spyOn(FakeMousseConnection.prototype, 'listComputers').mockResolvedValue([])
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'settings' }] })

    expect(await screen.findByRole('button', { name: 'Devices None' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Voice/ })).not.toBeInTheDocument()
    vi.restoreAllMocks()
  })

  it('steers replies with one switch, off by default, says what it does now, and remembers it', async () => {
    setSendModeWhileReplying('queue')
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'settings' }] })

    const steer = screen.getByRole('switch', { name: 'Steer replies' })
    expect(steer).not.toBeChecked()
    fireEvent.click(steer)
    expect(steer).toBeChecked()
    expect(await screen.findByText('New messages join the reply')).toBeInTheDocument()
    expect(sendModeWhileReplying()).toBe('steer')
    // Kept on the phone for every thread, across restarts.
    expect(localStorage.getItem('mousse.composer.sendMode.v1')).toBe('steer')
    fireEvent.click(steer)
    expect(await screen.findByText('New messages wait for the reply')).toBeInTheDocument()
    expect(sendModeWhileReplying()).toBe('queue')
    expect(localStorage.getItem('mousse.composer.sendMode.v1')).toBeNull()
  })
})
