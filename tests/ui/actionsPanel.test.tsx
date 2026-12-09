import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import type { FakeMousseConnection } from '../../src/ui/dev/fakeConnection'
import type { MousseConnection } from '../../src/connection/types'
import { forgetPanels } from '../../src/ui/screens/ThreadPanels'
import { forgetQuickActionRuns } from '../../src/ui/lib/quickActionRuns'
import { FakeTerminals } from '../../src/ui/dev/fakeTerminals'
import { installMatchMedia, renderApp } from './helpers'
import { NetError } from '../../src/net/errors'
import { setSendModeWhileReplying } from '../../src/ui/lib/composerPrefs'
import { NEW_THREAD_SEND_WAIT_MS } from '../../src/ui/screens/ActionsPanel'
import { FakeQuickActions } from '../../src/ui/dev/fakeQuickActions'

beforeEach(() => {
  forgetPanels()
  forgetQuickActionRuns()
  installMatchMedia()
})
afterEach(() => {
  setSendModeWhileReplying('queue')
  FakeQuickActions.defaults.older = false
  vi.restoreAllMocks()
})

const pageAt = (threadId: string, panel: string) => [
  { name: 'home' as const },
  { name: 'thread' as const, nodeId: 'node-studio', threadId },
  { name: 'thread' as const, nodeId: 'node-studio', threadId, panel: panel as 'choose' },
]
const heading = () => document.querySelector('.thread-page-layer h1')?.textContent
const studio = (connection: MousseConnection) => (connection as FakeMousseConnection).sessions.get('node-studio')!
const row = (label: string) => within(screen.getByRole('list', { name: 'Actions' })).getByRole('button', { name: new RegExp(`^${label}`) })

