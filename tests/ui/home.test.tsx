import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import type { Computer, ComputerLists } from '../../src/connection/types'
import { FakeMousseConnection, FakeSession } from '../../src/ui/dev/fakeConnection'
import { NetError } from '../../src/net/errors'
import { defaultComputer, defaultProject, quickChatComputer } from '../../src/ui/lib/newThread'
import { listedChoice } from '../../src/ui/lib/modelChoice'
import { loadProjectChoice } from '../../src/ui/lib/composerPrefs'
import { installMatchMedia, renderApp } from './helpers'
import { welcomeLine } from '../../src/ui/lib/composerText'

/** A working localStorage: Node's own global hides jsdom's when it has no storage file. */
function memoryStorage(): Storage {
  const entries = new Map<string, string>()
  return {
    get length() { return entries.size },
    key: (index) => [...entries.keys()][index] ?? null,
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => void entries.set(key, String(value)),
    removeItem: (key) => void entries.delete(key),
    clear: () => entries.clear(),
  }
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage())
  installMatchMedia()
})
afterEach(() => vi.unstubAllGlobals())

const ACCOUNT = ''

/** What this phone saved from Travel laptop the last time it was online. */
function saveLaptopLists(updatedAt: number, bots: ComputerLists['bots'] = []): void {
  const lists: ComputerLists = {
    projects: [{ id: 'p-notes', name: 'notes', order: 0, pinned: false }],
    threads: [{ id: 't-hotel', title: 'Hotel wifi notes', projectId: 'p-notes', createdAt: updatedAt, updatedAt, order: 0, pinned: false, settled: false, started: true }],
    chats: [],
    bots,
    status: {},
    receivedAt: updatedAt,
  }
  localStorage.setItem(`mousse.lists.v2:${ACCOUNT}:node-laptop`, JSON.stringify(lists))
}

const cards = () => [...document.querySelectorAll('.m-sb-card')] as HTMLElement[]
/** The new thread is open and shows the message as the computer's copy, not only as it goes. */
const shownInThread = (text: string) => waitFor(() => expect(screen.getAllByTestId('chat-item').some((row) => row.textContent?.includes(text))).toBe(true))
const titles = () => cards().map((card) => card.querySelector('.m-sb-card__title')?.textContent)

describe('computers that no longer let this phone in', () => {
  it('says so instead of calling them offline, and what to do', async () => {
    const refused = vi.spyOn(FakeMousseConnection.prototype, 'openComputer').mockRejectedValue(new NetError('revoked', 'This computer removed this phone.', { reason: 'removed' }))
    const listed = vi.spyOn(FakeMousseConnection.prototype, 'listComputers')
    try {
      // Studio Mac removed it, Travel laptop is only offline.
      const both = renderApp({ signedIn: true })
      expect(await screen.findByText('Studio Mac doesn’t let this phone in. Pair it again in Settings to see its threads.')).toBeInTheDocument()
      expect(screen.getByText('Your computers are offline')).toBeInTheDocument()
      both.unmount()

      listed.mockResolvedValue([{ nodeId: 'node-studio', name: 'Studio Mac', kind: 'computer', online: true, enrolled: true }])
      renderApp({ signedIn: true })
      expect(await screen.findByText('Studio Mac doesn’t let this phone in')).toBeInTheDocument()
      expect(screen.getByText('It was removed there. Pair it again in Settings to see your threads.')).toBeInTheDocument()
      expect(screen.queryByText('Your computers are offline')).not.toBeInTheDocument()
    } finally {
      refused.mockRestore()
      listed.mockRestore()
    }
  })
})

