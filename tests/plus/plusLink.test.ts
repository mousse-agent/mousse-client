import { describe, expect, it, vi } from 'vitest'
import { isPlausibleEmail, plusLinkClient, plusLinkPageUrl, plusLinkResult } from '../../src/plus/plusLink'
import type { MousseNetPluginInterface } from '../../src/net/engine/contract'

describe('plusLinkPageUrl', () => {
  it('puts the code and the email in the fragment, never in the query', () => {
    const url = new URL(plusLinkPageUrl('https://dash.mousse.work/link', 'ABCD-EFGH', { email: ' ada@example.com ' }))
    expect(url.origin + url.pathname).toBe('https://dash.mousse.work/link')
    expect(url.search).toBe('')
    expect(new URLSearchParams(url.hash.slice(1)).get('code')).toBe('ABCD-EFGH')
    expect(new URLSearchParams(url.hash.slice(1)).get('email')).toBe('ada@example.com')
  })

  it('names Google as the provider and replaces any fragment Plus sent', () => {
    const url = new URL(plusLinkPageUrl('https://dash.mousse.work/link#old', 'WXYZ-1234', { provider: 'google' }))
    expect(url.hash).toBe('#code=WXYZ-1234&provider=google')
  })

  it('refuses a page that is not https', () => {
    expect(() => plusLinkPageUrl('http://dash.mousse.work/link', 'ABCD-EFGH', { provider: 'google' })).toThrow(/https/)
  })
})

describe('plusLinkClient', () => {
  it('is undefined without a plugin or without the Plus link calls', () => {
    expect(plusLinkClient(undefined)).toBeUndefined()
    expect(plusLinkClient({} as MousseNetPluginInterface)).toBeUndefined()
  })

  it('calls the plugin when the build has the Plus link calls', async () => {
    const plugin = {
      plusLinkStart: vi.fn(async () => ({ userCode: 'C', verifyUrl: 'https://x/link', expiresAt: 1, pollMs: 1000 })),
      plusLinkStatus: vi.fn(async () => ({ linked: false, pending: true })),
      plusLinkCancel: vi.fn(async () => undefined),
    } as unknown as MousseNetPluginInterface
    const client = plusLinkClient(plugin)!
    await client.start()
    await client.status()
    await client.cancel()
    expect(plugin.plusLinkStart).toHaveBeenCalled()
    expect(plugin.plusLinkStatus).toHaveBeenCalled()
    expect(plugin.plusLinkCancel).toHaveBeenCalled()
  })
})

describe('plusLinkResult', () => {
  it('maps the engine status to a finished result', () => {
    expect(plusLinkResult({ linked: false, pending: true })).toBeUndefined()
    expect(plusLinkResult({ linked: true, pending: false, linkResult: 'approved' })).toBe('approved')
    expect(plusLinkResult({ linked: false, pending: false, linkResult: 'denied' })).toBe('denied')
    expect(plusLinkResult({ linked: false, pending: false, linkResult: 'expired' })).toBe('expired')
    expect(plusLinkResult({ linked: false, pending: false, linkResult: 'gone' })).toBe('expired')
  })
})

describe('isPlausibleEmail', () => {
  it('accepts an address and refuses plain text', () => {
    expect(isPlausibleEmail('ada@example.com')).toBe(true)
    expect(isPlausibleEmail('ada')).toBe(false)
    expect(isPlausibleEmail('ada@example')).toBe(false)
  })
})
