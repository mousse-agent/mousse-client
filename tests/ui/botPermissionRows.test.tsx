// About → Can use on the phone: each permission shows a short line of one or two lines, its whole note opens on a tap,
// and the switch and Remove keep working on their own.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { BotDetail, BotPermissionItem, ComputerBots, ListBot } from '../../src/connection/bots'
import { BotPage } from '../../src/ui/bots/BotPage'
import { permissionHasDetail, permissionSummary } from '../../src/ui/bots/permissionText'
import { installMatchMedia } from './helpers'

// What a computer sends for these today: About's full text, the desktop's tooltip.
const SHELL_TIP = 'Commands start in its files folder and can reach other files on this computer. Deleting, moving or overwriting outside its folders, force-pushing, system and registry changes, running as administrator, uninstalling and stopping processes each ask you first.'
const BROWSER_NOTE = 'A browser it shares with you: the tabs you open there are its tabs too, until you take one back. It can open pages, click and type. Sites you sign in to there stay signed in for it.'
const THREADS_TIP = "It can read your threads, their queues and their Git status and diffs, here and on your other computers that let agents work there. When you ask it in its chat, or in work you gave it, it can start new threads, message, steer or stop them, change what waits in their queues, fork one and hand a fork's work back, and archive or unarchive them. A thread it starts runs commands and changes files without asking; a message it sends runs in that thread's own mode. It answers the questions and approvals of the threads it starts, and of your other threads it reaches; its answers are labelled as its own."

const at = '2026-12-01T00:00:00.000Z'
const item = (id: string, title: string, note: string, more: Partial<BotPermissionItem> = {}): BotPermissionItem => ({ id, title, note, grantedAt: at, enabled: true, ...more })

/** Every title the computer names a permission with in About → Can use, with what it sends. */
const KNOWN: Array<[string, string]> = [
  ['run commands', SHELL_TIP],
  ['run full commands', 'Any command without asking you, destructive ones too.'],
  ['use the browser', BROWSER_NOTE],
  ['use your threads', THREADS_TIP],
  ['use the computer', "Sees and operates apps on this computer: windows, clicks and typing. It can read app windows, click, type and run steps in apps on this computer through Cua Driver, as a thread's agent can."],
  ['search the web', 'It sees search results, not your files.'],
  ['read web pages', 'It sees the pages, not your files.'],
  ['read files', 'In its files folder.'],
  ['look through folders', 'In its files folder.'],
  ['search in files', 'In its files folder.'],
  ['edit files', 'In its files folder.'],
  ['create files', 'In its files folder.'],
  ['create and turn on automations', 'It can turn on the automation drafts it wrote, or write one and turn it on at once, as if you pressed Turn on: each runs on its schedule in your permission mode.'],
  ['use your MCP servers', 'Every MCP server set up in Mousse, in its work, without asking.'],
  ['use your skills', 'Every skill you have in Mousse, without asking.'],
  ['use the automation tools', 'Drafts automations you turn on yourself, and lists, changes and pauses yours.'],
]

describe('a permission’s short line', () => {
  it('is short for every permission the computer names', () => {
    for (const [title, note] of KNOWN) {
      const line = permissionSummary({ title, note })
      expect(line, title).not.toBe('')
      // Two lines at 320px wide: about 40 characters a line.
      expect(line.length, title).toBeLessThanOrEqual(80)
    }
  })

  it('keeps what matters for safety', () => {
    expect(permissionSummary({ title: 'run commands', note: SHELL_TIP })).toMatch(/destructive ones ask you first/i)
    const full = permissionSummary({ title: 'run full commands', note: 'Any command without asking you, destructive ones too.' })
    expect(full).toMatch(/without asking/i)
    expect(full).toMatch(/destructive/i)
    const threads = permissionSummary({ title: 'use your threads', note: THREADS_TIP })
    expect(threads).toMatch(/your threads on your computers/i)
    expect(threads).toMatch(/full access/i)
    expect(permissionSummary({ title: 'use the browser', note: BROWSER_NOTE })).toMatch(/signed-in sites/i)
  })

  it('takes the first sentence of a note it has no line for, in any language', () => {
    expect(permissionSummary({ title: 'use your GitHub tools', note: 'Asks you first before sending or changing something. What it does through threads does not wait for a card.' }))
      .toBe('Asks you first before sending or changing something.')
    expect(permissionSummary({ title: 'スレッドを使う', note: 'スレッドを読みます。 新しいスレッドはフルアクセスで動きます。' })).toBe('スレッドを読みます。')
    expect(permissionSummary({ title: 'スレッドを使う', note: 'スレッドを読みます。新しいスレッドはフルアクセスで動きます。' })).toBe('スレッドを読みます。')
    expect(permissionSummary({ title: 'スレッドを使う', note: 'スレッドを読みます。\n新しいスレッドはフルアクセスで動きます。' })).toBe('スレッドを読みます。')
    expect(permissionSummary({ title: 'use your Linear tools', note: '12 tools: a, b, c, …' })).toBe('12 tools: a, b, c, …')
  })

  it('says why a permission gives nothing now, rather than what it would give', () => {
    expect(permissionSummary({ title: 'use your threads', note: 'Gone from this computer. Remove it to tidy up.', mark: 'Changed' })).toBe('Gone from this computer.')
  })

  it('leaves out the switched-off words the switch already shows', () => {
    expect(permissionSummary({ title: 'use the gmail extension', note: 'Switched off for this bot: its skills and MCP tools are not offered.' }))
      .toBe('Its skills and MCP tools are not offered.')
  })

  it('never reads a title as one of an object’s own names', () => {
    expect(permissionSummary({ title: '__proto__', note: 'Its own words.' })).toBe('Its own words.')
    expect(permissionSummary({ title: 'constructor', note: 'Its own words.' })).toBe('Its own words.')
  })

  it('is empty without a note, and such a row has nothing more to open', () => {
    expect(permissionSummary({ title: 'take up to 80 steps per run', note: '' })).toBe('')
    expect(permissionHasDetail({ note: ' ' })).toBe(false)
  })
})