describe('the Actions panel', () => {
  it('is offered in the list of panels and lists the project’s actions with what each does', async () => {
    renderApp({ signedIn: true, routes: pageAt('t-redesign', 'choose') })
    const list = await screen.findByRole('list', { name: 'Panels' })
    await waitFor(() => expect(within(list).getAllByRole('button').map((entry) => entry.textContent)).toContain('Actions'))
    fireEvent.click(within(list).getByRole('button', { name: 'Actions' }))
    const actions = await screen.findByRole('list', { name: 'Actions' })
    expect(heading()).toBe('Actions')
    expect(within(actions).getAllByRole('button').map((entry) => entry.textContent)).toEqual([
      'Commit and pushSend here · Commit and push your changes feature wise',
      'Review the branchNew thread + send · Review the changes on this branch for bugs and missing tests.',
      'Git statusRun command · git status',
    ])
  })

  it('sends a “Send here” action to the thread, queued while a turn runs, with a check once done', async () => {
    const { connection } = renderApp({ signedIn: true, routes: pageAt('t-redesign', 'actions') })
    await screen.findByRole('list', { name: 'Actions' })
    fireEvent.click(row('Commit and push'))
    expect(await screen.findByRole('img', { name: 'Done' })).toBeInTheDocument()
    // The redesign thread's turn is still running: the message waits in its queue, as the composer does.
    expect(studio(connection).sent).toContainEqual(expect.objectContaining({ kind: 'queue', threadId: 't-redesign', text: 'Commit and push your changes feature wise' }))
    // The panel stays, as the desktop's side card does.
    expect(heading()).toBe('Actions')
  })

  it('steers into the running reply when Settings says Steer, as a typed message would', async () => {
    setSendModeWhileReplying('steer')
    const { connection } = renderApp({ signedIn: true, routes: pageAt('t-redesign', 'actions') })
    await screen.findByRole('list', { name: 'Actions' })
    const session = studio(connection)
    await waitFor(() => expect(row('Commit and push')).not.toHaveAttribute('aria-disabled'))
    fireEvent.click(row('Commit and push'))
    expect(await screen.findByRole('img', { name: 'Done' })).toBeInTheDocument()
    expect(session.sent).toContainEqual({ kind: 'steer', threadId: 't-redesign', text: 'Commit and push your changes feature wise' })
    expect(session.sent.filter((entry) => entry.kind !== 'steer')).toEqual([])
  })

  it('sends straight away when no turn runs', async () => {
    const { connection } = renderApp({ signedIn: true, routes: pageAt('t-icons', 'actions') })
    await screen.findByRole('list', { name: 'Actions' })
    fireEvent.click(row('Commit and push'))
    await waitFor(() => expect(studio(connection).sent).toContainEqual(expect.objectContaining({ kind: 'send', threadId: 't-icons', text: 'Commit and push your changes feature wise' })))
  })

  it('runs one action at a time, and shows why a run failed', async () => {
    const { connection } = renderApp({ signedIn: true, routes: pageAt('t-redesign', 'actions') })
    await screen.findByRole('list', { name: 'Actions' })
    const session = studio(connection)
    let fail!: (error: Error) => void
    vi.spyOn(session, 'enqueue').mockImplementation(() => new Promise<string>((_resolve, reject) => { fail = reject }))
    const create = vi.spyOn(session, 'createThread')
    fireEvent.click(row('Commit and push'))
    expect(await screen.findByRole('status', { name: 'Running' })).toBeInTheDocument()
    // Another action waits: its row is dimmed and a tap does nothing.
    expect(row('Review the branch')).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(row('Review the branch'))
    expect(create).not.toHaveBeenCalled()
    await waitFor(() => expect(fail).toBeTypeOf('function'))
    fail(new Error('The queue is full.'))
    // The run's row says it failed; why is a toast over the panel, as for a typed message.
    expect(await within(await screen.findByRole('region', { name: 'Notifications' })).findByRole('alert')).toHaveTextContent('The queue is full.')
    expect((await screen.findByText('Couldn’t send the message. The thread says why.')).closest('[role="alert"]')).not.toBeNull()
    expect(row('Review the branch')).not.toHaveAttribute('aria-disabled')
  })

  it('starts a “New thread + send” action’s thread in the project, sends there and opens it', async () => {
    const { connection } = renderApp({ signedIn: true, routes: pageAt('t-redesign', 'actions') })
    await screen.findByRole('list', { name: 'Actions' })
    fireEvent.click(row('Review the branch'))
    expect(await screen.findByText('Review the changes on this branch for bugs and missing tests.')).toBeInTheDocument()
    const session = studio(connection)
    expect(session.created).toContainEqual({ projectId: 'p-client', title: 'Review the branch' })
    const sent = session.sent.find((entry) => entry.text === 'Review the changes on this branch for bugs and missing tests.')
    expect(sent?.threadId).toMatch(/^t-new-/)
  })

  it('types a “Run command” action into a new terminal and shows that terminal', async () => {
    const { connection } = renderApp({ signedIn: true, routes: pageAt('t-redesign', 'actions') })
    await screen.findByRole('list', { name: 'Actions' })
    await waitFor(() => expect(row('Git status')).not.toHaveAttribute('aria-disabled'))
    fireEvent.click(row('Git status'))
    // The thread already had one terminal: the action's is the second, and it is the one shown.
    expect(await screen.findByRole('tab', { name: 'Terminal 2', selected: true })).toBeInTheDocument()
    expect(heading()).toBe('Terminal')
    const output = await screen.findByRole('log', { name: 'Terminal 2 output' })
    await waitFor(() => expect(output).toHaveTextContent('git status On branch main'))
    expect(studio(connection).terminals.typed).toEqual([{ id: 'pty-2', text: 'git status\r' }])
  })

  it('reads the action again when tapped, and runs none removed or changed on the computer since', async () => {
    const { connection } = renderApp({ signedIn: true, routes: pageAt('t-icons', 'actions') })
    await screen.findByRole('list', { name: 'Actions' })
    const session = studio(connection)
    const create = vi.spyOn(session, 'createThread')
    // Changed there after the list was read: nothing runs, the row says so and the list shows the new command.
    session.quickActions.changed.set('qa-status', 'rm -rf build')
    await waitFor(() => expect(row('Git status')).not.toHaveAttribute('aria-disabled'))
    fireEvent.click(row('Git status'))
    expect(await screen.findByRole('alert')).toHaveTextContent('This action changed on the computer. Check it, then tap it again.')
    expect(row('Git status')).toHaveTextContent('Run command · rm -rf build')
    expect(session.terminals.typed).toEqual([])
    // Removed there: nothing runs, the row goes and the error shows above the list.
    session.quickActions.changed.set('qa-review', null)
    fireEvent.click(row('Review the branch'))
    expect(await screen.findByText('This action was removed on the computer.')).toBeInTheDocument()
    expect(within(screen.getByRole('list', { name: 'Actions' })).queryByRole('button', { name: /^Review the branch/ })).toBeNull()
    expect(create).not.toHaveBeenCalled()
    expect(session.sent).toEqual([])
  })

  it('shows a command of several lines as its first line, readable whole before it runs, and types it whole', async () => {
    const { connection } = renderApp({ signedIn: true, routes: pageAt('t-redesign', 'actions') })
    await screen.findByRole('list', { name: 'Actions' })
    const session = studio(connection)
    session.quickActions.changed.set('qa-status', 'git status\ngit log -1')
    fireEvent.click(await screen.findByRole('button', { name: 'Refresh actions' }))
    await waitFor(() => expect(row('Git status')).toHaveTextContent('Run command · git status (+1 more line)'))
    expect(screen.queryByLabelText('The whole command of Git status')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Show the whole command of Git status' }))
    expect(screen.getByLabelText('The whole command of Git status')).toHaveTextContent('git status git log -1')
    expect(screen.getByRole('button', { name: 'Hide the whole command of Git status' })).toHaveAttribute('aria-expanded', 'true')
    await waitFor(() => expect(row('Git status')).not.toHaveAttribute('aria-disabled'))
    fireEvent.click(row('Git status'))
    await waitFor(() => expect(session.terminals.typed).toEqual([{ id: 'pty-2', text: 'git status\ngit log -1\r' }]))
  })

  it('offers the terminal a command may not have reached, instead of opening another one', async () => {
    vi.spyOn(FakeTerminals.prototype, 'type').mockRejectedValue(new NetError('outcome_uncertain', 'Some of what you typed may not have reached the terminal. Check it before typing again.'))
    const create = vi.spyOn(FakeTerminals.prototype, 'create')
    renderApp({ signedIn: true, routes: pageAt('t-redesign', 'actions') })
    await screen.findByRole('list', { name: 'Actions' })
    await waitFor(() => expect(row('Git status')).not.toHaveAttribute('aria-disabled'))
    fireEvent.click(row('Git status'))
    expect(await screen.findByRole('alert')).toHaveTextContent('Check the new terminal before running this again.')
    expect(heading()).toBe('Actions')
    fireEvent.click(screen.getByRole('button', { name: 'Open the terminal' }))
    expect(await screen.findByRole('tab', { name: 'Terminal 2', selected: true })).toBeInTheDocument()
    expect(create).toHaveBeenCalledTimes(1)
  })

  it('keeps that terminal on offer once the action is removed, in the thread it ran in only', async () => {
    vi.spyOn(FakeTerminals.prototype, 'type').mockRejectedValue(new NetError('outcome_uncertain', 'Some of what you typed may not have reached the terminal.'))
    const { connection, unmount } = renderApp({ signedIn: true, routes: pageAt('t-redesign', 'actions') })
    await screen.findByRole('list', { name: 'Actions' })
    await waitFor(() => expect(row('Git status')).not.toHaveAttribute('aria-disabled'))
    fireEvent.click(row('Git status'))
    await screen.findByRole('button', { name: 'Open the terminal' })
    // Removed on the computer: the row goes, and the error above the list still offers the terminal.
    studio(connection).quickActions.changed.set('qa-status', null)
    fireEvent.click(screen.getByRole('button', { name: 'Refresh actions' }))
    await waitFor(() => expect(within(screen.getByRole('list', { name: 'Actions' })).queryByRole('button', { name: /^Git status/ })).toBeNull())
    expect(screen.getByRole('alert')).toHaveTextContent('Check the new terminal before running this again.')
    expect(screen.getByRole('button', { name: 'Open the terminal' })).toBeInTheDocument()
    unmount()

    // Another thread of the same project shows nothing of that run: neither its error nor its terminal.
    renderApp({ signedIn: true, routes: pageAt('t-icons', 'actions') })
    await screen.findByRole('list', { name: 'Actions' })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Open the terminal' })).toBeNull()
  })

  it('keeps a “New thread + send” going until the computer has its first message, then shows it is still sending, with the thread', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const { connection } = renderApp({ signedIn: true, routes: pageAt('t-redesign', 'actions') })
      await screen.findByRole('list', { name: 'Actions' })
      const session = studio(connection)
      // The send goes out, but the computer has not started the thread with it.
      vi.spyOn(session, 'send').mockImplementation(async () => undefined)
      fireEvent.click(row('Review the branch'))
      await waitFor(() => expect(session.created).toHaveLength(1))
      await vi.advanceTimersByTimeAsync(NEW_THREAD_SEND_WAIT_MS / 2)
      // Not taken for sent: still running, so a second tap starts no second thread.
      expect(screen.getByRole('status', { name: 'Running' })).toBeInTheDocument()
      expect(screen.queryByRole('img', { name: 'Done' })).toBeNull()
      fireEvent.click(row('Review the branch'))
      await vi.advanceTimersByTimeAsync(NEW_THREAD_SEND_WAIT_MS / 2)
      expect(await screen.findByRole('alert')).toHaveTextContent('“Review the branch” is still sending its message. Check the thread.')
      expect(session.created).toHaveLength(1)
      fireEvent.click(screen.getByRole('button', { name: 'Open the thread' }))
      await waitFor(() => expect(document.querySelector('.thread-page-layer')).toBeNull())
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows a run’s outcome in the thread it was run in only', async () => {
    const first = renderApp({ signedIn: true, routes: pageAt('t-redesign', 'actions') })
    await screen.findByRole('list', { name: 'Actions' })
    vi.spyOn(studio(first.connection), 'createThread').mockRejectedValue(new Error('No room for another thread.'))
    fireEvent.click(row('Review the branch'))
    expect(await screen.findByRole('alert')).toHaveTextContent('No room for another thread.')
    first.unmount()
    // Another thread of the same project, with the same actions: nothing of that run shows there.
    renderApp({ signedIn: true, routes: pageAt('t-icons', 'actions') })
    await screen.findByRole('list', { name: 'Actions' })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('keeps what each failed run left open, when several fail', async () => {
    const { connection } = renderApp({ signedIn: true, routes: pageAt('t-redesign', 'actions') })
    await screen.findByRole('list', { name: 'Actions' })
    const session = studio(connection)
    const send = session.send.bind(session)
    let failures = 0
    vi.spyOn(session, 'send').mockImplementation(async (threadId, text, options) => {
      if (threadId.startsWith('t-new-')) throw new Error(`Failure ${++failures}.`)
      return send(threadId, text, options)
    })
    fireEvent.click(row('Review the branch'))
    expect(await screen.findByRole('alert')).toHaveTextContent('Failure 1.')
    fireEvent.click(row('Review the branch'))
    await waitFor(() => expect(screen.getAllByRole('alert').map((alert) => alert.textContent)).toEqual([
      expect.stringContaining('Failure 1.'),
      expect.stringContaining('Failure 2.'),
    ]))
    expect(screen.getAllByRole('button', { name: 'Open the thread' })).toHaveLength(2)
  })

  it('offers a started thread whose message was not sent', async () => {
    const { connection } = renderApp({ signedIn: true, routes: pageAt('t-redesign', 'actions') })
    await screen.findByRole('list', { name: 'Actions' })
    const session = studio(connection)
    const send = session.send.bind(session)
    vi.spyOn(session, 'send').mockImplementation(async (threadId, text, options) => {
      if (threadId.startsWith('t-new-')) throw new Error('The computer is busy.')
      return send(threadId, text, options)
    })
    fireEvent.click(row('Review the branch'))
    expect(await screen.findByRole('alert')).toHaveTextContent('Started “Review the branch”, but its message wasn’t sent. The computer is busy.')
    fireEvent.click(screen.getByRole('button', { name: 'Open the thread' }))
    await waitFor(() => expect(document.querySelector('.thread-page-layer')).toBeNull())
    expect(session.created).toHaveLength(1)
  })

  it('keeps an older computer’s own word for a thread it made without the first message', async () => {
    const { connection } = renderApp({ signedIn: true, routes: pageAt('t-redesign', 'actions') })
    await screen.findByRole('list', { name: 'Actions' })
    const upgrade = 'The computer created the thread, but your first message was not sent. Update Mousse on the computer before starting another thread from your phone.'
    vi.spyOn(studio(connection), 'createThread').mockRejectedValue(new NetError('upgrade_required', upgrade))
    fireEvent.click(row('Review the branch'))
    expect(await screen.findByRole('alert')).toHaveTextContent(upgrade)
  })

  it('does not open the terminal of a command that ends after Back', async () => {
    let created!: (id: string) => void
    vi.spyOn(FakeTerminals.prototype, 'create').mockImplementation(() => new Promise<string>((resolve) => { created = resolve }))
    const type = vi.spyOn(FakeTerminals.prototype, 'type').mockResolvedValue()
    renderApp({ signedIn: true, routes: pageAt('t-redesign', 'actions') })
    await screen.findByRole('list', { name: 'Actions' })
    await waitFor(() => expect(row('Git status')).not.toHaveAttribute('aria-disabled'))
    fireEvent.click(row('Git status'))
    await waitFor(() => expect(created).toBeTypeOf('function'))
    // Back while the command is on its way, to the list of panels where a panel's Back leads there, else to the thread
    // as the page slides out: the command still runs, and opens nothing.
    fireEvent.click(screen.queryByRole('button', { name: 'Back to panels' }) ?? screen.getByRole('button', { name: 'Back to thread' }))
    created('pty-1')
    await waitFor(() => expect(type).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(heading()).not.toBe('Terminal')
    expect(screen.queryByRole('tab', { name: 'Terminal 2' })).toBeNull()
  })

  it('has the same Back as every other panel', async () => {
    renderApp({ signedIn: true, routes: pageAt('t-redesign', 'sideChats') })
    await screen.findByRole('list', { name: 'Side chats' })
    const back = () => document.querySelector('.thread-page-layer .m-topbar__side button')?.getAttribute('aria-label')
    const sideChats = back()
    expect(sideChats).toMatch(/^Back to (thread|panels)$/)
    fireEvent.click(screen.getByRole('button', { name: 'Switch panel' }))
    fireEvent.click(within(await screen.findByRole('list', { name: 'Panels' })).getByRole('button', { name: 'Actions' }))
    await screen.findByRole('list', { name: 'Actions' })
    expect(back()).toBe(sideChats)
  })

  it('lists the actions for every project too, in a thread with no project as well', async () => {
    const { unmount } = renderApp({ signedIn: true, routes: pageAt('t-relay', 'actions') })
    const actions = await screen.findByRole('list', { name: 'Actions' })
    expect(within(actions).getAllByRole('button').map((entry) => entry.textContent)).toEqual(['Commit and pushSend here · Commit and push your changes feature wise'])
    expect(screen.getByText('Add or change actions in Mousse on the computer.')).toBeInTheDocument()
    unmount()
    renderApp({ signedIn: true, routes: pageAt('t-scratch', 'actions') })
    expect(within(await screen.findByRole('list', { name: 'Actions' })).getAllByRole('button').map((entry) => entry.textContent?.split('·')[0])).toEqual(['Commit and pushSend here '])
  })

  it('shows a project’s own actions from an older computer, and says what updating it adds', async () => {
    FakeQuickActions.defaults.older = true
    const { unmount } = renderApp({ signedIn: true, routes: pageAt('t-redesign', 'actions') })
    const actions = await screen.findByRole('list', { name: 'Actions' })
    expect(within(actions).getAllByRole('button').map((entry) => entry.textContent?.split('·')[0])).toEqual(['Review the branchNew thread + send ', 'Git statusRun command '])
    expect(screen.getByText(/^Update Mousse on the computer to see its actions for every project here too/)).toBeInTheDocument()
    unmount()
    renderApp({ signedIn: true, routes: pageAt('t-scratch', 'actions') })
    expect(await screen.findByText('This thread isn’t in a project, so it has no project actions.')).toBeInTheDocument()
    expect(screen.getByText(/^Update Mousse on the computer to see its actions for every project here too/)).toBeInTheDocument()
  })

  it('starts the thread of a “New thread + send” action for every project in no project, as the desktop', async () => {
    const { connection } = renderApp({ signedIn: true, routes: pageAt('t-redesign', 'actions') })
    await screen.findByRole('list', { name: 'Actions' })
    const session = studio(connection)
    const everywhere = { id: 'qa-everywhere', label: 'Plan the week', kind: 'send-new-chat' as const, payload: 'Plan this week.' }
    vi.spyOn(session.quickActions, 'list').mockResolvedValue({ actions: [everywhere] })
    fireEvent.click(screen.getByRole('button', { name: 'Refresh actions' }))
    await waitFor(() => expect(row('Plan the week')).toBeInTheDocument())
    fireEvent.click(row('Plan the week'))
    await waitFor(() => expect(session.created).toContainEqual({ projectId: '', title: 'Plan the week' }))
  })
})
