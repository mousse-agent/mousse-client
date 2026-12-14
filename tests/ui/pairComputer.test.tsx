import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { EngineMousseConnection } from '../../src/connection/engineConnection'
import { PairComputerScreen } from '../../src/ui/screens/PairComputerScreen'
import { App } from '../../src/ui/App'
import { installMatchMedia } from './helpers'
import { ConnectionSpeedScreen, connectionLines } from '../../src/ui/screens/ConnectionSpeedScreen'
import type { SessionLink } from '../../src/net/session'
import type { BootStorage } from '../../src/connection/bootCache'
import type { EngineComputerStatus, EngineComputersChangedEvent, MousseNetPluginInterface, PairingUpdateEvent, PlusLinkStatus } from '../../src/net/engine/contract'

afterEach(cleanup)

function memoryStorage(): BootStorage & { data: Map<string, string> } {
  const data = new Map<string, string>()
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v), removeItem: (k) => void data.delete(k) }
}

function fakePlugin(computers: EngineComputerStatus[] = [], minor = 4) {
  const listeners = { computersChanged: new Set<(e: EngineComputersChangedEvent) => void>(), pairingUpdate: new Set<(e: PairingUpdateEvent) => void>() }
  const calls: Array<[string, unknown]> = []
  let attempt = 0
  const plugin = {
    start: vi.fn(async () => ({ protocol: '1.4', minor, bytePath: { url: 'ws://127.0.0.1:1/bytes', token: 't', port: 1 } })),
    stop: vi.fn(async () => undefined),
    engineProtocol: vi.fn(async () => ({ protocol: `1.${minor}`, minor })),
    bytePathEndpoint: vi.fn(),
    listComputers: vi.fn(async () => ({ revision: 1, computers })),
    connectionInfo: vi.fn(async ({ identity }: { identity: string }) => ({ identity, kind: 'connected' as const, path: 'relay' as const, connectMs: 120, directFailed: false, directProblem: 'not found on this network.' })),
    reaches: vi.fn(async () => ({ reaches: [{ kind: 'network' as const, host: '192.168.1.20:47100', last: true }, { kind: 'relay' as const, host: 'relay.mousse', last: false }] })),
    forgetComputer: vi.fn(async (o: unknown) => void calls.push(['forget', o])),
    probeDirectNow: vi.fn(async (o: unknown) => void calls.push(['probe', o])),
    parsePairingInput: vi.fn(async ({ raw }: { raw: string }) => {
      if (raw.startsWith('mousse://pair#code')) return { kind: 'link' as const, requiresCode: true, computerName: 'Studio' }
      if (raw.startsWith('mousse://pair')) return { kind: 'qr' as const, requiresCode: false, computerName: 'Studio' }
      return { kind: 'invalid' as const, requiresCode: false, error: 'Not a pairing link.' }
    }),
    startPairing: vi.fn(async (o: unknown) => { calls.push(['startPairing', o]); return { attemptId: `a${++attempt}` } }),
    pairWithIp: vi.fn(async (o: unknown) => { calls.push(['pairWithIp', o]); return { attemptId: `a${++attempt}` } }),
    cancelPairing: vi.fn(async (o: unknown) => void calls.push(['cancel', o])),
    onForeground: vi.fn(), onBackground: vi.fn(), onNetworkChange: vi.fn(),
    perfSpans: vi.fn(async () => ({ spans: [{ name: 'connect', subject: 'studio', startedAtMs: 0, marks: [{ label: 'hello', elapsedMs: 42 }], calls: 1, bytesIn: 10, bytesOut: 20, notes: [] }] })),
    addListener: vi.fn(async (name: 'computersChanged' | 'pairingUpdate', listener: (e: never) => void) => {
      const set = listeners[name] as Set<unknown>
      set.add(listener)
      return { remove: async () => void set.delete(listener) }
    }),
  }
  const emitPairing = (e: PairingUpdateEvent) => { for (const l of listeners.pairingUpdate) l(e) }
  const emitComputers = (e: EngineComputersChangedEvent) => { for (const l of listeners.computersChanged) l(e) }
  return { plugin: plugin as unknown as MousseNetPluginInterface & typeof plugin, calls, emitPairing, emitComputers }
}