describe('one thread list', () => {
  it('lists the threads of every computer by recent activity, each with its computer', async () => {
    // Newer than every Studio Mac thread except the pinned ones.
    saveLaptopLists(Date.now() - 60_000)
    renderApp({ signedIn: true })
    expect(await screen.findByText('Relay reconnect backoff')).toBeInTheDocument()
    // The working thread folds into the Working section under the others (Group by status, on by default).
    expect(titles().slice(0, 3)).toEqual(['Relay reconnect backoff', 'Hotel wifi notes', 'Fetch extra Kokoro voices on first use'])
    expect(screen.queryByText('Phone app redesign')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /^Working · / }))

    const studio = screen.getByText('Phone app redesign').closest('button')!
    expect(within(studio).getByText('Studio Mac')).toBeInTheDocument()
    expect(studio.querySelector('.m-sb-computer')).toHaveAttribute('data-state', 'online')

    // Travel laptop is offline: its threads stay listed from the saved lists, marked offline.
    const laptop = screen.getByText('Hotel wifi notes').closest('button')!
    expect(within(laptop).getByText('Travel laptop')).toBeInTheDocument()
    expect(within(laptop).getByLabelText('Offline')).toBeInTheDocument()
    // The mark is all there is to say it: no box above the list.
    expect(screen.queryByText(/Showing saved lists/)).not.toBeInTheDocument()
  })

  it('marks every row of the only computer when it is offline, with no box above any list', async () => {
    saveLaptopLists(Date.now() - 60_000, [{ id: 'b-otto', name: 'Otto', state: 'idle', look: { colour: 'teal', accessory: 'none' }, unread: 0 } as unknown as ComputerLists['bots'][number]])
    const listed = vi.spyOn(FakeMousseConnection.prototype, 'listComputers')
      .mockResolvedValue([{ nodeId: 'node-laptop', name: 'Travel laptop', kind: 'computer', online: false, enrolled: true }])
    try {
      renderApp({ signedIn: true })
      expect(within((await screen.findByText('Hotel wifi notes')).closest('button')!).getByLabelText('Offline')).toBeInTheDocument()
      expect(screen.queryByText(/is offline/)).not.toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Show by project' }))
      expect(screen.getByRole('button', { name: /^notes Travel laptop Offline/ })).toBeInTheDocument()
      fireEvent.click(screen.getByRole('tab', { name: 'Bots' }))
      expect(within(await screen.findByRole('button', { name: 'Message Otto' })).getByLabelText('Offline')).toBeInTheDocument()
      expect(screen.queryByText(/is offline/)).not.toBeInTheDocument()
    } finally {
      listed.mockRestore()
    }
  })

  it('marks the rows of a computer that is there but can’t be opened, and Settings says why, with Retry', async () => {
    saveLaptopLists(Date.now() - 60_000)
    const listed = vi.spyOn(FakeMousseConnection.prototype, 'listComputers')
      .mockResolvedValue([{ nodeId: 'node-laptop', name: 'Travel laptop', kind: 'computer', online: true, enrolled: true }])
    const opened = vi.spyOn(FakeMousseConnection.prototype, 'openComputer').mockRejectedValue(new NetError('update_needed', 'Travel laptop runs a Mousse that is too old for this app.'))
    try {
      renderApp({ signedIn: true })
      const row = (await screen.findByText('Hotel wifi notes')).closest('button')!
      expect(await within(row).findByLabelText('Offline')).toBeInTheDocument()
      expect(screen.queryByText(/too old for this app/)).not.toBeInTheDocument()

      fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
      // The row says something is wrong; the page behind it says what.
      fireEvent.click(await screen.findByRole('button', { name: 'Devices 1 can’t connect' }))
      const devices = await screen.findByRole('region', { name: 'Devices' })
      expect(within(devices).getByText('Travel laptop runs a Mousse that is too old for this app.')).toBeInTheDocument()
      const before = opened.mock.calls.length
      fireEvent.click(within(devices).getByRole('button', { name: 'Retry' }))
      await waitFor(() => expect(opened.mock.calls.length).toBeGreaterThan(before))
    } finally {
      listed.mockRestore()
      opened.mockRestore()
    }
  })

  it('opens a thread on its own computer', async () => {
    renderApp({ signedIn: true })
    fireEvent.click(await screen.findByText('Landing page copy'))
    expect(await screen.findByRole('heading', { name: 'Landing page copy' })).toBeInTheDocument()
    // The header says where the thread is: its project, then its computer.
    expect(screen.getByText('website · Studio Mac')).toBeInTheDocument()
    expect(await screen.findByLabelText('Message')).toBeInTheDocument()
  })

  it('keeps projects and search working across computers', async () => {
    saveLaptopLists(Date.now() - 60_000)
    renderApp({ signedIn: true })
    await screen.findByText('Landing page copy')
    fireEvent.change(screen.getByPlaceholderText('Search threads'), { target: { value: 'wifi' } })
    expect(titles()).toEqual(['Hotel wifi notes'])
    fireEvent.change(screen.getByPlaceholderText('Search threads'), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'Show by project' }))
    expect(screen.getByRole('button', { name: /^notes Travel laptop Offline/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^website Studio Mac/ })).toBeInTheDocument()
  })
})

