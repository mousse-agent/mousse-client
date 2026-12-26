// The switch that hides Groups (src/ui/groups/preview.ts), off and on, with only the phone's native plugins faked.
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cachedGroups, GROUPS_LIST_KEY, openGroupsScope, savedList } from '../../src/connection/groupsCache'
import { createFakePlus } from '../../src/ui/dev/fakePlus'
import { shownChanges } from '../../src/ui/lib/changelog'
import { atlas } from './atlas'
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

const preview = (on: boolean) => vi.stubEnv('VITE_MOUSSE_GROUPS_PREVIEW', on ? '1' : '')
const tabs = () => within(screen.getByRole('tablist', { name: 'Home' })).getAllByRole('tab').map(tab => tab.getAttribute('aria-label'))
const selected = () => screen.getByRole('tab', { selected: true }).getAttribute('aria-label')
/** Long enough for a start of Groups that should not happen to show. */
const settle = () => act(async () => { for (let turn = 0; turn < 20; turn++) await Promise.resolve() })

beforeEach(() => { installMatchMedia(); asked.length = 0 })
afterEach(() => { cleanup(); vi.unstubAllEnvs() })

describe('Groups hidden', () => {
  // A value other than 1 is not an opt-in.
  it.each(['', '0', 'true'])('shows no tab and asks the phone’s Groups nothing (switch: "%s")', async value => {
    vi.stubEnv('VITE_MOUSSE_GROUPS_PREVIEW', value)
    renderApp({ signedIn: true, plus: createFakePlus({ linked: true }) })
    await screen.findByText('Landing page copy')
    expect(tabs()).toEqual(['Threads', 'Bots'])
    // Also with the keyboard, which goes round the tabs there are.
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Threads' }), { key: 'End' })
    expect(selected()).toBe('Bots')
    await settle()
    expect(asked).toEqual([])
  })

  it.each([['on the first screen', false], ['on a linked phone without computers', true]] as const)('offers no Groups %s', async (_, linked) => {
    preview(false)
    renderApp({ plus: createFakePlus({ linked }) })
    await screen.findByText(linked ? 'No computers yet' : 'Sign in with Mousse ID')
    await settle()
    expect(screen.queryByRole('button', { name: 'Open Groups' })).toBeNull()
    expect(screen.queryByRole('tab', { name: 'Groups' })).toBeNull()
    expect(asked).toEqual([])
  })

  it('keeps the saved Groups and the last tab for a build that shows them', async () => {
    const saved = openGroupsScope('groups:hosted', 'p')
    saved.write(GROUPS_LIST_KEY, savedList([atlas()], 1))
    localStorage.setItem('mousse.sidebar.tab', 'groups')
    preview(false)
    const off = renderApp({ signedIn: true, plus: createFakePlus({ linked: true }) })
    await screen.findByText('Landing page copy')
    expect(selected()).toBe('Threads')
    await settle()
    expect(cachedGroups(saved.peek(GROUPS_LIST_KEY))?.map(group => group.groupId)).toEqual(['atlas'])
    off.unmount()

    preview(true)
    renderApp({ signedIn: true, plus: createFakePlus({ linked: true }) })
    await waitFor(() => expect(selected()).toBe('Groups'))
  })

  it('still opens the group chats an older computer lists, from Bots', async () => {
    preview(false)
    renderApp({ signedIn: true })
    await screen.findByText('Landing page copy')
    fireEvent.click(screen.getByRole('tab', { name: 'Bots' }))
    // Opens nothing on a phone, and is of Groups.
    expect(screen.queryByText('Team space')).toBeNull()
    fireEvent.click(within(screen.getByRole('region', { name: 'Recent' })).getByText('Release crew'))
    expect(await screen.findByRole('heading', { name: 'Release crew' })).toBeVisible()
  })

  it('leaves Groups out of the changes the app lists, and nothing else', () => {
    const changes = [
      { version: '0.3.0', items: ['Groups have their own tab now.', 'Group by status folds the threads at work.', 'Tag a bot in a Group.'] },
      { version: '0.2.0', items: ['A Group opens faster.'] },
      { version: '0.1.0', items: ['The Usage tab groups limits by account.'] },
    ]
    preview(false)
    expect(shownChanges(changes)).toEqual([{ version: '0.3.0', items: ['Group by status folds the threads at work.'] }, changes[2]])
    preview(true)
    expect(shownChanges(changes)).toEqual(changes)
  })
})

describe('Groups shown', () => {
  beforeEach(() => { preview(true) })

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
})
