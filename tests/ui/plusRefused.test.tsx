import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, screen, waitFor } from '@testing-library/react'
import { createFakePlus } from '../../src/ui/dev/fakePlus'
import { refusedByPlus } from '../../src/ui/hooks/plus'
import { installMatchMedia, renderApp } from './helpers'

const app = vi.hoisted(() => ({ listeners: [] as Array<(state: { isActive: boolean }) => void> }))
vi.mock('@capacitor/app', async (original) => {
  const real = await original<typeof import('@capacitor/app')>()
  return {
    ...real,
    App: {
      ...real.App,
      addListener: async (name: string, listener: (state: { isActive: boolean }) => void) => {
        if (name === 'appStateChange') app.listeners.push(listener)
        return { remove: async () => undefined }
      },
    },
  }
})

beforeEach(() => {
  installMatchMedia()
  app.listeners = []
})

describe('a phone unlinked in the dashboard', () => {
  it('signs out at start and shows the first screen', async () => {
    const plus = createFakePlus({ linked: true, refused: true })
    renderApp({ plus })
    expect(await screen.findByRole('button', { name: 'Sign in with Mousse ID' })).toBeInTheDocument()
    expect(plus.calls).toContain('unlink')
    expect(screen.queryByText(/Active/)).not.toBeInTheDocument()
  })

  it('signs out when the account says so while the app runs', async () => {
    const plus = createFakePlus({ linked: true })
    renderApp({ plus })
    expect(await screen.findByRole('button', { name: 'Settings' })).toBeInTheDocument()
    act(() => plus.revoke())
    expect(await screen.findByRole('button', { name: 'Sign in with Mousse ID' })).toBeInTheDocument()
  })

  it('reads the status again on return to the app', async () => {
    const plus = createFakePlus({ linked: true })
    const status = vi.spyOn(plus, 'status')
    renderApp({ plus })
    expect(await screen.findByRole('button', { name: 'Settings' })).toBeInTheDocument()
    await waitFor(() => expect(app.listeners.length).toBeGreaterThan(0))
    const before = status.mock.calls.length
    act(() => { for (const listener of app.listeners) listener({ isActive: true }) })
    await waitFor(() => expect(status.mock.calls.length).toBeGreaterThan(before))
  })

  it('counts as refused only while still linked and the account says signed out', async () => {
    const plus = createFakePlus({ linked: true, refused: true })
    expect(await refusedByPlus(plus, await plus.status())).toBe(true)
    expect(await refusedByPlus(plus, { state: 'unlinked', fetchedAt: 0 })).toBe(false)
    expect(await refusedByPlus(createFakePlus({ linked: true }), { state: 'connected', fetchedAt: 0 })).toBe(false)
    const old = { ...plus, accountStatus: undefined }
    expect(await refusedByPlus(old, { state: 'connected', fetchedAt: 0 })).toBe(false)
  })

  it('does not count a moment without a link as a refusal', async () => {
    const plus = createFakePlus({ linked: true })
    const settling = { ...plus, accountStatus: async () => ({ state: 'signed_out' as const }) }
    expect(await refusedByPlus(settling, { state: 'connected', fetchedAt: 0 })).toBe(false)
    const refused = { ...plus, accountStatus: async () => ({ state: 'signed_out' as const, why: 'refused' }) }
    expect(await refusedByPlus(refused, { state: 'connected', fetchedAt: 0 })).toBe(true)
  })
})