describe('a thread the lists keep apart', () => {
  it('says its title and project while it is open, though no list shows it (a subagent from another computer)', async () => {
    const computer = FakeSession.prototype as unknown as { lists(): ComputerLists }
    const all = computer.lists
    const apart = vi.spyOn(computer, 'lists').mockImplementation(function (this: FakeSession) {
      const lists = all.call(this)
      const own = (thread: { id: string }) => thread.id === 't-relay'
      return { ...lists, threads: lists.threads.filter((thread) => !own(thread)), unlisted: lists.threads.filter(own) }
    })
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'thread', nodeId: 'node-studio', threadId: 't-relay' }] })
    expect(await screen.findByRole('heading', { name: 'Relay reconnect backoff' })).toBeInTheDocument()
    expect(screen.getByText(/^mousse · /)).toBeInTheDocument()
    apart.mockRestore()
  })
})

describe('new thread', () => {
  it('starts on the computer that adds devices, and sends there like the per-computer flow', async () => {
    const { connection } = renderApp({ signedIn: true })
    await screen.findByText('Landing page copy')
    fireEvent.click(screen.getByRole('button', { name: 'New thread' }))
    expect(await screen.findByRole('heading', { name: 'New thread' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Computer, Studio Mac' })).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Project, mousse' })).toBeInTheDocument())

    fireEvent.click(screen.getByRole('button', { name: 'Project, mousse' }))
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Project' })).getByText('website'))
    expect(await screen.findByRole('button', { name: 'Project, website' })).toBeInTheDocument()

    const field = screen.getByLabelText('Message')
    await waitFor(() => expect(field).not.toBeDisabled())
    fireEvent.change(field, { target: { value: 'Write the launch post' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await shownInThread('Write the launch post')
    const sent = (connection as FakeMousseConnection).lastSession!.sent
    expect(sent).toContainEqual(expect.objectContaining({ kind: 'send', threadId: expect.stringMatching(/^t-new-/), text: 'Write the launch post' }))

    // The next new thread starts where this one went.
    expect(localStorage.getItem('mousse.newThread.computer')).toBe('node-studio')
    expect(localStorage.getItem('mousse.newThread.project.node-studio')).toBe('p-site')
  })

  it('looks like the phone app’s empty thread and starts the thread with the picked model, access and a worktree', async () => {
    const { connection } = renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'new', nodeId: 'node-studio' }] })
    // The phone app's empty thread: the outline mark and the welcome line for the hour, the settings in one card under
    // them, and the thread's one-row composer at the bottom.
    expect(await screen.findByRole('heading', { name: welcomeLine(new Date().getHours(), 'node-studio') })).toBeInTheDocument()
    expect(screen.getByRole('img', { name: 'Mousse' })).toBeInTheDocument()
    const card = screen.getByRole('group', { name: 'New thread settings' })
    await within(card).findByRole('button', { name: 'Model, Opus 4.8' })
    expect(within(card).getAllByRole('button').map((row) => row.getAttribute('aria-label'))).toEqual([
      'Project, mousse', 'Computer, Studio Mac', 'Worktree, main', 'Model, Opus 4.8', 'Access, Auto-accept edits',
    ])
    const form = screen.getByLabelText('Message').closest('form')!
    expect(form).toHaveClass('m-composer--inline')
    for (const name of ['Emoji', 'Attach images']) expect(within(form).getByRole('button', { name })).toBeInTheDocument()

    // The model is picked before the thread exists, in the same picker as a thread's.
    fireEvent.click(within(card).getByRole('button', { name: 'Model, Opus 4.8' }))
    fireEvent.click(within(await screen.findByRole('menu', { name: 'Models' })).getByRole('menuitemradio', { name: 'GPT 5.5, OpenAI' }))
    expect(await screen.findByRole('button', { name: 'Model, GPT 5.5' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Access, Auto-accept edits' }))
    fireEvent.click(within(await screen.findByRole('menu', { name: 'Access' })).getByRole('menuitemradio', { name: /^Full access/ }))
    expect(await screen.findByRole('button', { name: 'Access, Full access' })).toBeInTheDocument()
    fireEvent.click(await screen.findByRole('button', { name: /^Worktree, / }))
    fireEvent.click(within(await screen.findByRole('menu', { name: 'Where to work' })).getByRole('menuitemradio', { name: /^main \(new\)/ }))
    expect(await screen.findByRole('button', { name: 'Worktree, main (new)' })).toBeInTheDocument()

    const field = screen.getByLabelText('Message')
    await waitFor(() => expect(field).not.toBeDisabled())
    fireEvent.change(field, { target: { value: 'Tidy the build script' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await shownInThread('Tidy the build script')
    const session = (connection as FakeMousseConnection).lastSession!
    expect(session.created).toEqual([{ projectId: 'p-mousse', worktreeEnabled: true }])
    const threadId = session.sent[0].threadId
    expect(await session.getThread(threadId)).toMatchObject({ model: { instanceId: 'pi:openai', model: 'gpt-5.5', effort: 'high' }, permissionMode: 'full' })
  })

  it('starts a new thread on the account its model was picked under', async () => {
    const { connection } = renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'new', nodeId: 'node-studio', projectId: 'p-mousse' }] })
    fireEvent.click(await screen.findByRole('button', { name: 'Model, Opus 4.8' }))
    fireEvent.click(within(await screen.findByRole('menu', { name: 'Models' })).getByRole('menuitemradio', { name: 'Claude Sonnet 4.6, Claude Code 2' }))
    expect(await screen.findByRole('button', { name: 'Model, Sonnet 4.6' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Model, Sonnet 4.6' }))
    expect(within(await screen.findByRole('menu', { name: 'Models' })).getAllByRole('menuitemradio', { checked: true }).map((row) => row.getAttribute('aria-label'))).toEqual(['Claude Sonnet 4.6, Claude Code 2'])
    fireEvent.keyDown(document, { key: 'Escape' })

    const field = screen.getByLabelText('Message')
    await waitFor(() => expect(field).not.toBeDisabled())
    fireEvent.change(field, { target: { value: 'On the work account' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await shownInThread('On the work account')
    const session = (connection as FakeMousseConnection).lastSession!
    expect((await session.getThread(session.sent[0].threadId)).model).toEqual({ instanceId: 'claude:work', model: 'claude-sonnet-4-6', effort: 'high' })
  })

  it('starts the next new thread in a project with the model and worktree last picked there', async () => {
    localStorage.setItem('mousse.newThread.choice.node-studio.p-mousse', JSON.stringify({ model: { instanceId: 'pi:openai', model: 'gpt-5.5', effort: 'high' }, worktree: true }))
    const { connection } = renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'new', nodeId: 'node-studio', projectId: 'p-mousse' }] })
    expect(await screen.findByRole('button', { name: 'Model, GPT 5.5' })).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: 'Worktree, main (new)' })).toBeInTheDocument()

    const field = screen.getByLabelText('Message')
    await waitFor(() => expect(field).not.toBeDisabled())
    fireEvent.change(field, { target: { value: 'Same again' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await shownInThread('Same again')
    const session = (connection as FakeMousseConnection).lastSession!
    expect(session.created).toEqual([{ projectId: 'p-mousse', worktreeEnabled: true }])
    expect((await session.getThread(session.sent[0].threadId)).model).toEqual({ instanceId: 'pi:openai', model: 'gpt-5.5', effort: 'high' })
  })

  it('keeps the model and worktree picked for a new thread when the screen opens again before the thread is made', async () => {
    const first = renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'new', nodeId: 'node-studio', projectId: 'p-mousse' }] })
    fireEvent.click(await screen.findByRole('button', { name: 'Model, Opus 4.8' }))
    fireEvent.click(within(await screen.findByRole('menu', { name: 'Models' })).getByRole('menuitemradio', { name: 'GPT 5.5, OpenAI' }))
    expect(await screen.findByRole('button', { name: 'Model, GPT 5.5' })).toBeInTheDocument()
    fireEvent.click(await screen.findByRole('button', { name: /^Worktree, / }))
    fireEvent.click(within(await screen.findByRole('menu', { name: 'Where to work' })).getByRole('menuitemradio', { name: /^main \(new\)/ }))
    first.unmount()

    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'new', nodeId: 'node-studio', projectId: 'p-mousse' }] })
    expect(await screen.findByRole('button', { name: 'Model, GPT 5.5' })).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: 'Worktree, main (new)' })).toBeInTheDocument()
  })

  it('remembers the model and worktree picked for a project, and drops a remembered model the computer no longer offers', async () => {
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'new', nodeId: 'node-studio', projectId: 'p-mousse' }] })
    fireEvent.click(await screen.findByRole('button', { name: 'Model, Opus 4.8' }))
    fireEvent.click(within(await screen.findByRole('menu', { name: 'Models' })).getByRole('menuitemradio', { name: 'GPT 5.5, OpenAI' }))
    const field = screen.getByLabelText('Message')
    await waitFor(() => expect(field).not.toBeDisabled())
    fireEvent.change(field, { target: { value: 'Remember this' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await shownInThread('Remember this')
    expect(loadProjectChoice('node-studio', 'p-mousse')).toEqual({ worktree: false, baseBranch: '', model: { instanceId: 'pi:openai', model: 'gpt-5.5', effort: 'high' } })

    const openai = { id: 'openai', instanceId: 'pi:openai', label: 'OpenAI', models: [{ id: 'gpt-5.5', label: 'GPT 5.5', efforts: ['high'] }] }
    expect(listedChoice([openai], { instanceId: 'pi:openai', model: 'gpt-5.5', effort: 'high' })).toEqual({ instanceId: 'pi:openai', model: 'gpt-5.5', effort: 'high' })
    // A level the model no longer takes is dropped, so it is never sent.
    expect(listedChoice([openai], { instanceId: 'pi:openai', model: 'gpt-5.5', effort: 'max' })).toEqual({ instanceId: 'pi:openai', model: 'gpt-5.5' })
    expect(listedChoice([{ ...openai, models: [{ id: 'gpt-5.4', label: 'GPT 5.4', efforts: [] }] }], { instanceId: 'pi:openai', model: 'gpt-5.5' })).toBeUndefined()
    // A remembered account is checked on that account alone.
    expect(listedChoice([{ ...openai, instanceId: 'pi:other' }], { instanceId: 'pi:openai', model: 'gpt-5.5' })).toBeUndefined()
  })

  it('offers the user’s computers in its computer menu', async () => {
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'new' }] })
    fireEvent.click(await screen.findByRole('button', { name: 'Computer, Studio Mac' }))
    const menu = await screen.findByRole('dialog', { name: 'Run on' })
    expect(within(menu).getByText('Studio Mac')).toBeInTheDocument()
    expect(within(menu).getByText('Travel laptop')).toBeInTheDocument()
    // Linux workstation never added this phone: it cannot run a thread from here.
    expect(within(menu).queryByText('Linux workstation')).not.toBeInTheDocument()
    fireEvent.click(within(menu).getByText('Travel laptop'))
    expect(await screen.findByRole('button', { name: 'Computer, Travel laptop' })).toBeInTheDocument()
  })
})

