import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { installMatchMedia, renderApp } from './helpers'
import type { FakeMousseConnection } from '../../src/ui/dev/fakeConnection'
import { parentFolders } from '../../src/ui/sidebar/NewProjectSheet'
import { QUIET_RECONNECT_MS } from '../../src/connection/computerStore'
import { ACCENT_COLORS, accentInk, contrastRatio } from '../../src/ui/theme/appearance'

beforeEach(() => installMatchMedia())
afterEach(() => vi.useRealTimers())
afterEach(() => vi.unstubAllEnvs())

const dock = () => screen.getByRole('navigation', { name: 'Home' })

describe('home dock', () => {
  it('holds three icon tabs and a button that makes what the open tab lists', async () => {
    vi.stubEnv('VITE_MOUSSE_GROUPS_PREVIEW', '1')
    renderApp({ signedIn: true })
    await screen.findByText('Landing page copy')
    const nav = dock()
    const tabs = within(nav).getByRole('tablist', { name: 'Home' })
    expect(within(tabs).getAllByRole('tab').map((tab) => tab.getAttribute('aria-label'))).toEqual(['Threads', 'Bots', 'Groups'])
    expect(within(tabs).getByRole('tab', { name: 'Threads' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', 'm-sidebar-tab-threads')
    // No tab name is shown: the top bar's heading is read only, and the tabs are icons.
    expect(screen.getByRole('heading', { level: 1, name: 'Threads' }).querySelector('.m-sr-only')).not.toBeNull()
    expect(nav).not.toHaveTextContent(/\S/)
    // One New thread button, the round one beside the tabs in the floating dock.
    expect(screen.getAllByRole('button', { name: 'New thread' })).toHaveLength(1)
    expect(within(nav).getByRole('button', { name: 'New thread' })).toHaveClass('m-dock__create')

    // Projects is the Threads tab grouped by project, from the search row's swap button; the tab stays Threads.
    fireEvent.click(screen.getByRole('button', { name: 'Show by project' }))
    expect(screen.getByRole('heading', { level: 1, name: 'Projects' })).toBeInTheDocument()
    expect(within(tabs).getByRole('tab', { name: 'Threads' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('button', { name: 'New project' })).toBeEnabled()

    // Arrow keys move between tabs.
    fireEvent.keyDown(within(tabs).getByRole('tab', { name: 'Threads' }), { key: 'ArrowRight' })
    expect(within(tabs).getByRole('tab', { name: 'Bots' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('heading', { level: 1, name: 'Bots' })).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'New bot' })).toHaveLength(1)
    // This phone has no Groups to add to: the button is dimmed, so it and the tabs stay where they are.
    const tabBox = (name: string) => within(tabs).getByRole('tab', { name })
    fireEvent.click(tabBox('Groups'))
    expect(within(nav).getAllByRole('button')).toHaveLength(1)
    expect(within(nav).getByRole('button', { name: 'Add a Group' })).toBeDisabled()
    // Back on Threads, the projects view it showed last comes back.
    fireEvent.click(tabBox('Threads'))
    expect(screen.getByRole('heading', { level: 1, name: 'Projects' })).toBeInTheDocument()
  })

  it.each(['usage', 'something else'])('starts on Threads when the last tab was one it no longer has: %s', async (saved) => {
    localStorage.setItem('mousse.sidebar.tab', saved)
    renderApp({ signedIn: true })
    await screen.findByText('Landing page copy')
    expect(within(dock()).getByRole('tab', { name: 'Threads' })).toHaveAttribute('aria-selected', 'true')
  })

  it('names the app beside its mark on every tab, while screen readers get each tab’s heading', async () => {
    vi.stubEnv('VITE_MOUSSE_GROUPS_PREVIEW', '1')
    renderApp({ signedIn: true })
    await screen.findByText('Landing page copy')
    const word = () => document.querySelector('.m-topbar .m-topbar__wordmark')
    expect(word()).toHaveTextContent('Mousse')
    expect(word()).toHaveAttribute('aria-hidden', 'true')
    expect(screen.getByRole('heading', { level: 1, name: 'Threads' })).toBeInTheDocument()
    for (const name of ['Bots', 'Groups']) {
      fireEvent.click(within(dock()).getByRole('tab', { name }))
      expect(word()).toHaveTextContent('Mousse')
      expect(screen.getByRole('heading', { level: 1, name })).toBeInTheDocument()
    }
  })

  it('is not on a thread', async () => {
    renderApp({ signedIn: true })
    fireEvent.click(await screen.findByText('Landing page copy'))
    expect(await screen.findByLabelText('Message')).toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: 'Home' })).not.toBeInTheDocument()
  })
})

describe('new project', () => {
  it('adds a folder found on the computer, or typed in full', async () => {
    renderApp({ signedIn: true })
    await screen.findByText('Landing page copy')
    fireEvent.click(screen.getByRole('button', { name: 'Show by project' }))
    fireEvent.click(screen.getByRole('button', { name: 'New project' }))
    const sheet = await screen.findByRole('dialog', { name: 'New project on Studio Mac' })
    const field = within(sheet).getByLabelText('Folder on Studio Mac')
    expect(within(sheet).getByRole('button', { name: 'Add folder' })).toBeDisabled()

    // Part of a path is nothing to add.
    fireEvent.change(field, { target: { value: 'code/notes' } })
    expect(within(sheet).getByRole('button', { name: 'Add folder' })).toBeDisabled()
    fireEvent.change(field, { target: { value: '' } })

    // The folder holding the computer's projects is offered to start from, and its folders are listed.
    fireEvent.click(within(sheet).getByRole('button', { name: '~/code/' }))
    expect(field).toHaveValue('~/code/')
    fireEvent.click(await within(sheet).findByRole('button', { name: 'notes' }))
    expect(field).toHaveValue('/Users/sam/code/notes/')
    fireEvent.click(within(sheet).getByRole('button', { name: 'Add notes' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(await screen.findByRole('button', { name: /^notes Studio Mac/ })).toBeInTheDocument()
  })

  it('stays with its computer and its path while that computer is offline', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
    const { connection } = renderApp({ signedIn: true })
    await screen.findByText('Landing page copy')
    fireEvent.click(screen.getByRole('button', { name: 'Show by project' }))
    fireEvent.click(screen.getByRole('button', { name: 'New project' }))
    const sheet = await screen.findByRole('dialog', { name: 'New project on Studio Mac' })
    fireEvent.click(within(sheet).getByRole('button', { name: '~/code/' }))
    fireEvent.click(await within(sheet).findByRole('button', { name: 'notes' }))
    const add = () => within(screen.getByRole('dialog', { name: 'New project on Studio Mac' })).getByRole('button', { name: 'Add notes' })
    expect(add()).toBeEnabled()

    act(() => (connection as FakeMousseConnection).goOffline('node-studio'))
    await wait(QUIET_RECONNECT_MS * 1.5)
    expect(add()).toBeDisabled()
    expect(within(sheet).getByText('Studio Mac is offline.')).toBeInTheDocument()
    ;(connection as FakeMousseConnection).comeBack('node-studio')
    await wait(120_000)
    expect(add()).toBeEnabled()
  })

  it('offers the folders that hold the projects, the most used first', () => {
    expect(parentFolders(['/home/a/code/x', '/home/a/code/y/', '/srv/z', 'C:\\work\\app', 'relative'])).toEqual(['/home/a/code/', '/srv/', 'C:\\work\\'])
  })
})

describe('create button ink', () => {
  it('is readable on every accent', () => {
    for (const { label, value } of ACCENT_COLORS) {
      expect(contrastRatio(value, accentInk(value)), label).toBeGreaterThanOrEqual(4.5)
    }
  })
})

describe('Bots tab icon', () => {
  it('shows the outline mascot, then the filled one that wiggles once when picked, and not on first load', async () => {
    renderApp({ signedIn: true })
    await screen.findByText('Landing page copy')
    const bots = within(dock()).getByRole('tab', { name: 'Bots' })
    const icon = () => bots.querySelector('svg')!
    expect(icon()).toHaveAttribute('data-icon-library', 'mousse')
    expect(icon().querySelector('mask')).toBeNull()
    expect(icon().outerHTML).toMatchSnapshot('outline')
    fireEvent.click(bots)
    expect(icon().querySelector('mask')).not.toBeNull()
    expect(icon()).toHaveClass('mascot--cheer')
    expect(icon().querySelectorAll('.mascot__ear')).toHaveLength(2)
    expect(icon().outerHTML.replace(/id="[^"]+"|url\(#[^)]+\)/g, '')).toMatchSnapshot('filled')
  })
})
