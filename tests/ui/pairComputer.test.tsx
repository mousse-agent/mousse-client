import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { EngineMousseConnection } from '../../src/connection/engineConnection'
import { PairComputerScreen, pairingFailureText, typedIpCode } from '../../src/ui/screens/PairComputerScreen'
import { isPairLink, listenForPairLinks, pairLinks, resetPairLinkLaunch } from '../../src/ui/links/pairLinks'
import { ConnectionSpeedScreen, connectionLines } from '../../src/ui/screens/ConnectionSpeedScreen'
import type { SessionLink } from '../../src/net/session'
import type { BootStorage } from '../../src/connection/bootCache'
import type { EngineComputerStatus, EngineComputersChangedEvent, EngineConnectionInfo, EnginePerfSpan, EngineReach, MousseNetPluginInterface, PairingUpdateEvent } from '../../src/net/engine/contract'

afterEach(() => {
  cleanup()
  pairLinks.take()
  resetPairLinkLaunch()
  delete document.documentElement.dataset.keyboard
})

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
    connectionInfo: vi.fn(async ({ identity }: { identity: string }): Promise<EngineConnectionInfo> => ({ identity, kind: 'connected', path: 'relay', connectMs: 120, directFailed: false, directProblem: 'not found on this network.' })),
    reaches: vi.fn(async (): Promise<{ reaches: EngineReach[] }> => ({ reaches: [{ kind: 'network', host: '192.168.1.20:47100', last: true }, { kind: 'relay', host: 'relay.mousse', last: false }] })),
    forgetComputer: vi.fn(async (o: unknown) => void calls.push(['forget', o])),
    probeDirectNow: vi.fn(async (o: unknown) => void calls.push(['probe', o])),
    parsePairingInput: vi.fn(async ({ raw }: { raw: string }) => {
      if (raw.startsWith('mousse://pair#code')) return { kind: 'link' as const, requiresCode: true, computerName: 'Studio' }
      // An in-person code (what Add a device shows and copies): the engine names its computer's id.
      if (raw.includes('#inperson')) return { kind: 'link' as const, requiresCode: false, hostDevice: '0a1b2c3d4e5f6071' }
      if (raw.startsWith('mousse://pair')) return { kind: 'qr' as const, requiresCode: false, computerName: 'Studio' }
      return { kind: 'invalid' as const, requiresCode: false, error: 'invalid_invitation' }
    }),
    startPairing: vi.fn(async (o: unknown) => { calls.push(['startPairing', o]); return { attemptId: `a${++attempt}` } }),
    pairWithIp: vi.fn(async (o: unknown) => { calls.push(['pairWithIp', o]); return { attemptId: `a${++attempt}` } }),
    cancelPairing: vi.fn(async (o: unknown) => void calls.push(['cancel', o])),
    onForeground: vi.fn(), onBackground: vi.fn(), onNetworkChange: vi.fn(),
    perfSpans: vi.fn(async (): Promise<{ spans: EnginePerfSpan[] }> => ({ spans: [{ name: 'connect', subject: 'id-studi', startedAtMs: 0, marks: [{ label: 'hello', elapsedMs: 42 }], calls: 1, bytesIn: 10, bytesOut: 20, notes: [] }] })),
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

function speedOnly(conn: EngineMousseConnection) {
  return {
    connectionInfo: conn.connectionInfo.bind(conn),
    reaches: conn.reaches.bind(conn),
    probeDirectNow: conn.probeDirectNow.bind(conn),
    perfSpans: conn.perfSpans.bind(conn),
    forgetComputer: conn.forgetComputer.bind(conn),
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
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
    fireEvent.submit((pair as HTMLButtonElement).form!)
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
    expect(await screen.findByText('This link is not valid or has expired. Make a new one on the computer.')).toBeInTheDocument()
  })

  it('pairs with an IP address and can cancel', async () => {
    const { conn, plugin } = setup()
    await conn.start()
    render(<PairComputerScreen connection={conn} canScan={false} />)
    fireEvent.click(screen.getByRole('button', { name: 'Pair with IP' }))
    fireEvent.change(await screen.findByLabelText('Host or IP'), { target: { value: '192.168.1.20' } })
    fireEvent.change(screen.getByLabelText('Port'), { target: { value: '47100' } })
    const code = screen.getByLabelText('IP pairing code')
    fireEvent.change(code, { target: { value: 'grsw xb1z 21' } })
    expect(code).toHaveValue('GRSW-XB1Z-21')
    expect(screen.getByRole('button', { name: 'Pair' })).toBeDisabled()
    fireEvent.change(code, { target: { value: 'grsw xb1z 218m' } })
    expect(code).toHaveValue('GRSW-XB1Z-218M')
    fireEvent.click(screen.getByRole('button', { name: 'Pair' }))
    await waitFor(() => expect(plugin.pairWithIp).toHaveBeenCalledWith({ host: '192.168.1.20', code: 'GRSW-XB1Z-218M', port: 47100 }))
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(plugin.cancelPairing).toHaveBeenCalledWith({ attemptId: 'a1' }))
    expect(await screen.findByText('Cancelled.')).toBeInTheDocument()
  })

  it('reads a typed Pair with IP code as the engine does', () => {
    expect(typedIpCode('k7qm-2xpa-9rte')).toBe('K7QM-2XPA-9RTE')
    expect(typedIpCode('OIL0 u*abcd efgh ijk')).toBe('0110-ABCD-EFGH')
    expect(typedIpCode('K7QM2XPA9RTEXYZ')).toBe('K7QM-2XPA-9RTE')
    expect(typedIpCode('')).toBe('')
  })

  it('explains when the engine is too old for Pair with IP, and never says Mousse Plus', async () => {
    const { conn } = setup(3)
    render(<PairComputerScreen connection={conn} canScan={false} />)
    fireEvent.click(screen.getByRole('button', { name: 'Pair with IP' }))
    expect(await screen.findByText('Update networking to pair with an IP address.')).toBeInTheDocument()
    expect(screen.queryByLabelText('Host or IP')).not.toBeInTheDocument()
    expect(screen.queryByText(/Mousse Plus/)).not.toBeInTheDocument()
  })
})