describe('the default computer of a new thread', () => {
  const computer = (nodeId: string, extra: Partial<Computer> = {}): Computer => ({ nodeId, name: nodeId, kind: 'computer', online: true, enrolled: true, ...extra })
  const list = [
    computer('a', { online: false }),
    computer('b', { authority: true, online: false }),
    computer('c'),
    computer('d', { enrolled: false }),
    { ...computer('phone'), kind: 'phone' as const },
  ]

  it('is the last used, else the authority, else the first online, else the first', () => {
    expect(defaultComputer(list, 'c')?.nodeId).toBe('c')
    expect(defaultComputer(list, 'gone')?.nodeId).toBe('b')
    expect(defaultComputer(list, 'd')?.nodeId).toBe('b')
    expect(defaultComputer(list.filter((entry) => entry.nodeId !== 'b'))?.nodeId).toBe('c')
    expect(defaultComputer([computer('a', { online: false }), computer('z', { online: false })])?.nodeId).toBe('a')
    expect(defaultComputer([list[3], list[4]])).toBeUndefined()
  })

  it('runs a Quick chat only on a computer online now: the one picked, else the last used, else the authority, else the first online', () => {
    const pickedOf = (options: { picked?: string; lastUsed?: string }, computers = list) => {
      const choice = quickChatComputer(computers, options)
      return choice && `${choice.computer.nodeId}:${choice.reason}`
    }
    expect(pickedOf({ picked: 'c', lastUsed: 'a' })).toBe('c:picked')
    expect(pickedOf({ lastUsed: 'c' })).toBe('c:last')
    // Offline, not added or not a computer: passed over.
    expect(pickedOf({ picked: 'a', lastUsed: 'b' })).toBe('c:online')
    expect(pickedOf({ lastUsed: 'phone' })).toBe('c:online')
    expect(pickedOf({ lastUsed: 'a' }, [computer('a', { online: false }), computer('m', { authority: true }), computer('z')])).toBe('m:main')
    expect(pickedOf({ lastUsed: 'a' }, [computer('a', { online: false }), computer('d', { enrolled: false })])).toBeUndefined()
  })

  it('picks the project asked for, else the last used, else the first', () => {
    const projects = [{ id: 'p2', name: 'b', order: 1, pinned: false }, { id: 'p1', name: 'a', order: 0, pinned: false }]
    expect(defaultProject(projects, 'p2', 'p1')).toBe('p2')
    expect(defaultProject(projects, undefined, 'p2')).toBe('p2')
    expect(defaultProject(projects, 'gone', 'gone')).toBe('p1')
    expect(defaultProject(projects, undefined, '')).toBe('')
    expect(defaultProject([], undefined, undefined)).toBe('')
  })
})

