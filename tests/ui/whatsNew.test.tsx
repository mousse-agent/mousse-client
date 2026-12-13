import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { Preferences } from '@capacitor/preferences'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChangelogRelease, WhatsNewStore } from '../../src/ui/lib/changelog'

const CHANGELOG: ChangelogRelease[] = [
  { version: '0.4.9-rc.2', date: '2026-12-13', items: Array.from({ length: 20 }, (_, index) => `Change ${index + 1}.`) },
  { version: '0.4.9-rc.1', date: '2026-12-13', items: ['Rc one.'] },
  { version: '0.4.8', date: '2026-12-12', items: ['Eight.'] },
  { version: '0.4.7', date: '2026-12-11', items: ['Seven.'] }
]

// The build bundles the real changelog; these tests bring their own.
vi.mock('../../src/ui/lib/changelog', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../src/ui/lib/changelog')>()), BUNDLED_CHANGELOG: CHANGELOG }))

const { preferencesWhatsNewStore, resetWhatsNew, startWhatsNew, WHATS_NEW_KEY } = await import('../../src/ui/lib/changelog')
const { installMatchMedia, renderApp } = await import('./helpers')

function memoryStore(seen?: string) {
  const state = { seen }
  const store: WhatsNewStore = { read: async () => state.seen, write: async (value) => { state.seen = value }, usedBefore: async () => state.seen !== undefined }
  return { store, state }
}

beforeEach(() => {
  installMatchMedia()
  vi.stubEnv('VITE_WHATS_NEW_IN_DEV', '1')
})
afterEach(() => {
  resetWhatsNew()
  vi.unstubAllEnvs()
})

describe("What's new", () => {
  it('shows every version since the last seen one, the first 8 lines of each, and how many more there are', async () => {
    const { store } = memoryStore('0.4.8')
    startWhatsNew({ store, current: '0.4.9-rc.2', changelog: CHANGELOG })
    renderApp({ signedIn: true })

    const sheet = await screen.findByRole('dialog', { name: "What's new in Mousse" })
    expect(within(sheet).getByText('Changes since 0.4.8')).toBeInTheDocument()
    const versions = within(sheet).getAllByRole('region').map((region) => region.getAttribute('aria-label'))
    expect(versions).toEqual(['Mousse 0.4.9-rc.2', 'Mousse 0.4.9-rc.1'])
    const latest = within(sheet).getByRole('region', { name: 'Mousse 0.4.9-rc.2' })
    expect(within(latest).getAllByRole('listitem')).toHaveLength(8)
    expect(within(latest).getByText('12 more changes')).toBeInTheDocument()
    expect(within(latest).getByText('13 Dec 2026')).toBeInTheDocument()
  })

  it('remembers the version when closed, so it does not show again on the next launch', async () => {
    const { store, state } = memoryStore('0.4.7')
    startWhatsNew({ store, current: '0.4.9-rc.2', changelog: CHANGELOG })
    const first = renderApp({ signedIn: true })
    const sheet = await screen.findByRole('dialog', { name: "What's new in Mousse" })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(state.seen).toBe('0.4.9-rc.2'))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: "What's new in Mousse" })).not.toBeInTheDocument())
    first.unmount()

    startWhatsNew({ store, current: '0.4.9-rc.2', changelog: CHANGELOG })
    renderApp({ signedIn: true })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
    expect(screen.queryByRole('dialog', { name: "What's new in Mousse" })).not.toBeInTheDocument()
  })

  it('See all changes closes it, remembers it and opens the full changelog', async () => {
    const { store, state } = memoryStore('0.4.8')
    startWhatsNew({ store, current: '0.4.9-rc.2', changelog: CHANGELOG })
    renderApp({ signedIn: true })
    const sheet = await screen.findByRole('dialog', { name: "What's new in Mousse" })
    fireEvent.click(within(sheet).getByRole('button', { name: 'See all changes' }))
    await waitFor(() => expect(state.seen).toBe('0.4.9-rc.2'))

    expect(await screen.findByRole('heading', { level: 1, name: 'Changelog' })).toBeInTheDocument()
    const page = screen.getByRole('main')
    expect(within(page).getAllByRole('region').map((region) => region.getAttribute('aria-label'))).toEqual(CHANGELOG.map((release) => `Mousse ${release.version}`))
    expect(within(page).getAllByRole('listitem')).toHaveLength(23)
  })

  it('does not show on a fresh install, and remembers the version', async () => {
    const { store, state } = memoryStore()
    startWhatsNew({ store, current: '0.4.9-rc.2', changelog: CHANGELOG })
    renderApp({ signedIn: true })
    await waitFor(() => expect(state.seen).toBe('0.4.9-rc.2'))
    expect(screen.queryByRole('dialog', { name: "What's new in Mousse" })).not.toBeInTheDocument()
  })

  it('does not show after a downgrade or a reopen of the same version', async () => {
    for (const [seen, current] of [['0.4.9-rc.2', '0.4.9-rc.1'], ['0.4.9-rc.2', '0.4.9-rc.2']]) {
      const { store, state } = memoryStore(seen)
      startWhatsNew({ store, current, changelog: CHANGELOG })
      const view = renderApp({ signedIn: true })
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
      expect(screen.queryByRole('dialog', { name: "What's new in Mousse" })).not.toBeInTheDocument()
      expect(state.seen).toBe(seen)
      view.unmount()
    }
  })

  it('is off in a development build', () => {
    vi.stubEnv('VITE_WHATS_NEW_IN_DEV', '')
    expect(startWhatsNew({ store: memoryStore('0.4.7').store, current: '0.4.8' })).toBeNull()
  })
})

describe('Settings, About', () => {
  it('lists every version, newest first, with dates, on its own page', async () => {
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'settings' }] })
    const about = screen.getByRole('region', { name: 'About' })
    fireEvent.click(within(about).getByRole('button', { name: /Changelog/ }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Changelog' })).toBeInTheDocument()
    const page = screen.getByRole('main')
    expect(within(page).getByRole('region', { name: 'Mousse 0.4.7' })).toHaveTextContent('11 Dec 2026')
    expect(within(page).queryByText(/more change/)).not.toBeInTheDocument()
    fireEvent.click(within(page).getByRole('button', { name: 'Back' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Settings' })).toBeInTheDocument()
  })
})

describe('the saved last seen version', () => {
  beforeEach(async () => {
    localStorage.clear()
    await Preferences.clear()
  })

  it('is kept in the saved settings, and a phone with nothing saved counts as a fresh install', async () => {
    expect(await preferencesWhatsNewStore.usedBefore()).toBe(false)
    await preferencesWhatsNewStore.write('0.4.8')
    expect(await preferencesWhatsNewStore.read()).toBe('0.4.8')
    expect((await Preferences.get({ key: WHATS_NEW_KEY })).value).toBe('0.4.8')
    // Its own record alone does not count as data from an earlier version.
    await Preferences.clear()
    localStorage.clear()
    await Preferences.set({ key: WHATS_NEW_KEY, value: '0.4.8' })
    localStorage.clear()
    expect(await preferencesWhatsNewStore.usedBefore()).toBe(false)
  })

  it('counts any setting an earlier version saved as an update', async () => {
    await Preferences.set({ key: 'mousse.appearance', value: '{}' })
    expect(await preferencesWhatsNewStore.usedBefore()).toBe(true)
  })
})
