// The ways into Groups, down to the phone's native plugins, which alone are faked.
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createFakePlus } from '../../src/ui/dev/fakePlus'
import { installMatchMedia, renderApp } from './helpers'

/** Every call to the phone's Groups, by name: the hosted ones (MousseNet) and the private ones (MousseGroups). */
const asked = vi.hoisted(() => [] as string[])
vi.mock('@capacitor/core', async original => {
  const real = await original<typeof import('@capacitor/core')>()
  const answers: Record<string, () => unknown> = {
    hostedSession: () => ({ profileId: 'p', sessionId: 's', pending: null }),
    hostedRequest: () => ({ groups: [] }),
    session: () => ({ profileId: 'p', sessionId: 's', channelsV1: true, writable: true }),
    request: () => ({ groups: [] }),
    addListener: () => ({ remove: async () => {} }),
  }
  return {
    ...real,
    Capacitor: { isNativePlatform: () => true, isPluginAvailable: () => true, getPlatform: () => 'android', convertFileSrc: (path: string) => path },
    registerPlugin: (name: string, ...rest: [never]) => name !== 'MousseNet' && name !== 'MousseGroups' ? real.registerPlugin(name, ...rest)
      : new Proxy({}, { get: (_, method: string) => async () => { asked.push(`${name}.${method}`); return answers[method]?.() } }),
  }
})

const tabs = () => within(screen.getByRole('tablist', { name: 'Home' })).getAllByRole('tab').map(tab => tab.getAttribute('aria-label'))

beforeEach(() => { installMatchMedia(); asked.length = 0 })
afterEach(() => { cleanup() })

it('has the tab, and starts the account’s Groups once it opens', async () => {
  renderApp({ signedIn: true, plus: createFakePlus({ linked: true }) })
  await screen.findByText('Landing page copy')
  expect(tabs()).toEqual(['Threads', 'Bots', 'Groups'])
  fireEvent.click(screen.getByRole('tab', { name: 'Groups' }))
  await waitFor(() => expect(asked).toContain('MousseNet.hostedRequest'))
  expect(asked).toContain('MousseNet.hostedSession')
})

it('offers the phone’s own Groups on the first screen', async () => {
  renderApp({ plus: createFakePlus({ linked: false }) })
  expect(await screen.findByRole('button', { name: 'Open Groups' })).toBeEnabled()
  expect(asked).toContain('MousseGroups.session')
})