describe('New thread worktree picker', () => {
  it('lists the project’s branches as the desktop does, starts a worktree from one, and remembers it', async () => {
    const { connection } = renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'new', nodeId: 'node-studio', projectId: 'p-mousse' }] })
    fireEvent.click(await screen.findByRole('button', { name: 'Worktree, main' }))
    const menu = await screen.findByRole('menu', { name: 'Where to work' })
    expect(within(menu).getAllByRole('menuitemradio').map((item) => item.textContent?.split('A new')[0].split('The project')[0])).toEqual(['main (new)', 'feature/login (new)', 'current'])
    expect(within(menu).getByRole('separator')).toBeInTheDocument()
    expect(within(menu).getByRole('menuitemradio', { name: /^current/ })).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(within(menu).getByRole('menuitemradio', { name: /^feature\/login \(new\)/ }))
    expect(await screen.findByRole('button', { name: 'Worktree, feature/login (new)' })).toBeInTheDocument()
    expect(loadProjectChoice('node-studio', 'p-mousse')).toMatchObject({ worktree: true, baseBranch: 'feature/login' })

    const field = screen.getByLabelText('Message')
    await waitFor(() => expect(field).not.toBeDisabled())
    fireEvent.change(field, { target: { value: 'Branch off' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await shownInThread('Branch off')
    expect((connection as FakeMousseConnection).lastSession!.created).toEqual([{ projectId: 'p-mousse', worktreeEnabled: true, baseBranch: 'feature/login' }])
  })
})

