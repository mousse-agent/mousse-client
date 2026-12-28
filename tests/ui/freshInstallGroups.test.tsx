// A fresh install: no Mousse Plus, no computer, no Groups. The phone's native plugins alone are faked.
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createFakePlus } from '../../src/ui/dev/fakePlus'
import { forgetJoins } from '../../src/ui/groups/JoinGroupSheet'
import { installMatchMedia, renderApp } from './helpers'

const phone = vi.hoisted(() => ({
  /** This build can open Groups without any server. */
  can: true,
  profile: undefined as string | undefined,
  prepare: async (): Promise<unknown> => ({}),
  asked: [] as string[],
  requests: [] as string[],
  heard: new Map<string, Set<(event: unknown) => void>>(),
}))
vi.mock('@capacitor/core', async original => {
  const real = await original<typeof import('@capacitor/core')>()
  const groups: Record<string, (args: never) => unknown> = {
    session: () => phone.profile
      ? { profileId: phone.profile, sessionId: `s-${phone.profile}`, channelsV1: true, manageV1: true, chatV1: true, writable: false, permissionMethods: [] }
      : { channelsV1: false, prepareV1: phone.can },
    prepare: () => phone.prepare(),
    request: ({ method }: { method: string }) => {
      phone.requests.push(method)
      if (method === 'groups.list') return { groups: [] }
      throw { code: 'unavailable' }
    },
  }
  return {
    ...real,
    Capacitor: { isNativePlatform: () => true, isPluginAvailable: () => true, getPlatform: () => 'android', convertFileSrc: (path: string) => path },
    registerPlugin: (name: string, ...rest: [never]) => name !== 'MousseNet' && name !== 'MousseGroups' ? real.registerPlugin(name, ...rest)
      : new Proxy({}, { get: (_, method: string) => async (...args: [never, (event: unknown) => void]) => {
        if (name !== 'MousseGroups') return method === 'addListener' ? { remove: async () => {} } : undefined
        if (method === 'addListener') {
          const [event, callback] = args as unknown as [string, (event: unknown) => void]
          const all = phone.heard.get(event) ?? new Set()
          phone.heard.set(event, all.add(callback))
          return { remove: async () => { all.delete(callback) } }
        }
        phone.asked.push(method)
        return groups[method]?.(args[0])
      } }),
  }
})

const changed = () => { for (const hear of [...phone.heard.get('sessionChanged') ?? []]) hear({}) }
/** As the phone does it: the profile is there, the page hears of it, then the call answers. */
const opens = async () => { phone.profile = 'fresh'; changed(); return {} }

beforeEach(() => {
  installMatchMedia()
  Object.assign(phone, { can: true, profile: undefined, prepare: opens })
  phone.asked.length = phone.requests.length = 0
  phone.heard.clear()
})
afterEach(() => { cleanup(); forgetJoins(); localStorage.clear() })

const JOIN = 'Join a Group with a link'
const button = (name: string) => screen.queryByRole('button', { name })
const start = async () => {
  renderApp({ plus: createFakePlus({ linked: false }) })
  await screen.findByRole('button', { name: 'Sign in with Mousse ID' })
}
const tap = async () => fireEvent.click(await screen.findByRole('button', { name: JOIN }))
const linkField = () => screen.queryByRole('textbox', { name: 'Invite link' })

it('joins with a link right from the first screen, without a sign-in, and leads back there', async () => {
  await start()
  const join = await screen.findByRole('button', { name: JOIN })
  expect(join).toHaveAccessibleDescription('Use your own server without signing in.')
  expect(button('Open Groups')).toBeNull()
  // Nothing is opened or made on the phone before the person asks.
  expect(phone.asked).not.toContain('prepare')
  fireEvent.click(join)
  expect(await screen.findByRole('textbox', { name: 'Invite link' })).toBeVisible()
  expect(phone.asked.filter(method => method === 'prepare')).toHaveLength(1)
  // Opening them asks no server anything about a link.
  expect(phone.requests.filter(method => method !== 'groups.list')).toEqual([])
  // Its session is read once: a second time would close the sheet again.
  expect(phone.asked.filter(method => method === 'session')).toHaveLength(2)
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
  expect(linkField()).toBeVisible()

  fireEvent.click(screen.getByRole('button', { name: 'Close' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Back to start' }))
  expect(await screen.findByRole('button', { name: 'Open Groups' })).toBeEnabled()
  expect(button(JOIN)).toBeNull()
  expect(button('Sign in with Mousse ID')).toBeEnabled()
  // Opened again, it is the person's Groups: the link is asked for only when they choose to join.
  fireEvent.click(button('Open Groups')!)
  await screen.findByRole('button', { name: 'Back to start' })
  expect(linkField()).toBeNull()
})

it('opens the link too where the phone had the profile already and tells of no change', async () => {
  phone.prepare = async () => { phone.profile = 'kept'; return {} }
  await start()
  await tap()
  expect(await screen.findByRole('textbox', { name: 'Invite link' })).toBeVisible()
})

it('says that it is opening, and says why it could not, with another try only where that can help', async () => {
  let refuse!: (reason: unknown) => void
  phone.prepare = () => new Promise((_, reject) => { refuse = reject })
  await start()
  await tap()
  expect(screen.getByText('Opening Groups on this phone…')).toBeVisible()
  expect(button(JOIN)).toBeNull()
  await act(async () => refuse({ code: 'storage_unavailable' }))
  expect(screen.getByText('This phone can’t save Groups right now. Try again later.')).toBeVisible()
  await tap()
  await act(async () => refuse({ code: 'broken_profile' }))
  expect(screen.getByText('Groups saved on this phone can’t be read, so they can’t be opened. Nothing was changed.')).toBeVisible()
  expect(button(JOIN)).toBeNull()
  expect(button('Sign in with Mousse ID')).toBeEnabled()
})

it('offers it again where it opened and there is still no session, and opens the link on the try that works', async () => {
  phone.prepare = async () => { changed(); return {} }
  await start()
  await tap()
  expect(await screen.findByText('Couldn’t open Groups on this phone. Try again.')).toBeVisible()
  expect(linkField()).toBeNull()
  phone.prepare = opens
  await tap()
  expect(await screen.findByRole('textbox', { name: 'Invite link' })).toBeVisible()
})

it('does not take the person away from a sign-in they began meanwhile', async () => {
  let opened!: () => void
  phone.prepare = () => new Promise<unknown>(resolve => { opened = () => { void opens().then(resolve) } })
  await start()
  await tap()
  fireEvent.click(button('Sign in with Mousse ID')!)
  await act(async () => opened())
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
  expect(linkField()).toBeNull()
  expect(button('Back to start')).toBeNull()
})

it('offers nothing of it in a build that can’t open Groups by itself', async () => {
  phone.can = false
  await start()
  await waitFor(() => expect(phone.asked).toContain('session'))
  expect(button(JOIN)).toBeNull()
  expect(button('Open Groups')).toBeNull()
})