function setup(minor = 4) {
  const fake = fakePlugin([], minor)
  const conn = new EngineMousseConnection({ plugin: fake.plugin, openSessionLink: async () => ({}) as SessionLink, bootStorage: memoryStorage() })
  return { ...fake, conn }
}

describe('PairComputerScreen', () => {
  it('pairs from a scanned QR code and shows progress', async () => {
    const { conn, plugin, emitPairing } = setup()
    await conn.start()
    const onPaired = vi.fn()
    render(<PairComputerScreen connection={conn} canScan scanQr={async () => 'mousse://pair#abc'} onPaired={onPaired} />)
    fireEvent.click(screen.getByRole('button', { name: 'Scan QR code' }))
    await waitFor(() => expect(plugin.startPairing).toHaveBeenCalledWith({ raw: 'mousse://pair#abc', scanned: true }))
    expect(screen.getByText('Connecting…')).toBeInTheDocument()
    act(() => emitPairing({ attemptId: 'a1', phase: 'awaiting_approval', computerName: 'Studio' }))
    expect(screen.getByText('Waiting for Allow on Studio')).toBeInTheDocument()
    act(() => emitPairing({ attemptId: 'a1', phase: 'paired', identity: 'id-s', computerName: 'Studio' }))
    expect(screen.getByText('Paired with Studio')).toBeInTheDocument()
    expect(onPaired).toHaveBeenCalledWith('id-s', 'Studio')
  })

  it('asks for the 6-digit code for a link and only sends it when complete', async () => {
    const { conn, plugin, emitPairing } = setup()
    await conn.start()
    render(<PairComputerScreen connection={conn} canScan={false} />)
    fireEvent.change(screen.getByLabelText('Pairing link'), { target: { value: 'mousse://pair#code1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    const code = await screen.findByLabelText('Pairing code')
    fireEvent.change(code, { target: { value: '12a3' } })
    expect((code as HTMLInputElement).value).toBe('123')
    const pair = screen.getByRole('button', { name: 'Pair' })
    expect(pair).toBeDisabled()
    fireEvent.submit(pair.closest('form')!)
    expect(plugin.startPairing).not.toHaveBeenCalled()
    fireEvent.change(code, { target: { value: '123456' } })
    fireEvent.click(screen.getByRole('button', { name: 'Pair' }))
    await waitFor(() => expect(plugin.startPairing).toHaveBeenCalledWith({ raw: 'mousse://pair#code1', code: '123456', scanned: false }))
    // A wrong code comes back as code_required with attempts left.
    act(() => emitPairing({ attemptId: 'a1', phase: 'code_required', attemptsRemaining: 2 }))
    expect(await screen.findByText(/2 attempts left/)).toBeInTheDocument()
  })

  it('rejects an invalid link', async () => {
    const { conn } = setup()
    render(<PairComputerScreen connection={conn} canScan={false} />)
    fireEvent.change(screen.getByLabelText('Pairing link'), { target: { value: 'hello' } })
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    expect(await screen.findByText('Not a pairing link.')).toBeInTheDocument()
  })

  it('pairs with an IP address and can cancel', async () => {
    const { conn, plugin } = setup()
    await conn.start()
    render(<PairComputerScreen connection={conn} canScan={false} />)
    fireEvent.click(screen.getByRole('button', { name: 'Pair with IP' }))
    fireEvent.change(await screen.findByLabelText('Host or IP'), { target: { value: '192.168.1.20' } })
    fireEvent.change(screen.getByLabelText('Port'), { target: { value: '47100' } })
    fireEvent.change(screen.getByLabelText('IP pairing code'), { target: { value: '654321' } })
    fireEvent.click(screen.getByRole('button', { name: 'Pair' }))
    await waitFor(() => expect(plugin.pairWithIp).toHaveBeenCalledWith({ host: '192.168.1.20', code: '654321', port: 47100 }))
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(plugin.cancelPairing).toHaveBeenCalledWith({ attemptId: 'a1' }))
    expect(await screen.findByText('Cancelled.')).toBeInTheDocument()
  })

  it('explains when the engine is too old for Pair with IP, and offers legacy sign-in', async () => {
    const { conn } = setup(3)
    const onLegacy = vi.fn()
    render(<PairComputerScreen connection={conn} canScan={false} onLegacySignIn={onLegacy} />)
    fireEvent.click(screen.getByRole('button', { name: 'Pair with IP' }))
    expect(await screen.findByText('Update networking to pair with an IP address.')).toBeInTheDocument()
    expect(screen.queryByLabelText('Host or IP')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with Mousse ID (legacy)' }))
    expect(onLegacy).toHaveBeenCalled()
  })
})

describe('Entry screen', () => {
  it('opens on Mousse Plus sign-in, with relay pairing behind a link and no legacy Mousse ID link', async () => {
    installMatchMedia()
    const { conn } = setup()
    await conn.start()
    render(<App connection={conn} />)
    expect(await screen.findByRole('heading', { name: 'Sign in to Mousse' })).toBeInTheDocument()
    // No engine in the test has Plus sign-in, so the screen says so once it has asked.
    expect(await screen.findByText('Mousse Plus sign-in isn’t in this version of the app yet. Use a self-hosted relay for now.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Continue with email' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Continue with Google' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Sign in with Mousse ID (legacy)' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Use a self-hosted relay' }))
    expect(screen.getByRole('heading', { name: 'Pair a computer' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(screen.getByRole('heading', { name: 'Sign in to Mousse' })).toBeInTheDocument()
  })

  /** An engine with Mousse Plus: its status answers in the contract's shape, one after another. */
  function withPlus(statuses: PlusLinkStatus[]) {
    const fake = setup()
    const queue = [...statuses]
    const plus = {
      plusLinkStart: vi.fn(async () => ({ userCode: 'KQ7M-4TXD', verifyUrl: 'https://dash.mousse.work/link', expiresAt: 0, pollMs: 1 })),
      plusLinkStatus: vi.fn(async () => (queue.length > 1 ? queue.shift()! : queue[0])),
      plusLinkCancel: vi.fn(async () => undefined),
    }
    Object.assign(fake.plugin, plus)
    return { ...fake, plus }
  }

  it('signs in with Mousse Plus through the engine and goes into the app once approved', async () => {
    installMatchMedia()
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const { conn, plus } = withPlus([
      { linked: false, pending: false },
      { linked: false, pending: false },
      { linked: false, pending: true },
      { linked: true, pending: false, linkResult: 'approved' },
    ])
    await conn.start()
    render(<App connection={conn} />)
    const google = await screen.findByRole('button', { name: 'Continue with Google' })
    await waitFor(() => expect(google).toBeEnabled())
    expect(screen.queryByText(/isn’t in this version of the app/)).not.toBeInTheDocument()
    fireEvent.click(google)
    await waitFor(() => expect(plus.plusLinkStart).toHaveBeenCalled())
    await waitFor(() => expect(open).toHaveBeenCalledWith('https://dash.mousse.work/link#code=KQ7M-4TXD&provider=google', '_blank'))
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Sign in to Mousse' })).not.toBeInTheDocument())
    open.mockRestore()
  })

  it('goes straight into the app on a phone already linked to Mousse Plus', async () => {
    installMatchMedia()
    const { conn } = withPlus([{ linked: true, pending: false, linkResult: 'approved' }])
    await conn.start()
    render(<App connection={conn} />)
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Sign in to Mousse' })).not.toBeInTheDocument())
  })
})

describe('ConnectionSpeedScreen', () => {
  it('shows the path and reaches, with Try direct now and the timings under Advanced diagnostics', async () => {
    const { conn, plugin } = setup()
    const copy = vi.fn(async () => undefined)
    render(<ConnectionSpeedScreen connection={conn} identity="id-studio" name="Studio" copy={copy} refreshMs={0} />)
    expect(await screen.findByText('Relay · connected in 120 ms')).toBeInTheDocument()
    expect(screen.getByTestId('speed-status')).toHaveTextContent('Connected')
    expect(screen.getByText('Direct: not found on this network.')).toBeInTheDocument()
    expect(screen.getByText('192.168.1.20:47100 · last used')).toBeInTheDocument()
    // The phone finds a direct path by itself: asking at once is a diagnostic, folded away.
    expect(screen.queryByRole('button', { name: 'Try direct now' })).not.toBeInTheDocument()
    expect(screen.queryByTestId('speed-report')).not.toBeInTheDocument()
    const fold = screen.getByRole('button', { name: 'Advanced diagnostics' })
    expect(fold).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(fold)
    expect(fold).toHaveAttribute('aria-expanded', 'true')
    expect(await screen.findByTestId('speed-report')).toHaveTextContent('connect studio 42ms')

    fireEvent.click(screen.getByRole('button', { name: 'Try direct now' }))
    await waitFor(() => expect(plugin.probeDirectNow).toHaveBeenCalledWith({ identity: 'id-studio' }))

    fireEvent.click(screen.getByRole('button', { name: 'Copy diagnostics' }))
    await waitFor(() => expect(copy).toHaveBeenCalled())
    const text = (copy.mock.calls[0] as unknown as [string])[0]
    expect(text).toContain('Relay · connected in 120 ms')
    expect(text).toContain('reach network 192.168.1.20:47100 (last)')
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument()
    expect(text).not.toContain('Last crash')
  })

  it('names a punched path as direct QUIC', () => {
    expect(connectionLines({ identity: 'id', kind: 'connected', path: 'direct', directKind: 'quic', directFailed: false })[0]).toBe('Direct (QUIC)')
  })

  it('adds the phone’s last crash to the diagnostics when there is one', async () => {
    const { conn } = setup()
    const copy = vi.fn(async () => undefined)
    const crash = 'Crash at 2026-12-08T20:48:33.512+0530 on thread "main" (app 0.1.0, preview)\njava.lang.NullPointerException'
    render(<ConnectionSpeedScreen connection={conn} identity="id-studio" name="Studio" copy={copy} refreshMs={0} lastCrash={async () => crash} />)
    await screen.findByText('Relay · connected in 120 ms')
    fireEvent.click(screen.getByRole('button', { name: 'Advanced diagnostics' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Copy diagnostics' }))
    await waitFor(() => expect(copy).toHaveBeenCalled())
    expect((copy.mock.calls[0] as unknown as [string])[0]).toContain(`Last crash on this phone:\n${crash}`)
  })
})

describe('pairing failure text', () => {
  it('always shows the raw code and any message', async () => {
    const { pairingFailureText } = await import('../../src/ui/screens/PairComputerScreen')
    expect(pairingFailureText('no_route')).toMatch(/same Wi-Fi.*code=no_route/)
    expect(pairingFailureText('weird_case', 'boom')).toBe('boom code=weird_case')
    expect(pairingFailureText()).toMatch(/code=unknown/)
  })
})

describe('PairComputerScreen failure', () => {
  it('shows the engine error code when pairing fails', async () => {
    const { conn, emitPairing } = setup()
    await conn.start()
    render(<PairComputerScreen connection={conn} canScan scanQr={async () => 'mousse://pair#abc'} />)
    fireEvent.click(screen.getByRole('button', { name: 'Scan QR code' }))
    await waitFor(() => expect(screen.getByText('Connecting…')).toBeInTheDocument())
    act(() => emitPairing({ attemptId: 'a1', phase: 'failed', errorCode: 'no_route' }))
    expect(screen.getByText(/code=no_route/)).toBeInTheDocument()
  })
})