describe('New thread project picker', () => {
  it('shows each project with its avatar, as Home’s rows do', async () => {
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'new', nodeId: 'node-studio', projectId: 'p-mousse' }] })
    fireEvent.click(await screen.findByRole('button', { name: 'Project, mousse' }))
    const sheet = await screen.findByRole('dialog', { name: 'Project' })
    const rows = within(sheet).getAllByRole('button').filter((row) => row.querySelector('.m-sb-avatar'))
    expect(rows.length).toBeGreaterThan(1)
    expect(within(sheet).getByText('mousse').closest('button')!.querySelector('.m-sb-avatar')).toHaveTextContent(/^\w{1,2}$/)
  })

  it('searches a long list by project or computer name, from a field that waits for a tap', async () => {
    // Travel laptop is offline; its last list has one more project.
    localStorage.setItem(`mousse.lists.v2:${ACCOUNT}:node-laptop`, JSON.stringify({ projects: [{ id: 'p-notes', name: 'notes', order: 0, pinned: false }], threads: [], chats: [], bots: [], status: {}, receivedAt: Date.now() } satisfies ComputerLists))
    renderApp({ signedIn: true, manyProjects: true, routes: [{ name: 'home' }, { name: 'new', nodeId: 'node-studio', projectId: 'p-mousse' }] })
    fireEvent.click(await screen.findByRole('button', { name: 'Project, mousse' }))
    const sheet = await screen.findByRole('dialog', { name: 'Project' })
    const names = () => [...sheet.querySelectorAll('.m-row__title')].map((title) => title.textContent)
    const field = within(sheet).getByRole('searchbox', { name: 'Search projects' })
    const all = names()
    expect(all).toHaveLength(16)
    expect(all[0]).toBe('No project')
    // The keyboard only comes up for a tap on the field, which is under the list.
    expect(field).not.toHaveFocus()
    expect(within(sheet).getByText('website').compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    fireEvent.change(field, { target: { value: ' MOUSSE ' } })
    expect(names()).toEqual(['mousse', 'mousse-client'])
    expect(within(sheet).getByText('mousse').closest('button')!.querySelector('.m-row__trailing')).toBeInTheDocument()
    fireEvent.change(field, { target: { value: 'laptop' } })
    expect(names()).toEqual(['notes'])
    fireEvent.change(field, { target: { value: 'zebra' } })
    expect(names()).toEqual([])
    expect(within(sheet).getByRole('status')).toHaveTextContent('No project matches “zebra”.')
    fireEvent.click(within(sheet).getByRole('button', { name: 'Clear search' }))
    expect(names()).toEqual(all)

    fireEvent.change(field, { target: { value: 'garden' } })
    fireEvent.click(within(sheet).getByText('Garden planner'))
    fireEvent.click(await screen.findByRole('button', { name: 'Project, Garden planner' }))
    // The next time, the whole list is there again.
    expect(await screen.findByRole('searchbox', { name: 'Search projects' })).toHaveValue('')
  })

  it('has no search for a few projects', async () => {
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'new', nodeId: 'node-studio', projectId: 'p-mousse' }] })
    fireEvent.click(await screen.findByRole('button', { name: 'Project, mousse' }))
    expect(within(await screen.findByRole('dialog', { name: 'Project' })).queryByRole('searchbox')).not.toBeInTheDocument()
  })

  it('sets No project in one tap from its chip, on the same computer, and goes back to the project shown before', async () => {
    const { connection } = renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'new', nodeId: 'node-studio', projectId: 'p-mousse' }] })
    fireEvent.click(await screen.findByRole('button', { name: 'Project, mousse' }))
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Project' })).getByText('website'))
    const chip = await screen.findByRole('button', { name: 'No project' })
    expect(chip).toHaveAttribute('aria-pressed', 'false')

    fireEvent.click(chip)
    expect(await screen.findByRole('button', { name: 'Project, No project' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'No project' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Computer, Studio Mac' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: 'Project' })).not.toBeInTheDocument()

    // Off again: back to the project shown before, not the computer's first.
    fireEvent.click(screen.getByRole('button', { name: 'No project' }))
    expect(await screen.findByRole('button', { name: 'Project, website' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'No project' })).toHaveAttribute('aria-pressed', 'false')

    fireEvent.click(screen.getByRole('button', { name: 'No project' }))
    expect(await screen.findByRole('button', { name: 'Project, No project' })).toBeInTheDocument()
    const field = screen.getByLabelText('Message')
    await waitFor(() => expect(field).not.toBeDisabled())
    fireEvent.change(field, { target: { value: 'Outside any project' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await shownInThread('Outside any project')
    expect((connection as FakeMousseConnection).lastSession!.created).toEqual([{ projectId: '' }])
  })

  it('goes back to the project on the same computer, even when that project last started on another one', async () => {
    // Travel laptop is online with its own mousse, and mousse's last new thread started there.
    localStorage.setItem('mousse.newThread.projectComputer.mousse', 'node-laptop')
    const { connection } = renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'new', nodeId: 'node-studio', projectId: 'p-mousse' }] })
    ;(connection as FakeMousseConnection).setOnline('node-laptop', true)
    expect(await screen.findByRole('button', { name: 'Project, mousse' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Computer, Studio Mac' }))
    const menu = await screen.findByRole('dialog', { name: 'Run on' })
    await waitFor(() => expect(within(menu).getAllByText('Online · Has mousse')).toHaveLength(2))
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Run on' })).not.toBeInTheDocument())

    fireEvent.click(screen.getByRole('button', { name: 'No project' }))
    expect(await screen.findByRole('button', { name: 'Project, No project' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'No project' }))
    expect(await screen.findByRole('button', { name: 'Project, mousse' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Computer, Studio Mac' })).toBeInTheDocument()
  })

  it('opens the Project sheet instead of moving to another computer when this one lists no project', async () => {
    // Travel laptop is offline; what it last listed has no project, while Studio Mac lists several.
    localStorage.setItem(`mousse.lists.v2:${ACCOUNT}:node-laptop`, JSON.stringify({ projects: [], threads: [], chats: [], bots: [], status: {}, receivedAt: Date.now() } satisfies ComputerLists))
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'new', nodeId: 'node-laptop' }] })
    const chip = await screen.findByRole('button', { name: 'No project' })
    await waitFor(() => expect(chip).toHaveAttribute('aria-pressed', 'true'))
    fireEvent.click(chip)
    expect(await screen.findByRole('dialog', { name: 'Project' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Computer, Travel laptop' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Project, No project' })).toBeInTheDocument()
  })

  it('opens pressed when the last new thread had no project, and its chip goes to the computer’s first project', async () => {
    localStorage.setItem('mousse.newThread.project.node-studio', '')
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'new', nodeId: 'node-studio' }] })
    expect(await screen.findByRole('button', { name: 'Project, No project' })).toBeInTheDocument()
    const chip = await screen.findByRole('button', { name: 'No project' })
    await waitFor(() => expect(chip).toHaveAttribute('aria-pressed', 'true'))
    fireEvent.click(chip)
    expect(await screen.findByRole('button', { name: 'Project, mousse' })).toBeInTheDocument()
  })
})

