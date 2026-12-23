import { EngineMousseConnection } from '../../src/connection/engineConnection'
import type { MousseNetPluginInterface, PeerConnectionState } from '../../src/net/engine/contract'
import { App } from '../../src/ui/App'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { resetVoicePrefs, setSpeechComputer, speechComputer, voicePill } from '../../src/ui/lib/voicePrefs'
import { resetBackgroundVoice, type PillAccess } from '../../src/ui/speech/backgroundVoice'
import { FakeMousseConnection } from '../../src/ui/dev/fakeConnection'
import { sendModeWhileReplying, setSendModeWhileReplying } from '../../src/ui/lib/composerPrefs'
import { installMatchMedia, renderApp } from './helpers'

describe('settings', () => {
  beforeEach(() => installMatchMedia())

  it('has no account card without Mousse ID, and Advanced is a closed fold with no old Mousse ID server field', () => {
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'settings' }] })

    expect(screen.queryByText(/Mousse Plus/)).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { level: 2, name: 'Account' })).not.toBeInTheDocument()
    // Advanced is a closed fold at the end of the page, like the desktop's settings pages.
    const advanced = screen.getByRole('button', { name: 'Advanced' })
    expect(advanced).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(advanced)
    expect(advanced).toHaveAttribute('aria-expanded', 'true')
    expect(screen.queryByText(/Mousse Plus|Mousse ID server|Account id/)).not.toBeInTheDocument()
  })

  it('groups the page under headings, with the theme and accent under Colors', () => {
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'settings' }] })

    for (const name of ['Devices', 'Appearance', 'About']) expect(screen.getByRole('heading', { level: 2, name })).toBeInTheDocument()
    const colors = screen.getByRole('region', { name: 'Appearance' })
    expect(within(colors).getByRole('tablist', { name: 'Theme' })).toBeInTheDocument()
    const accents = within(colors).getByRole('radiogroup', { name: 'Accent' })
    fireEvent.click(within(accents).getByRole('radio', { name: 'Teal' }))
    expect(within(accents).getByRole('radio', { name: 'Teal' })).toHaveAttribute('aria-checked', 'true')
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
      identity: 'studio', name: 'Studio', generation: null, paired: true, account: false, state: 'offline',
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
    render(<App connection={connection} initialRoutes={[{ name: 'home' }, { name: 'settings' }]} />)

    const speed = await screen.findByRole('button', { name: 'Connection to Studio' })
    expect(screen.queryByRole('button', { name: /remove/i })).not.toBeInTheDocument()
    fireEvent.click(speed)
    const routes = await screen.findByRole('region', { name: 'Routes' })
    expect(screen.getByRole('button', { name: 'Remove this computer' })).toBeInTheDocument()
    expect(within(routes).getAllByRole('listitem').map((row) => row.querySelector('strong')?.textContent)).toEqual(['LAN', 'Relay'])
    // A way the phone found by itself can be turned off, not removed.
    const relay = within(routes).getByRole('switch', { name: 'Relay' })
    expect(within(routes).queryByRole('button', { name: 'Remove Relay' })).not.toBeInTheDocument()
    await act(async () => fireEvent.click(relay))
    expect(edit).toHaveBeenCalledWith('studio', 'relay', 'disable')
    expect(relay).toHaveAttribute('aria-checked', 'false')
    edit.mockClear()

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
    expect(within(routes).queryByRole('switch', { name: `Tunnel ${address}` })).not.toBeInTheDocument()
  })

  it('lists each computer once, with Connect on one that waits for Allow', async () => {
    const plugin = {
      listComputers: vi.fn(),
      addListener: vi.fn(async () => ({ remove: async () => undefined })),
      engineProtocol: vi.fn(async () => ({ protocol: '1.5', minor: 5 })),
    } as unknown as MousseNetPluginInterface
    const connection = new EngineMousseConnection({ plugin, openSessionLink: vi.fn(), threadCache: null })
    vi.spyOn(connection, 'hasPairedComputers').mockReturnValue(true)
    vi.spyOn(connection, 'listComputers').mockResolvedValue([
      { nodeId: 'studio', name: 'Studio', kind: 'computer', online: false, enrolled: true },
      { nodeId: 'laptop', name: 'Laptop', kind: 'computer', online: false, enrolled: true },
    ])
    const base = { generation: null, path: null, state: 'offline', appReady: false, deadline: null, candidate: null, companion: null, routes: [] } as const
    const snapshot = new Map<string, PeerConnectionState>([
      ['studio', { ...base, identity: 'studio', name: 'Studio', paired: true, account: true, reason: null }],
      ['laptop', { ...base, identity: 'laptop', name: 'Laptop', paired: false, account: true, reason: 'awaiting_approval' }],
    ])
    vi.spyOn(connection, 'peerSnapshot').mockImplementation(() => snapshot)
    vi.spyOn(connection, 'onPeerStatesChange').mockImplementation(() => () => undefined)
    render(<App connection={connection} initialRoutes={[{ name: 'home' }, { name: 'settings' }]} />)

    const computers = await screen.findByRole('group', { name: 'Computers' })
    expect(within(computers).getAllByText(/^(Studio|Laptop)$/)).toHaveLength(2)
    expect(within(computers).getByText('Waiting for Allow')).toBeInTheDocument()
    expect(within(computers).queryByRole('button', { name: 'Connect to Studio' })).not.toBeInTheDocument()
    fireEvent.click(within(computers).getByRole('button', { name: 'Connect to Laptop' }))
    expect(await screen.findByRole('heading', { name: 'Waiting for Laptop to allow this phone' })).toBeInTheDocument()
  })

  it('explains Direct QUIC from an info button on its row and in its routes, and says End-to-end encrypted once', async () => {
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
    ])
    vi.spyOn(connection, 'connectionInfo').mockResolvedValue({ kind: 'connected', identity: 'studio', path: 'direct', directKind: 'quic', directFailed: false })
    const base = { generation: null, paired: true, account: false, reason: null, appReady: true, deadline: null, candidate: null, companion: null } as const
    const snapshot = new Map<string, PeerConnectionState>([
      ['studio', { ...base, identity: 'studio', name: 'Studio', state: 'connected', path: 'quic', routes: [
        { id: 'quic', host: '', kind: 'quic', cost: 5, automatic: true, enabled: true, active: true },
        { id: 'relay', host: '', kind: 'relay', cost: 30, automatic: true, enabled: true },
      ] }],
      ['laptop', { ...base, identity: 'laptop', name: 'Laptop', state: 'connected', path: 'relay', routes: [] }],
    ])
    vi.spyOn(connection, 'peerSnapshot').mockImplementation(() => snapshot)
    vi.spyOn(connection, 'onPeerStatesChange').mockImplementation(() => () => undefined)
    render(<App connection={connection} initialRoutes={[{ name: 'home' }, { name: 'settings' }]} />)

    const devices = screen.getByRole('region', { name: 'Devices' })
    expect(screen.getAllByText('End-to-end encrypted')).toHaveLength(1)
    expect(within(devices).getByText('End-to-end encrypted')).toBeInTheDocument()
    await within(devices).findByText('Online · Relay')
    // Only the Direct QUIC row has the button, so the relay reads as a normal way to connect.
    const info = within(devices).getByRole('button', { name: 'About Direct QUIC' })
    expect(within(devices).getAllByRole('button', { name: 'About Direct QUIC' })).toHaveLength(1)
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

    fireEvent.click(within(devices).getByRole('button', { name: 'Connection to Studio' }))
    const routes = await screen.findByRole('region', { name: 'Routes' })
    const [quic, relay] = within(routes).getAllByRole('listitem')
    expect(within(relay).queryByRole('button', { name: 'About Direct QUIC' })).not.toBeInTheDocument()
    fireEvent.click(within(quic).getByRole('button', { name: 'About Direct QUIC' }))
    expect(screen.getByRole('dialog', { name: 'Direct QUIC' })).toHaveTextContent('end-to-end encrypted')
  })

  it('has no Interrupt by voice choice, even with one saved by an older app, since speaking over a reply always pauses it', async () => {
    localStorage.setItem('mousse.voice.interruptByVoice', '1')
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'settings' }] })

    const voice = await screen.findByRole('region', { name: 'Voice' })
    await within(voice).findByRole('radiogroup', { name: 'Speech runs on' })
    expect(screen.queryByText('Interrupt by voice')).not.toBeInTheDocument()
    expect(screen.queryByRole('tablist', { name: 'Interrupt by voice' })).not.toBeInTheDocument()
    localStorage.removeItem('mousse.voice.interruptByVoice')
  })

  it('leaves out the Voice group when there is no computer to pick for speech', async () => {
    vi.spyOn(FakeMousseConnection.prototype, 'listComputers').mockResolvedValue([])
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'settings' }] })

    await screen.findByRole('heading', { level: 2, name: 'Appearance' })
    await act(async () => { await Promise.resolve() })
    expect(screen.queryByRole('region', { name: 'Voice' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { level: 2, name: 'Voice' })).not.toBeInTheDocument()
    vi.restoreAllMocks()
  })

  it('picks the computer for speech under Voice from the paired computers, the thread\'s computer by default, and remembers it', async () => {
    setSpeechComputer(null)
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'settings' }] })

    const voice = await screen.findByRole('region', { name: 'Voice' })
    const group = await within(voice).findByRole('radiogroup', { name: 'Speech runs on' })
    expect(within(group).getByRole('radio', { name: /Thread’s computer/ })).toHaveAttribute('aria-checked', 'true')
    // Only computers this phone can open: not phones, not computers it was not added to.
    expect(within(group).getByRole('radio', { name: /Studio Mac/ })).toBeInTheDocument()
    expect(within(group).queryByRole('radio', { name: /Linux workstation/ })).not.toBeInTheDocument()

    fireEvent.click(within(group).getByRole('radio', { name: /Studio Mac/ }))
    expect(within(group).getByRole('radio', { name: /Studio Mac/ })).toHaveAttribute('aria-checked', 'true')
    expect(speechComputer()).toBe('node-studio')
    setSpeechComputer(null)
  })

  it('turns voice chat\'s floating pill on and off under Voice, asking Android when it is not allowed yet', async () => {
    let access: PillAccess = { supported: true, allowed: false }
    const allowPill = vi.fn(async () => access)
    resetBackgroundVoice({ prepare: async () => undefined, show: async () => true, hide: () => undefined, pillAccess: async () => access, allowPill, onAction: () => undefined })
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'settings' }] })

    const pill = await screen.findByRole('tablist', { name: 'Floating pill' })
    const on = () => within(pill).getByRole('tab', { name: 'On' }).getAttribute('aria-selected')
    // Android has not allowed it, so it is off; coming back without allowing it leaves it off.
    expect(on()).toBe('false')
    fireEvent.click(within(pill).getByRole('tab', { name: 'On' }))
    await waitFor(() => expect(allowPill).toHaveBeenCalledTimes(1))
    expect(on()).toBe('false')
    access = { supported: true, allowed: true }
    fireEvent.click(within(pill).getByRole('tab', { name: 'On' }))
    await waitFor(() => expect(on()).toBe('true'))

    fireEvent.click(within(pill).getByRole('tab', { name: 'Off' }))
    expect(on()).toBe('false')
    expect(voicePill()).toBe(false)
    resetBackgroundVoice()
    localStorage.removeItem('mousse.voice.pill')
    resetVoicePrefs()
  })

  it('has no floating pill where the phone cannot show one', async () => {
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'settings' }] })
    await screen.findByRole('radiogroup', { name: 'Speech runs on' })
    expect(screen.queryByText('Floating pill')).not.toBeInTheDocument()
  })

  it('shows a removed speech computer as the thread\'s computer', async () => {
    setSpeechComputer('node-gone')
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'settings' }] })

    const group = await within(await screen.findByRole('region', { name: 'Voice' })).findByRole('radiogroup', { name: 'Speech runs on' })
    expect(within(group).getByRole('radio', { name: /Thread’s computer/ })).toHaveAttribute('aria-checked', 'true')
    setSpeechComputer(null)
  })

  it('keeps where messages go while the agent replies under Messages, Queue by default, and remembers the choice', () => {
    setSendModeWhileReplying('queue')
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'settings' }] })

    const messages = screen.getByRole('region', { name: 'Messages' })
    const control = within(messages).getByRole('tablist', { name: 'While the agent replies, send messages to' })
    expect(within(control).getByRole('tab', { name: 'Queue' })).toHaveAttribute('aria-selected', 'true')
    fireEvent.click(within(control).getByRole('tab', { name: 'Steer' }))
    expect(within(control).getByRole('tab', { name: 'Steer' })).toHaveAttribute('aria-selected', 'true')
    expect(sendModeWhileReplying()).toBe('steer')
    // Kept on the phone for every thread, across restarts.
    expect(localStorage.getItem('mousse.composer.sendMode.v1')).toBe('steer')
    fireEvent.click(within(control).getByRole('tab', { name: 'Queue' }))
    expect(sendModeWhileReplying()).toBe('queue')
    expect(localStorage.getItem('mousse.composer.sendMode.v1')).toBeNull()
  })
})