const bot: ListBot = { id: 'b1', name: 'Juno', description: 'Watches the nightly.', look: { colour: 'purple' }, state: 'idle', stateText: '', unread: 0, createdAt: at } as ListBot

function page(permissions: BotPermissionItem[]) {
  let detail: BotDetail = { summary: bot, permissions, runs: [] }
  const setPermission = vi.fn(async (_bot: string, id: string, enabled: boolean) => {
    detail = { ...detail, permissions: detail.permissions.map((entry) => (entry.id === id ? { ...entry, enabled } : entry)) }
    return detail
  })
  const revokePermission = vi.fn(async (_bot: string, id: string) => {
    detail = { ...detail, permissions: detail.permissions.filter((entry) => entry.id !== id) }
    return detail
  })
  const bots = { get: async () => detail, memory: async () => [], setPermission, revokePermission } as unknown as ComputerBots
  render(<BotPage bot={bot} bots={bots} tab="settings" live onTab={vi.fn()} onClose={vi.fn()} onError={vi.fn()} onStopWork={vi.fn()} onOpenMemory={vi.fn()} />)
  return { setPermission, revokePermission }
}

const row = async (title: string) => (await screen.findAllByTestId('bot-about-permission')).find((entry) => entry.textContent?.includes(title))!

beforeEach(() => installMatchMedia())
afterEach(() => vi.unstubAllGlobals())

describe('About → Can use rows', () => {
  const permissions = [
    item('p-full', 'run full commands', 'Any command without asking you, destructive ones too.'),
    item('p-browser', 'use the browser', BROWSER_NOTE),
    item('p-threads', 'use your threads', THREADS_TIP, { needsFullAccess: true }),
  ]

  it('shows the short line, never the whole note, under each permission', async () => {
    page(permissions)
    const threads = await row('Use your threads')
    expect(within(threads).getByTestId('bot-permission-summary')).toHaveTextContent('Reads and runs your threads on your computers. Ones it starts get full access.')
    expect(threads).not.toHaveTextContent('fork one')
    expect(within(await row('Use the browser')).getByTestId('bot-permission-summary')).toHaveTextContent('Shares your browser, its tabs and signed-in sites.')
    // The short line describes the button that opens the rest.
    const open = within(threads).getByRole('button', { name: 'Use your threads' })
    expect(open).toHaveAttribute('aria-haspopup', 'dialog')
    expect(open).toHaveAccessibleDescription('Reads and runs your threads on your computers. Ones it starts get full access.')
  })

  it('opens the whole note on a tap, and changes nothing by it', async () => {
    const { setPermission, revokePermission } = page(permissions)
    fireEvent.click(within(await row('Use your threads')).getByRole('button', { name: 'Use your threads' }))
    const sheet = await screen.findByRole('dialog', { name: 'Use your threads' })
    expect(within(sheet).getByTestId('bot-permission-detail')).toHaveTextContent(THREADS_TIP)
    expect(within(sheet).getByText('Only a device with Full access to bots can switch this on.')).toBeInTheDocument()
    expect(setPermission).not.toHaveBeenCalled()
    expect(revokePermission).not.toHaveBeenCalled()
  })

  it('switches and removes without opening the note', async () => {
    const { setPermission, revokePermission } = page(permissions)
    fireEvent.click(within(await row('Use the browser')).getByRole('switch', { name: 'use the browser' }))
    await waitFor(() => expect(setPermission).toHaveBeenCalledWith('b1', 'p-browser', false))
    await waitFor(() => expect(within(screen.getAllByTestId('bot-about-permission')[1]!).getByRole('switch')).toHaveAttribute('aria-checked', 'false'))
    expect(screen.queryByRole('dialog')).toBeNull()

    fireEvent.click(within(await row('Run full commands')).getByRole('button', { name: 'Remove run full commands' }))
    await waitFor(() => expect(revokePermission).toHaveBeenCalledWith('b1', 'p-full'))
    await waitFor(() => expect(screen.queryByText('Run full commands')).toBeNull())
    expect(screen.queryByRole('dialog', { name: /full commands/i })).toBeNull()
  })

  it('says a switched-off permission is off in its note, and keeps the computer’s words there', async () => {
    page([item('p-browser', 'use the browser', `Switched off for this bot. ${BROWSER_NOTE}`, { enabled: false })])
    const browser = await row('Use the browser')
    expect(within(browser).getByTestId('bot-permission-summary')).toHaveTextContent('Shares your browser, its tabs and signed-in sites.')
    fireEvent.click(within(browser).getByRole('button', { name: 'Use the browser' }))
    const sheet = await screen.findByRole('dialog', { name: 'Use the browser' })
    expect(within(sheet).getByText('Switched off')).toBeInTheDocument()
    expect(within(sheet).getByTestId('bot-permission-detail')).toHaveTextContent(`Switched off for this bot. ${BROWSER_NOTE}`)
  })

  it('keeps a row without a note to its title, with nothing to open', async () => {
    page([item('p-steps', 'take up to 80 steps per run', '', { enabled: undefined })])
    const steps = await row('Take up to 80 steps per run')
    expect(within(steps).queryByTestId('bot-permission-summary')).toBeNull()
    expect(within(steps).queryByRole('button', { name: 'Take up to 80 steps per run' })).toBeNull()
  })
})