describe('New thread Quick chat', () => {
  const cardRows = () => within(screen.getByRole('group', { name: 'New thread settings' })).getAllByRole('button').map((row) => row.getAttribute('aria-label'))

  it('starts a thread in no project on a computer that is online, passing over the last used one when it is offline', async () => {
    localStorage.setItem('mousse.newThread.computer', 'node-laptop')
    localStorage.setItem('mousse.newThread.project.node-studio', 'p-site')
    const { connection } = renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'new' }] })
    expect(await screen.findByRole('button', { name: 'Computer, Travel laptop' })).toBeInTheDocument()
    const chip = screen.getByRole('button', { name: 'Quick chat' })
    expect(chip).toHaveAttribute('aria-pressed', 'false')

    fireEvent.click(chip)
    expect(await screen.findByRole('button', { name: 'Runs on, Studio Mac, Online now' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Quick chat' })).toHaveAttribute('aria-pressed', 'true')
    // Only the computer, model and access are left to choose; Quick chat already has no project.
    await waitFor(() => expect(cardRows()).toEqual(['Runs on, Studio Mac, Online now', 'Model, Opus 4.8', 'Access, Auto-accept edits']))
    expect(screen.queryByRole('button', { name: 'No project' })).not.toBeInTheDocument()
    expect(screen.getByText('Travel laptop (last used) is offline. No project, no worktree.')).toBeInTheDocument()

    const field = screen.getByLabelText('Message')
    await waitFor(() => expect(field).not.toBeDisabled())
    fireEvent.change(field, { target: { value: 'Quick question' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await shownInThread('Quick question')
    const session = (connection as FakeMousseConnection).lastSession!
    expect(session.nodeId).toBe('node-studio')
    expect(session.created).toEqual([{ projectId: '' }])
    // The next new thread opens as a Quick chat; a new thread there otherwise still starts in the project used before.
    expect(localStorage.getItem('mousse.newThread.quickChat')).toBe('1')
    expect(localStorage.getItem('mousse.newThread.computer')).toBe('node-studio')
    expect(localStorage.getItem('mousse.newThread.project.node-studio')).toBe('p-site')
  })

  it('opens as the last new thread was made, and offers only online computers', async () => {
    localStorage.setItem('mousse.newThread.quickChat', '1')
    localStorage.setItem('mousse.newThread.project.node-studio', 'p-site')
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'new' }] })
    fireEvent.click(await screen.findByRole('button', { name: 'Runs on, Studio Mac, Online now' }))
    const menu = await screen.findByRole('dialog', { name: 'Run on' })
    expect(within(menu).getByText('Travel laptop').closest('button')).toBeDisabled()
    expect(within(menu).getByText('Studio Mac').closest('button')).not.toBeDisabled()
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Run on' })).not.toBeInTheDocument())

    // Off: back to the computer and project a new thread starts in otherwise.
    fireEvent.click(screen.getByRole('button', { name: 'Quick chat' }))
    expect(await screen.findByRole('button', { name: 'Project, website' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Computer, Studio Mac' })).toBeInTheDocument()
  })

  it('says when no computer is online, and sends nothing', async () => {
    localStorage.setItem('mousse.newThread.quickChat', '1')
    const { connection } = renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'new' }] })
    ;(connection as FakeMousseConnection).setOnline('node-studio', false)
    expect(await screen.findByText('No computer is online. Open Mousse on one to chat.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Runs on, None online' })).toBeInTheDocument()
    expect(screen.getByLabelText('Message')).toBeDisabled()
  })

  it('starts with the model last picked for a thread in no project on that computer', async () => {
    localStorage.setItem('mousse.newThread.quickChat', '1')
    const first = renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'new' }] })
    fireEvent.click(await screen.findByRole('button', { name: 'Model, Opus 4.8' }))
    fireEvent.click(within(await screen.findByRole('menu', { name: 'Models' })).getByRole('menuitemradio', { name: 'GPT 5.5, OpenAI' }))
    expect(await screen.findByRole('button', { name: 'Model, GPT 5.5' })).toBeInTheDocument()
    const field = screen.getByLabelText('Message')
    await waitFor(() => expect(field).not.toBeDisabled())
    fireEvent.change(field, { target: { value: 'Which model?' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await shownInThread('Which model?')
    expect(loadProjectChoice('node-studio', '').model).toEqual({ instanceId: 'pi:openai', model: 'gpt-5.5', effort: 'high' })
    first.unmount()

    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'new' }] })
    expect(await screen.findByRole('button', { name: 'Model, GPT 5.5' })).toBeInTheDocument()
  })

  it('starts without Quick chat when opened for a project', async () => {
    localStorage.setItem('mousse.newThread.quickChat', '1')
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'new', nodeId: 'node-studio', projectId: 'p-mousse' }] })
    expect(await screen.findByRole('button', { name: 'Project, mousse' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Quick chat' })).toHaveAttribute('aria-pressed', 'false')
  })
})
