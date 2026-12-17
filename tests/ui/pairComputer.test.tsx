import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { EngineMousseConnection } from '../../src/connection/engineConnection'
import { PairComputerScreen, typedIpCode } from '../../src/ui/screens/PairComputerScreen'
import { ConnectionSpeedScreen, connectionLines } from '../../src/ui/screens/ConnectionSpeedScreen'
import type { SessionLink } from '../../src/net/session'
import type { BootStorage } from '../../src/connection/bootCache'
import type { EngineComputerStatus, EngineComputersChangedEvent, EngineConnectionInfo, EnginePerfSpan, EngineReach, MousseNetPluginInterface, PairingUpdateEvent } from '../../src/net/engine/contract'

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
    connectionInfo: vi.fn(async ({ identity }: { identity: string }): Promise<EngineConnectionInfo> => ({ identity, kind: 'connected', path: 'relay', connectMs: 120, directFailed: false, directProblem: 'not found on this network.' })),
    reaches: vi.fn(async (): Promise<{ reaches: EngineReach[] }> => ({ reaches: [{ kind: 'network', host: '192.168.1.20:47100', last: true }, { kind: 'relay', host: 'relay.mousse', last: false }] })),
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
