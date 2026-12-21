import { createServer } from 'node:http'
import { Capacitor, CapacitorHttp } from '@capacitor/core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { nativeReportsHttp, reportOrigin } from '../../src/reports/reportsApi'

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: vi.fn() },
  CapacitorHttp: { post: vi.fn() },
}))

afterEach(() => vi.resetAllMocks())

describe('sending reports and withdrawal keys over HTTP', () => {
  const body = { action: 'revoke', revokeToken: 'synthetic-not-a-real-withdrawal-key' }

  it('disables automatic redirects in the native HTTP bridge', async () => {
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true)
    vi.mocked(CapacitorHttp.post).mockResolvedValue({
      status: 307, data: '', url: 'https://reports.example.test/v1/reports',
      headers: { location: 'https://other.example.test/v1/reports' },
    })
    await expect(nativeReportsHttp({ url: 'https://reports.example.test/v1/reports', body, timeoutMs: 500 })).resolves.toMatchObject({ status: 307 })
    expect(CapacitorHttp.post).toHaveBeenCalledOnce()
    expect(CapacitorHttp.post).toHaveBeenCalledWith(expect.objectContaining({
      url: 'https://reports.example.test/v1/reports', data: body, disableRedirects: true,
    }))
  })

  it('stops a browser POST redirect before sending another request', async () => {
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(false)
    const requested: string[] = []
    const server = createServer((request, response) => {
      requested.push(request.url ?? '')
      request.resume()
      response.writeHead(307, { location: '/unexpected' }).end()
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('No test server address')
      const url = `http://127.0.0.1:${address.port}/v1/reports`
      await expect(nativeReportsHttp({ url, body, timeoutMs: 1500 })).rejects.toThrow()
      expect(requested).toEqual(['/v1/reports'])
    } finally {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it('accepts only the HTTPS origins supported by the Plus address setting', () => {
    expect(reportOrigin('https://Reports.example.test:7443/')).toBe('https://reports.example.test:7443')
    expect(reportOrigin('https://api.mousse.work')).toBe('https://api.mousse.work')
    for (const invalid of ['', 'http://reports.example.test', 'https://user@reports.example.test', 'https://reports.example.test/elsewhere']) {
      expect(reportOrigin(invalid)).toBeUndefined()
    }
  })
})