describe('ConnectionSpeedScreen', () => {
  it.each([
    ['reaches', 'Couldn’t read saved reaches.'],
    ['perfSpans', 'Couldn’t read timings.'],
  ] as const)('keeps connection status available when %s fails and clears the error on recovery', async (method, message) => {
    vi.useFakeTimers()
    try {
      const { conn, plugin } = setup()
      plugin[method].mockRejectedValueOnce(new Error('Synthetic read failure'))
      render(<ConnectionSpeedScreen connection={speedOnly(conn)} identity="id-studio" name="Studio" />)
      fireEvent.click(screen.getByRole('button', { name: 'Advanced diagnostics' }))
      await act(async () => {})

      expect(screen.getByTestId('speed-status')).toHaveTextContent('Connected')
      expect(screen.getByTestId('speed-path')).toHaveTextContent('Relay · connected in 120 ms')
      expect(screen.getByText(message)).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument()

      await act(() => vi.advanceTimersByTimeAsync(1000))
      expect(screen.queryByText(message)).not.toBeInTheDocument()
      expect(screen.getByTestId('speed-report')).toHaveTextContent('connect id-studi 42ms')
      expect(screen.getByText('192.168.1.20:47100 · last used')).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('says that a computer no longer lets this phone in, and not of one that is only offline', async () => {
    const { conn, plugin } = setup()
    plugin.connectionInfo.mockResolvedValue({ identity: 'id-studio', kind: 'offline', directFailed: false } as never)
    const states = (reason?: 'access_denied') => () => new Map([['id-studio', { identity: 'id-studio', state: 'offline', ...(reason ? { reason } : {}) }]])
    const said = 'Studio doesn’t let this phone in. Pair it again, or remove it here.'
    const shown = render(<ConnectionSpeedScreen connection={{ ...speedOnly(conn), peerSnapshot: states('access_denied') } as never} identity="id-studio" name="Studio" refreshMs={0} />)
    expect(await screen.findByText(said)).toBeInTheDocument()
    shown.unmount()
    render(<ConnectionSpeedScreen connection={{ ...speedOnly(conn), peerSnapshot: states() } as never} identity="id-studio" name="Studio" refreshMs={0} />)
    expect(await screen.findByText('Offline')).toBeInTheDocument()
    expect(screen.queryByText(said)).not.toBeInTheDocument()
  })

  it('removes a computer only once asked, and says what becomes of one on the Mousse ID', async () => {
    const { conn, plugin } = setup()
    const states = (account: boolean) => () => new Map([['id-studio', { identity: 'id-studio', state: 'connected', paired: !account, account }]])
    const shown = render(<ConnectionSpeedScreen connection={{ ...speedOnly(conn), peerSnapshot: states(true) } as never} identity="id-studio" name="Studio" refreshMs={0} />)
    fireEvent.click(screen.getByRole('button', { name: 'Remove this computer' }))
    expect(screen.getByRole('dialog', { name: 'Remove Studio?' })).toHaveTextContent('This phone and Studio will stop using each other. Studio stays on your Mousse ID for your other devices. To take it off your Mousse ID, sign out on that computer.')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(plugin.forgetComputer).not.toHaveBeenCalled()
    shown.unmount()

    const onBack = vi.fn()
    render(<ConnectionSpeedScreen connection={{ ...speedOnly(conn), peerSnapshot: states(false) } as never} identity="id-studio" name="Studio" refreshMs={0} onBack={onBack} />)
    fireEvent.click(screen.getByRole('button', { name: 'Remove this computer' }))
    expect(screen.getByRole('dialog', { name: 'Remove Studio?' })).toHaveTextContent('This phone and Studio will stop using each other. To use it again, pair them once more.')
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Remove' })))
    expect(plugin.forgetComputer).toHaveBeenCalledWith({ identity: 'id-studio' })
    expect(onBack).toHaveBeenCalled()
  })

  it.each([
    ['route_not_allowed', 'That way is turned off for this device.'],
    ['ways_off', 'Every way to connect is off.'],
    ['pin_mismatch', 'Another device answered at that address.'],
  ])('says in words why no way works (%s)', async (reason, said) => {
    const { conn, plugin } = setup()
    plugin.connectionInfo.mockResolvedValue({ identity: 'id-studio', kind: 'offline', directFailed: false } as never)
    const peers = new Map([['id-studio', { identity: 'id-studio', state: 'offline', reason }]])
    render(<ConnectionSpeedScreen connection={{ ...speedOnly(conn), peerSnapshot: () => peers } as never} identity="id-studio" name="Studio" refreshMs={0} />)
    expect(await screen.findByText(said)).toBeInTheDocument()
    expect(document.body.textContent).not.toContain(reason)
  })

  it('shows connection status while reaches are pending and waits to expose diagnostic text until it can redact it', async () => {
    const { conn, plugin } = setup()
    const reaches = await plugin.reaches({ identity: 'id-studio' })
    let finishReaches!: (value: typeof reaches) => void
    plugin.reaches.mockImplementationOnce(() => new Promise((resolve) => { finishReaches = resolve }))
    plugin.connectionInfo.mockResolvedValueOnce({ identity: 'id-studio', kind: 'connected', path: 'relay', connectMs: 120, directFailed: false, directProblem: 'via relay.mousse:443' })
    render(<ConnectionSpeedScreen connection={speedOnly(conn)} identity="id-studio" refreshMs={0} />)
    expect(await screen.findByText('Relay · connected in 120 ms')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Advanced diagnostics' }))
    expect(screen.getByRole('button', { name: 'Copy diagnostics' })).toBeDisabled()
    expect(document.body.textContent).not.toContain('relay.mousse')

    await act(async () => finishReaches(reaches))
    expect(screen.getByText('Direct: via relay')).toBeInTheDocument()
    expect(screen.getByTestId('speed-report')).toHaveTextContent('connect id-studi 42ms')
    expect(screen.getByRole('button', { name: 'Copy diagnostics' })).toBeEnabled()
  })

  it('clears a timings error as soon as timings recover while saved reaches are still pending', async () => {
    vi.useFakeTimers()
    try {
      const { conn, plugin } = setup()
      const reaches = deferred<{ reaches: EngineReach[] }>()
      plugin.reaches.mockReturnValue(reaches.promise)
      plugin.perfSpans.mockRejectedValueOnce(new Error('Synthetic timings failure'))
      render(<ConnectionSpeedScreen connection={speedOnly(conn)} identity="id-studio" />)
      fireEvent.click(screen.getByRole('button', { name: 'Advanced diagnostics' }))
      await act(async () => {})
      expect(screen.getByText('Couldn’t read timings.')).toBeInTheDocument()

      await act(() => vi.advanceTimersByTimeAsync(1000))
      expect(screen.getByTestId('speed-status')).toHaveTextContent('Connected')
      expect(screen.queryByText('Couldn’t read timings.')).not.toBeInTheDocument()
      expect(screen.queryByTestId('speed-report')).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Copy diagnostics' })).toBeDisabled()

      await act(async () => reaches.resolve({ reaches: [] }))
      expect(screen.getByTestId('speed-report')).toHaveTextContent('connect id-studi 42ms')
      expect(screen.getByRole('button', { name: 'Copy diagnostics' })).toBeEnabled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('clears the previous computer’s details and drops its pending reads and copy when selection changes', async () => {
    vi.useFakeTimers()
    try {
      const { conn, plugin } = setup()
      const lateStatus = deferred<EngineConnectionInfo>()
      const lateReaches = deferred<{ reaches: EngineReach[] }>()
      const lateTimings = deferred<Awaited<ReturnType<typeof plugin.perfSpans>>>()
      const lastCrash = deferred<string>()
      const copy = vi.fn(async () => undefined)
      const props = { connection: speedOnly(conn), copy, lastCrash: () => lastCrash.promise }
      const { rerender } = render(<ConnectionSpeedScreen {...props} identity="id-studio" name="Studio" />)
      fireEvent.click(screen.getByRole('button', { name: 'Advanced diagnostics' }))
      await act(async () => {})
      expect(screen.getByTestId('speed-report')).toHaveTextContent('connect id-studi 42ms')
      fireEvent.click(screen.getByRole('button', { name: 'Copy diagnostics' }))

      plugin.connectionInfo.mockReturnValueOnce(lateStatus.promise).mockRejectedValueOnce(new Error('Archive status failed'))
      plugin.reaches.mockReturnValueOnce(lateReaches.promise).mockRejectedValueOnce(new Error('Archive reaches failed'))
      plugin.perfSpans.mockReturnValueOnce(lateTimings.promise).mockRejectedValueOnce(new Error('Archive timings failed'))
      await act(() => vi.advanceTimersByTimeAsync(1000))
      rerender(<ConnectionSpeedScreen {...props} identity="id-archive" name="Archive" />)
      expect(screen.getByTestId('speed-status')).toHaveTextContent('Loading…')
      expect(screen.queryByTestId('speed-path')).not.toBeInTheDocument()
      expect(screen.queryByText('192.168.1.20:47100 · last used')).not.toBeInTheDocument()
      expect(screen.queryByTestId('speed-report')).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Copy diagnostics' })).toBeDisabled()

      await act(async () => {
        lateStatus.resolve({ identity: 'id-studio', kind: 'connected', path: 'direct', directFailed: false })
        lateReaches.resolve({ reaches: [{ kind: 'network', host: '192.0.2.99:47100', last: true }] })
        lateTimings.resolve({ spans: [{ name: 'connect', subject: 'late-studio', startedAtMs: 0, marks: [], calls: 1, bytesIn: 0, bytesOut: 0, notes: [] }] })
        lastCrash.resolve('Synthetic crash')
      })
      expect(screen.getByTestId('speed-status')).toHaveTextContent('Status unavailable')
      expect(screen.getByText('Couldn’t read saved reaches.')).toBeInTheDocument()
      expect(screen.getByText('Couldn’t read timings.')).toBeInTheDocument()
      expect(screen.queryByTestId('speed-path')).not.toBeInTheDocument()
      expect(screen.queryByText(/192\.0\.2\.99|late-studio/)).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Copy diagnostics' })).toBeDisabled()
      expect(copy).not.toHaveBeenCalled()

      fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
      await act(async () => {})
      expect(screen.getByTestId('speed-status')).toHaveTextContent('Connected')
      expect(plugin.connectionInfo).toHaveBeenLastCalledWith({ identity: 'id-archive' })
      expect(screen.getByText('Couldn’t read saved reaches.')).toBeInTheDocument()
      expect(screen.getByText('Couldn’t read timings.')).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows the redacted direct-path reason a status Retry reads', async () => {
    const { conn, plugin } = setup()
    plugin.reaches.mockResolvedValue({ reaches: [{ kind: 'relay', host: 'relay-eu1.mousse.work:443' }] } as never)
    plugin.connectionInfo
      .mockRejectedValueOnce(new Error('Synthetic status failure'))
      .mockResolvedValueOnce({ identity: 'id-studio', kind: 'connected', path: 'relay', directFailed: true, directProblem: 'blocked at relay-eu1.mousse.work:443' })
    render(<ConnectionSpeedScreen connection={speedOnly(conn)} identity="id-studio" name="Studio" refreshMs={0} />)
    expect(await screen.findByText('Status unavailable')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    // The reason the Retry read shows at once, redacted, not a generic line until the next full refresh.
    expect(await screen.findByText('Direct: blocked at Mousse relay')).toBeInTheDocument()
    expect(document.body.textContent).not.toContain('relay-eu1')
  })

  it('still redacts a reason read on Retry after a later saved-reaches read failed', async () => {
    vi.useFakeTimers()
    try {
      const { conn, plugin } = setup()
      plugin.reaches
        .mockResolvedValueOnce({ reaches: [{ kind: 'relay', host: 'relay-eu1.mousse.work:443' }] } as never)
        .mockRejectedValueOnce(new Error('Synthetic reaches failure'))
      plugin.connectionInfo
        .mockResolvedValueOnce({ identity: 'id-studio', kind: 'connected', path: 'relay', directFailed: true, directProblem: 'first reason' })
        .mockRejectedValueOnce(new Error('Synthetic status failure'))
        .mockResolvedValueOnce({ identity: 'id-studio', kind: 'connected', path: 'relay', directFailed: true, directProblem: 'blocked at relay-eu1.mousse.work:443' })
      render(<ConnectionSpeedScreen connection={speedOnly(conn)} identity="id-studio" name="Studio" />)
      await act(async () => {})
      expect(screen.getByText('Direct: first reason')).toBeInTheDocument()
      // The next refresh fails both reads; Retry reads the status alone and redacts with the reaches read before.
      await act(() => vi.advanceTimersByTimeAsync(1000))
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
      await act(async () => {})
      expect(screen.getByText('Direct: blocked at Mousse relay')).toBeInTheDocument()
      expect(document.body.textContent).not.toContain('relay-eu1')
    } finally {
      vi.useRealTimers()
    }
  })

  it('leaves other computers’ timing rows out of this computer’s speed log', async () => {
    const { conn, plugin } = setup()
    plugin.perfSpans.mockResolvedValue({ spans: [
      { name: 'connect', subject: 'id-studi', startedAtMs: 0, marks: [{ label: 'hello', elapsedMs: 42 }], calls: 1, bytesIn: 10, bytesOut: 20, notes: [] },
      { name: 'connect', subject: 'id-archi', startedAtMs: 0, marks: [{ label: 'hello', elapsedMs: 7 }], calls: 1, bytesIn: 1, bytesOut: 2, notes: ['via 198.51.100.9:443'] },
    ] } as never)
    render(<ConnectionSpeedScreen connection={speedOnly(conn)} identity="id-studio" refreshMs={0} />)
    fireEvent.click(screen.getByRole('button', { name: 'Advanced diagnostics' }))
    expect(await screen.findByTestId('speed-report')).toHaveTextContent('connect id-studi 42ms')
    expect(screen.getByTestId('speed-report')).not.toHaveTextContent(/id-archi|198\.51\.100\.9/)
  })

  it('ends initial loading on a status failure and reads the status again on Retry', async () => {
    const { conn, plugin } = setup()
    plugin.connectionInfo.mockRejectedValueOnce(new Error('Synthetic status failure'))
    render(<ConnectionSpeedScreen connection={speedOnly(conn)} identity="id-studio" refreshMs={0} />)
    fireEvent.click(screen.getByRole('button', { name: 'Advanced diagnostics' }))

    expect(await screen.findByText('Status unavailable')).toBeInTheDocument()
    expect(screen.getByText('Couldn’t read the connection status.')).toBeInTheDocument()
    expect(screen.getByText('192.168.1.20:47100 · last used')).toBeInTheDocument()
    expect(screen.getByTestId('speed-report')).toHaveTextContent('connect id-studi 42ms')
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))

    expect(await screen.findByText('Connected')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument()
    expect(plugin.connectionInfo).toHaveBeenCalledTimes(2)
    expect(plugin.connectionInfo).toHaveBeenLastCalledWith({ identity: 'id-studio' })
    expect(plugin.reaches).toHaveBeenCalledTimes(1)
    expect(plugin.perfSpans).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('speed-report')).toHaveTextContent('connect id-studi 42ms')
  })

  it('keeps the last known status and details through a failed refresh', async () => {
    vi.useFakeTimers()
    try {
      const { conn, plugin } = setup()
      render(<ConnectionSpeedScreen connection={speedOnly(conn)} identity="id-studio" />)
      await act(async () => {})
      expect(screen.getByTestId('speed-status')).toHaveTextContent('Connected')
      plugin.connectionInfo.mockRejectedValueOnce(new Error('Synthetic status failure'))
      await act(() => vi.advanceTimersByTimeAsync(1000))

      expect(screen.getByText(/Showing the last known status/)).toBeInTheDocument()
      expect(screen.getByTestId('speed-status')).toHaveTextContent('Connected')
      expect(screen.getByTestId('speed-path')).toHaveTextContent('Relay · connected in 120 ms')
      expect(screen.getByText('192.168.1.20:47100 · last used')).toBeInTheDocument()

      plugin.connectionInfo.mockResolvedValueOnce({ identity: 'id-studio', kind: 'connected', path: 'direct', connectMs: 24, directFailed: false, directProblem: '' })
      await act(() => vi.advanceTimersByTimeAsync(1000))
      expect(screen.getByTestId('speed-path')).toHaveTextContent('Direct · connected in 24 ms')
      expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('ignores an older status failure that arrives after a successful retry', async () => {
    vi.useFakeTimers()
    try {
      const { conn, plugin } = setup()
      let failOlderRead!: (error: Error) => void
      plugin.connectionInfo
        .mockImplementationOnce(() => new Promise((_, reject) => { failOlderRead = reject }))
        .mockRejectedValueOnce(new Error('Synthetic status failure'))
      render(<ConnectionSpeedScreen connection={speedOnly(conn)} identity="id-studio" />)
      await act(() => vi.advanceTimersByTimeAsync(1000))
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
      await act(async () => {})
      expect(screen.getByTestId('speed-status')).toHaveTextContent('Connected')

      await act(async () => failOlderRead(new Error('Older read failed')))
      expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows the path and reaches, with Try direct now and the timings under Advanced diagnostics', async () => {
    const { conn, plugin } = setup()
    const copy = vi.fn(async () => undefined)
    render(<ConnectionSpeedScreen connection={speedOnly(conn)} identity="id-studio" name="Studio" copy={copy} refreshMs={0} />)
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
    expect(await screen.findByTestId('speed-report')).toHaveTextContent('connect id-studi 42ms')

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

  it('updates the active route and copies the current label and safe diagnostics even without saved reaches', async () => {
    vi.useFakeTimers()
    try {
      const { conn, plugin } = setup()
      const direct: EngineConnectionInfo = { identity: 'id-studio', kind: 'connected', path: 'direct', directFailed: false }
      const relay: EngineConnectionInfo = { ...direct, path: 'relay', directProblem: 'via 203.0.113.5:443' }
      const accountRelay: EngineConnectionInfo = { ...relay, relayKind: 'mousse' }
      const accountLabel = 'Connected through Mousse relay (your Mousse ID)'
      const crash = deferred<string>()
      const copy = vi.fn(async (_text: string) => undefined)
      plugin.connectionInfo.mockResolvedValue(direct)
      plugin.reaches.mockResolvedValue({ reaches: [] })
      plugin.perfSpans.mockResolvedValue({ spans: [{ name: 'connect', subject: 'id-studi', startedAtMs: 0, marks: [], calls: 0, bytesIn: 0, bytesOut: 0, notes: ['via [2001:db8::5]:8443'] }] })
      render(<ConnectionSpeedScreen connection={conn} identity="id-studio" copy={copy} lastCrash={() => crash.promise} />)
      fireEvent.click(screen.getByRole('button', { name: 'Advanced diagnostics' }))
      await act(async () => {})
      const path = screen.getByTestId('speed-path')
      expect(path.textContent).toBe('Direct')

      plugin.connectionInfo.mockResolvedValue(accountRelay)
      await act(() => vi.advanceTimersByTimeAsync(1000))
      expect(path.textContent).toBe(accountLabel)
      expect(screen.getByTestId('speed-report')).toHaveTextContent('via Address hidden')
      expect(document.body.textContent).not.toMatch(/203\.0\.113\.5|2001:db8/)
      fireEvent.click(screen.getByRole('button', { name: 'Copy diagnostics' }))

      const lateRelay = deferred<EngineConnectionInfo>()
      plugin.connectionInfo.mockReturnValueOnce(lateRelay.promise).mockResolvedValue(direct)
      await act(() => vi.advanceTimersByTimeAsync(2000))
      await act(async () => lateRelay.resolve(accountRelay))
      expect(path.textContent).toBe('Direct')
      await act(async () => crash.resolve('previous relay: 203.0.113.5:443, then ::ffff:198.51.100.5'))
      expect(copy.mock.lastCall?.[0]).toContain('\nDirect\n')
      expect(copy.mock.lastCall?.[0]).toContain('previous relay: Address hidden, then Address hidden')
      expect(copy.mock.lastCall?.[0]).not.toMatch(/Mousse ID|203\.0\.113\.5|2001:db8|198\.51\.100\.5/)

      plugin.connectionInfo.mockResolvedValue(accountRelay)
      await act(() => vi.advanceTimersByTimeAsync(1000))
      fireEvent.click(screen.getByRole('button', { name: 'Copied' }))
      await act(async () => {})
      expect(copy.mock.lastCall?.[0]).toContain(accountLabel)

      plugin.connectionInfo.mockRejectedValueOnce(new Error('Status unavailable'))
      await act(() => vi.advanceTimersByTimeAsync(1000))
      expect(path.textContent).toBe('Relay')
      fireEvent.click(screen.getByRole('button', { name: 'Copied' }))
      await act(async () => {})
      expect(copy.mock.lastCall?.[0]).toContain('status connected (last known)\nRelay\n')

      plugin.connectionInfo.mockResolvedValue(relay)
      plugin.reaches.mockResolvedValue({ reaches: [{ kind: 'relay', host: 'relay.example.mousse.work', last: true }] })
      await act(() => vi.advanceTimersByTimeAsync(1000))
      expect(path.textContent).toBe('Relay')
      fireEvent.click(screen.getByRole('button', { name: 'Copied' }))
      await act(async () => {})
      expect(copy.mock.lastCall?.[0]).toContain('status connected\nRelay\n')
      expect(copy.mock.lastCall?.[0]).not.toMatch(/Mousse ID|relay\.example|203\.0\.113\.5/)
    } finally {
      vi.useRealTimers()
    }
  })

  it('never shows or copies a relay address: a hosted relay reads Mousse relay, another relay has no address', async () => {
    const { conn, plugin } = setup()
    plugin.reaches.mockResolvedValue({ reaches: [
      { kind: 'relay', host: '203.0.113.5:443', last: true },
      { kind: 'relay', host: 'relay-eu1.mousse.work:443', last: false },
      { kind: 'network', host: '192.168.1.20:47100', last: false },
    ] } as never)
    plugin.connectionInfo.mockResolvedValue({ identity: 'id-studio', kind: 'connected', path: 'relay', connectMs: 120, directFailed: false, directProblem: 'the relay 203.0.113.5:443 answered first.' } as never)
    plugin.perfSpans.mockResolvedValue({ spans: [{ name: 'connect', subject: 'id-studi', startedAtMs: 0, marks: [{ label: 'hello', elapsedMs: 42 }], calls: 1, bytesIn: 10, bytesOut: 20, notes: ['via 203.0.113.5:443', 'then relay-eu1.mousse.work:443'] }] } as never)
    const copy = vi.fn(async () => undefined)
    render(<ConnectionSpeedScreen connection={speedOnly(conn)} identity="id-studio" name="Studio" copy={copy} refreshMs={0} lastCrash={async () => 'dial 203.0.113.5:8443 failed'} />)
    expect(await screen.findByText('Address hidden · last used')).toBeInTheDocument()
    expect(screen.getByText('Mousse relay')).toBeInTheDocument()
    expect(screen.getByText('192.168.1.20:47100')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Advanced diagnostics' }))
    expect(await screen.findByTestId('speed-report')).toHaveTextContent('via relay; then Mousse relay')
    expect(document.body.textContent).not.toMatch(/203\.0\.113\.5|relay-eu1/)

    fireEvent.click(screen.getByRole('button', { name: 'Copy diagnostics' }))
    await waitFor(() => expect(copy).toHaveBeenCalled())
    const text = (copy.mock.calls[0] as unknown as [string])[0]
    expect(text).toContain('reach relay Address hidden (last)')
    expect(text).toContain('reach relay Mousse relay')
    expect(text).toContain('reach network 192.168.1.20:47100')
    expect(text).toContain('Direct: the relay relay answered first.')
    expect(text).toContain('dial relay failed')
    expect(text).not.toMatch(/203\.0\.113\.5|relay-eu1|:443|:8443/)
  })

  it('shows the owner\u2019s own relay by its address, and still hides a hosted relay addressed by IP', async () => {
    const { conn, plugin } = setup()
    plugin.reaches.mockResolvedValue({ reaches: [
      { kind: 'relay', host: '198.51.100.7:8443', last: true, own: true },
      { kind: 'relay', host: '203.0.113.5:443', last: false },
      { kind: 'relay', host: 'relay-eu1.mousse.work:443', last: false, own: true },
    ] } as never)
    plugin.connectionInfo.mockResolvedValue({ identity: 'id-studio', kind: 'connected', path: 'relay', connectMs: 120, directFailed: false, directProblem: 'the relay 203.0.113.5:443 answered first.' } as never)
    plugin.perfSpans.mockResolvedValue({ spans: [{ name: 'connect', subject: 'id-studi', startedAtMs: 0, marks: [{ label: 'hello', elapsedMs: 42 }], calls: 1, bytesIn: 10, bytesOut: 20, notes: ['via 198.51.100.7:8443', 'before it 203.0.113.5:443'] }] } as never)
    const copy = vi.fn(async () => undefined)
    render(<ConnectionSpeedScreen connection={speedOnly(conn)} identity="id-studio" name="Studio" copy={copy} refreshMs={0} lastCrash={async () => 'dial 203.0.113.5:8443 failed'} />)
    expect(await screen.findByText('198.51.100.7:8443 · last used')).toBeInTheDocument()
    expect(screen.getByText('Address hidden')).toBeInTheDocument()
    expect(screen.getByText('Mousse relay')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Advanced diagnostics' }))
    expect(await screen.findByTestId('speed-report')).toHaveTextContent('via 198.51.100.7:8443; before it relay')
    expect(document.body.textContent).not.toMatch(/203\.0\.113\.5|relay-eu1/)

    fireEvent.click(screen.getByRole('button', { name: 'Copy diagnostics' }))
    await waitFor(() => expect(copy).toHaveBeenCalled())
    const text = (copy.mock.calls[0] as unknown as [string])[0]
    expect(text).toContain('reach relay 198.51.100.7:8443 (last)')
    expect(text).toContain('reach relay Address hidden')
    expect(text).toContain('reach relay Mousse relay')
    expect(text).toContain('dial relay failed')
    expect(text).not.toMatch(/203\.0\.113\.5|relay-eu1|:443\b/)
  })

  it('names a punched path as direct QUIC', () => {
    expect(connectionLines({ identity: 'id', kind: 'connected', path: 'direct', directKind: 'quic', directFailed: false, relayKind: 'mousse' })[0]).toBe('Direct (QUIC)')
    expect(connectionLines({ identity: 'id', kind: 'connecting', path: 'relay', directFailed: false, relayKind: 'mousse' })[0]).toBe('Not connected')
  })

  it('adds the phone’s last crash to the diagnostics when there is one', async () => {
    const { conn } = setup()
    const copy = vi.fn(async () => undefined)
    const crash = 'Crash at 2026-12-08T20:48:33.512+0530 on thread "main" (app 0.1.0, preview)\njava.lang.NullPointerException'
    render(<ConnectionSpeedScreen connection={speedOnly(conn)} identity="id-studio" name="Studio" copy={copy} refreshMs={0} lastCrash={async () => crash} />)
    await screen.findByText('Relay · connected in 120 ms')
    fireEvent.click(screen.getByRole('button', { name: 'Advanced diagnostics' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Copy diagnostics' }))
    await waitFor(() => expect(copy).toHaveBeenCalled())
    expect((copy.mock.calls[0] as unknown as [string])[0]).toContain(`Last crash on this phone:\n${crash}`)
  })
})

describe('pairing failure text', () => {
  it('is one plain sentence that says what to do, never a raw code', () => {
    const codes = ['invalid_invitation', 'scan_in_app', 'own_device', 'invalid_address', 'invalid_code', 'no_route', 'unreachable', 'not_found', 'not_mousse', 'forbidden_address', 'needs_update', 'attempts_exhausted', 'wrong_code', 'declined', 'not_authorized', 'disconnected', 'storage', 'busy', 'internal', 'Pairing', 'weird_case']
    for (const code of [...codes, undefined]) {
      const text = pairingFailureText(code)
      expect(text).toMatch(/^[A-Z].*\.$/)
      expect(text).not.toMatch(/code=|_|Pairing:/)
    }
    expect(pairingFailureText('no_route')).toMatch(/same Wi-Fi/)
    expect(pairingFailureText('weird_case')).toBe(pairingFailureText())
  })
})

describe('PairComputerScreen failure', () => {
  it('says what went wrong in plain words when pairing fails', async () => {
    const { conn, emitPairing } = setup()
    await conn.start()
    render(<PairComputerScreen connection={conn} canScan scanQr={async () => 'mousse://pair#abc'} />)
    fireEvent.click(screen.getByRole('button', { name: 'Scan QR code' }))
    await waitFor(() => expect(screen.getByText('Connecting…')).toBeInTheDocument())
    act(() => emitPairing({ attemptId: 'a1', phase: 'failed', errorCode: 'no_route' }))
    expect(screen.getByText(pairingFailureText('no_route'))).toBeInTheDocument()
    expect(screen.queryByText(/code=/)).not.toBeInTheDocument()
  })

  it('never shows the raw error when the engine refuses a link before dialling', async () => {
    const { conn, plugin } = setup()
    await conn.start()
    // As Android rejected it on rc.7: the exception's name as the code, its text as the message.
    plugin.startPairing.mockRejectedValueOnce(Object.assign(new Error('Pairing: code=scan_in_app'), { code: 'Pairing' }))
    render(<PairComputerScreen connection={conn} canScan scanQr={async () => 'mousse://pair#abc'} />)
    fireEvent.click(screen.getByRole('button', { name: 'Scan QR code' }))
    expect(await screen.findByText('Pairing failed.')).toBeInTheDocument()
    expect(screen.queryByText(/code=|scan_in_app/)).not.toBeInTheDocument()
    expect(screen.getByText(pairingFailureText())).toBeInTheDocument()
  })
})

describe('an in-person link that was not scanned', () => {
  it('pastes, shows the computer’s id to compare, and pairs with the id confirmed', async () => {
    const { conn, plugin, emitPairing } = setup()
    await conn.start()
    const onPaired = vi.fn()
    render(<PairComputerScreen connection={conn} canScan onPaired={onPaired} />)
    fireEvent.click(screen.getByRole('button', { name: 'Paste link' }))
    fireEvent.change(screen.getByLabelText('Pairing link'), { target: { value: 'mousse://pair?n=Studio#inperson' } })
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    expect(await screen.findByText('Is this the right computer?')).toBeInTheDocument()
    expect(screen.getByLabelText('Computer id')).toHaveTextContent('0a1b 2c3d 4e5f 6071')
    expect(screen.getByText(/The link names Studio/)).toBeInTheDocument()
    // Nothing is sent before the person compared the id.
    expect(plugin.startPairing).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'The IDs match, pair' }))
    await waitFor(() => expect(plugin.startPairing).toHaveBeenCalledWith({ raw: 'mousse://pair?n=Studio#inperson', scanned: false, confirmed: '0a1b2c3d4e5f6071' }))
    act(() => emitPairing({ attemptId: 'a1', phase: 'awaiting_approval', computerName: 'Studio' }))
    expect(screen.getByText('Waiting for Allow on Studio')).toBeInTheDocument()
    act(() => emitPairing({ attemptId: 'a1', phase: 'paired', identity: 'id-s', computerName: 'Studio' }))
    expect(onPaired).toHaveBeenCalledWith('id-s', 'Studio')
  })

  it('goes back without pairing when the ids differ', async () => {
    const { conn, plugin } = setup()
    await conn.start()
    render(<PairComputerScreen connection={conn} canScan={false} />)
    fireEvent.change(screen.getByLabelText('Pairing link'), { target: { value: 'mousse://pair#inperson' } })
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Back' }))
    expect(screen.getByRole('button', { name: 'Continue' })).toBeInTheDocument()
    expect(plugin.startPairing).not.toHaveBeenCalled()
  })

  it('pairs straight away when scanned with the in-app scanner', async () => {
    const { conn, plugin } = setup()
    await conn.start()
    render(<PairComputerScreen connection={conn} canScan scanQr={async () => 'mousse://pair#inperson'} />)
    fireEvent.click(screen.getByRole('button', { name: 'Scan QR code' }))
    await waitFor(() => expect(plugin.startPairing).toHaveBeenCalledWith({ raw: 'mousse://pair#inperson', scanned: true }))
  })
})

describe('a pairing link opened from outside the app', () => {
  it('pairs as a pasted link does, whether it came before or after the screen opened', async () => {
    const { conn, plugin } = setup()
    await conn.start()
    pairLinks.open('mousse://pair?n=Studio#inperson')
    render(<PairComputerScreen connection={conn} canScan />)
    expect(await screen.findByText('Is this the right computer?')).toBeInTheDocument()
    expect(pairLinks.peek()).toBeUndefined()
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    act(() => pairLinks.open('mousse://pair#code1'))
    expect(await screen.findByLabelText('Pairing code')).toBeInTheDocument()
    expect(plugin.parsePairingInput).toHaveBeenLastCalledWith({ raw: 'mousse://pair#code1' })
  })

  it('hears the link that started the app once, and each one opened while it runs, but no other links', async () => {
    let opened: ((event: { url: string }) => void) | undefined
    const app = {
      getLaunchUrl: vi.fn(async () => ({ url: 'mousse://pair?n=Studio#launch' })),
      addListener: vi.fn(async (_name: string, listener: (event: { url: string }) => void) => {
        opened = listener
        return { remove: async () => undefined }
      }),
    }
    const stop = listenForPairLinks(app as never)
    await waitFor(() => expect(pairLinks.peek()).toBe('mousse://pair?n=Studio#launch'))
    pairLinks.take()
    listenForPairLinks(app as never)()
    expect(app.getLaunchUrl).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(opened).toBeDefined())
    opened!({ url: 'mousse://thread/abc' })
    expect(pairLinks.peek()).toBeUndefined()
    opened!({ url: 'mousse://pair#next' })
    expect(pairLinks.peek()).toBe('mousse://pair#next')
    stop()
    expect(isPairLink('MOUSSE://PAIR#x')).toBe(true)
    expect(isPairLink('mousse://pairing')).toBe(false)
  })
})

describe('one tap on a pairing link that starts the app', () => {
  it('pairs once, though Android brings the link both as the launch URL and as a replayed open', async () => {
    const { conn, plugin, emitPairing } = setup()
    await conn.start()
    const link = 'mousse://pair?n=Studio#abc'
    // As Capacitor does on Android: getLaunchUrl answers with the launch intent, and the listener gets it replayed
    // a little later, after the pairing screen has taken the first.
    let replay: (() => void) | undefined
    const app = {
      getLaunchUrl: vi.fn(async () => ({ url: link })),
      addListener: vi.fn(async (_name: string, listener: (event: { url: string }) => void) => {
        replay = () => listener({ url: link })
        return { remove: async () => undefined }
      }),
    }
    render(<PairComputerScreen connection={conn} canScan />)
    const stop = listenForPairLinks(app as never)
    await waitFor(() => expect(plugin.startPairing).toHaveBeenCalledTimes(1))
    act(() => replay!())
    act(() => emitPairing({ attemptId: 'a1', phase: 'failed', errorCode: 'no_route' }))
    expect(await screen.findByText('Pairing failed.')).toBeInTheDocument()
    // Nothing is left over to start a second pairing once the first one ends.
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(pairLinks.peek()).toBeUndefined()
    expect(plugin.startPairing).toHaveBeenCalledTimes(1)
    expect(plugin.parsePairingInput).toHaveBeenCalledTimes(1)
    stop()
  })

  /** A Capacitor App plugin whose launch answer and opens the test sends when it wants. */
  function appLinks(launch: string | undefined) {
    let answer!: (value: { url: string } | undefined) => void
    let opened: ((event: { url: string }) => void) | undefined
    const app = {
      getLaunchUrl: vi.fn(() => new Promise<{ url: string } | undefined>((resolve) => { answer = resolve })),
      addListener: vi.fn(async (_name: string, listener: (event: { url: string }) => void) => {
        opened = listener
        return { remove: async () => undefined }
      }),
    }
    return {
      app: app as never,
      answerLaunch: async () => { await act(async () => answer(launch ? { url: launch } : undefined)) },
      open: async (url: string) => {
        await waitFor(() => expect(opened).toBeDefined())
        act(() => opened!({ url }))
      },
    }
  }

  it('pairs once when the replayed open comes before the launch answer', async () => {
    let clock = 1_000
    const link = 'mousse://pair#abc'
    const links = appLinks(link)
    const stop = listenForPairLinks(links.app, () => clock)
    await links.open(link)
    expect(pairLinks.take()).toBe(link)
    clock += 300
    await links.answerLaunch()
    expect(pairLinks.peek()).toBeUndefined()
    stop()
  })

  it('opens the same link again when the person taps it later, after backing out', async () => {
    const { conn, plugin } = setup()
    await conn.start()
    let clock = 1_000
    const link = 'mousse://pair#code1'
    // Only getLaunchUrl brings the first tap: no replay comes.
    const links = appLinks(link)
    render(<PairComputerScreen connection={conn} canScan />)
    const stop = listenForPairLinks(links.app, () => clock)
    await links.answerLaunch()
    expect(await screen.findByLabelText('Pairing code')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(screen.queryByLabelText('Pairing code')).not.toBeInTheDocument()
    // Some seconds later the person goes back to the chat and taps the same link.
    clock += 8_000
    await links.open(link)
    expect(await screen.findByLabelText('Pairing code')).toBeInTheDocument()
    expect(plugin.parsePairingInput).toHaveBeenCalledTimes(2)
    stop()
  })

  it('drops only one copy, only at startup, and only of the launch link', async () => {
    let clock = 1_000
    const link = 'mousse://pair#abc'
    const links = appLinks(link)
    const stop = listenForPairLinks(links.app, () => clock)
    await links.answerLaunch()
    expect(pairLinks.take()).toBe(link)
    // Another link at startup is its own tap; the launch link's replay is dropped once; a second open of it is a tap.
    await links.open('mousse://pair#other')
    expect(pairLinks.take()).toBe('mousse://pair#other')
    await links.open(link)
    expect(pairLinks.take()).toBeUndefined()
    await links.open(link)
    expect(pairLinks.take()).toBe(link)
    stop()
    // A later listener (the app mounted again) never drops anything.
    const again = appLinks(undefined)
    const stopAgain = listenForPairLinks(again.app, () => clock)
    await again.open(link)
    expect(pairLinks.take()).toBe(link)
    stopAgain()
  })
})

describe('the keyboard on the pairing screen', () => {
  it('keeps the form\u2019s button out of the scroll area, and brings the field typed in back into sight when that area changes size', async () => {
    const { conn, plugin } = setup()
    await conn.start()
    const scrolled: Element[] = []
    const original = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = function (this: Element) { scrolled.push(this) }
    const resized: Array<() => void> = []
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { resized.push(callback) }
      observe() {}
      disconnect() {}
    })
    try {
      const { container } = render(<PairComputerScreen connection={conn} canScan />)
      fireEvent.click(screen.getByRole('button', { name: 'Pair with IP' }))
      const host = await screen.findByLabelText('Host or IP')
      const pair = screen.getByRole('button', { name: 'Pair' }) as HTMLButtonElement
      // Pair sits below the scroll area, not in it, and still submits the form.
      const area = container.querySelector('.m-pair__scroll')!
      expect(area.contains(host)).toBe(true)
      expect(area.contains(pair)).toBe(false)
      expect(pair.form).toBe(host.closest('form'))
      // The keyboard opens, grows or the phone turns: the scroll area changes size.
      act(() => resized.forEach((callback) => callback()))
      expect(scrolled).toEqual([])
      // Focus brings the field fully into sight once laid out (Android's own scroll keeps only the caret in sight).
      host.focus()
      await waitFor(() => expect(scrolled).toEqual([host]))
      act(() => resized.forEach((callback) => callback()))
      expect(scrolled).toEqual([host, host])
      fireEvent.change(host, { target: { value: '192.168.1.20' } })
      fireEvent.change(screen.getByLabelText('IP pairing code'), { target: { value: 'ABCD-EFGH-JKMN' } })
      fireEvent.click(pair)
      await waitFor(() => expect(plugin.pairWithIp).toHaveBeenCalled())
    } finally {
      Element.prototype.scrollIntoView = original
      vi.unstubAllGlobals()
    }
  })
})
