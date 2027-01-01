// "One go" on a thread's Changes page: the card at its foot and the sheet that commits, pushes and opens a pull request.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { NetError } from '../../src/net/errors'
import type { FakeMousseConnection } from '../../src/ui/dev/fakeConnection'
import { FakeThreadGit } from '../../src/ui/dev/fakeThreadGit'
import { forgetPages } from '../../src/ui/github/usePage'
import { currentToasts, resetToasts } from '../../src/ui/toast/toastStore'
import { installMatchMedia, renderApp } from './helpers'

beforeEach(() => {
  installMatchMedia()
  forgetPages()
  resetToasts()
  localStorage.clear()
})
afterEach(() => { vi.restoreAllMocks() })

const at = (threadId: string, panel?: 'changes') => ({ name: 'thread' as const, nodeId: 'node-studio', threadId, ...(panel ? { panel } : {}) })
function open(threadId = 't-relay') {
  const connection = renderApp({ signedIn: true, routes: [{ name: 'home' }, at(threadId), at(threadId, 'changes')] }).connection as unknown as FakeMousseConnection
  return { connection, git: () => connection.sessions.get('node-studio')!.git }
}
const card = () => screen.findByRole('region', { name: 'What’s next' })
const sheet = () => screen.findByRole('dialog')
const steps = (git: FakeThreadGit) => git.calls.filter(({ key }) => key).map(({ method }) => method)
const button = (name: string | RegExp) => screen.getByRole('button', { name })
/** Opens the sheet and waits for the written message. */
async function openSheet() {
  fireEvent.click(within(await card()).getByRole('button', { name: 'Commit' }))
  await waitFor(() => expect(screen.getByLabelText('Commit message')).toHaveValue('Wait longer between tries to reach the relay'))
}

describe('committing from the phone', () => {
  it('commits the chosen files, pushes them and opens the pull request in one go', async () => {
    const { git } = open()
    expect(await card()).toHaveTextContent('4 files to commit')
    expect(screen.getByRole('tab', { name: 'Uncommitted' })).toHaveAttribute('aria-selected', 'true')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Commit notes.txt' }))
    expect(screen.getByRole('checkbox', { name: 'Commit notes.txt' })).not.toBeChecked()
    expect(screen.getByText('3 of 4 files chosen')).toBeInTheDocument()

    await openSheet()
    expect(within(await sheet()).getByRole('heading')).toHaveTextContent('Commit 3 files')
    expect(screen.getByRole('radio', { name: /open a pull request/ })).toBeChecked()
    await waitFor(() => expect(button('Do all three')).toBeEnabled())
    fireEvent.click(button('Do all three'))
    expect(await screen.findByText('On its way')).toBeInTheDocument()
    expect(await screen.findByText('Pull request #424 is open')).toBeInTheDocument()
    expect(steps(git())).toEqual(['commit', 'push', 'draft', 'create'])
    expect(git().calls.find(({ method }) => method === 'commit')!.input).toEqual({ branch: 'relay-backoff', message: 'Wait longer between tries to reach the relay', selection: { mode: 'chosen', token: 'choice-2' } })
    // Seen where it was asked for: no toast says it again.
    expect(currentToasts()).toEqual([])

    fireEvent.click(button('Look at it'))
    await waitFor(() => expect(document.querySelector('.thread-page-layer h1')).toHaveTextContent('#424'))
  })

  it('leaves the pull request on the card, with the file that was left out a tap behind it', async () => {
    open()
    await card()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Commit notes.txt' }))
    await openSheet()
    await waitFor(() => expect(button('Do all three')).toBeEnabled())
    fireEvent.click(button('Do all three'))
    await screen.findByText('Pull request #424 is open')
    fireEvent.click(button('Close'))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    const row = within(await card())
    expect(row.getByText('Open · checks are running')).toBeVisible()
    expect(row.getByText('1 file to commit')).not.toBeVisible()
    fireEvent.click(row.getByRole('button', { name: 'Show 1 more' }))
    expect(row.getByText('1 file to commit')).toBeVisible()
  })

  it('goes only as far as the person picks, and offers the rest after', async () => {
    const { git } = open()
    await openSheet()
    fireEvent.click(screen.getByRole('radio', { name: /^Commit Stays/ }))
    fireEvent.click(within(await sheet()).getByRole('button', { name: 'Commit' }))
    expect(await screen.findByText('Committed')).toBeInTheDocument()
    fireEvent.click(button('Done'))
    expect(steps(git())).toEqual(['commit'])
    await waitFor(async () => expect(await card()).toHaveTextContent('1 commit to push'))
    expect(screen.getByText('Nothing uncommitted.')).toBeInTheDocument()

    fireEvent.click(within(await card()).getByRole('button', { name: 'Push' }))
    fireEvent.click(screen.getByRole('radio', { name: /^Push Goes/ }))
    fireEvent.click(within(await sheet()).getByRole('button', { name: 'Push' }))
    await screen.findByText('Pushed')
    fireEvent.click(button('Done'))
    await waitFor(async () => expect(await card()).toHaveTextContent('No pull request yet'))
    fireEvent.click(within(await card()).getByRole('button', { name: 'Open one' }))
    expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument()
    fireEvent.click(within(await sheet()).getByRole('button', { name: 'Open the pull request' }))
    await screen.findByText('Pull request #424 is open')
    expect(steps(git())).toEqual(['commit', 'push', 'draft', 'create'])
  })

  it('never writes over a message the person began, except when asked, and gives theirs back', async () => {
    const { git } = open()
    await card()
    git().stepMs = 60
    fireEvent.click(within(await card()).getByRole('button', { name: 'Commit' }))
    const box = screen.getByLabelText('Commit message')
    await waitFor(() => expect(box).toHaveAttribute('placeholder', 'Writing a message…'))
    fireEvent.change(box, { target: { value: 'My own words' } })
    await act(() => new Promise((resolve) => setTimeout(resolve, 120)))
    expect(box).toHaveValue('My own words')
    fireEvent.click(button('Write another message'))
    await waitFor(() => expect(box).toHaveValue('Back off when the relay is away, and start over once it answers'))
    act(() => currentToasts()[0]!.action!.run())
    expect(box).toHaveValue('My own words')
  })

  it('offers no writing on a computer without a model for it', async () => {
    const { git } = open()
    await card()
    git().failures.set('suggest', new NetError('git_suggest_no_model', 'No model.'))
    fireEvent.click(within(await card()).getByRole('button', { name: 'Commit' }))
    const box = screen.getByLabelText('Commit message')
    await waitFor(() => expect(box).toHaveAttribute('placeholder', 'What did you change?'))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Write a message' })).not.toBeInTheDocument())
    expect(button('Do all three')).toBeDisabled()
    fireEvent.change(box, { target: { value: 'Back off' } })
    await waitFor(() => expect(button('Do all three')).toBeEnabled())
  })

  it('goes back to the message when the files moved meanwhile, and keeps it', async () => {
    const { git } = open()
    await openSheet()
    git().failures.set('commit', new NetError('stale', 'Files moved.'))
    await waitFor(() => expect(button('Do all three')).toBeEnabled())
    fireEvent.click(button('Do all three'))
    expect(await within(await sheet()).findByRole('alert')).toHaveTextContent('The files changed meanwhile')
    expect(screen.getByLabelText('Commit message')).toHaveValue('Wait longer between tries to reach the relay')
    expect(screen.queryByRole('button', { name: 'Ask the agent' })).not.toBeInTheDocument()
    await waitFor(() => expect(button('Do all three')).toBeEnabled())
    fireEvent.click(button('Do all three'))
    expect(await screen.findByText('Pull request #424 is open')).toBeInTheDocument()
  })

  it('commits nothing that was not on the page: a file written after that is shown first', async () => {
    const { git } = open()
    await openSheet()
    await waitFor(() => expect(button('Do all three')).toBeEnabled())
    git().write('t-relay', 'secret.env', 'TOKEN=made-up\n')
    fireEvent.click(button('Do all three'))
    expect(await within(await sheet()).findByRole('alert')).toHaveTextContent('The files changed meanwhile')
    await waitFor(() => expect(within(screen.getByRole('dialog')).getByRole('heading')).toHaveTextContent('Commit 5 files'))
    expect((await git().folder('t-relay')).unpushed).toBe(0)
    expect(steps(git())).toEqual(['commit'])
  })

  it('waits for the message that is being written', async () => {
    const { git } = open()
    await openSheet()
    await waitFor(() => expect(button('Do all three')).toBeEnabled())
    git().stepMs = 60
    fireEvent.click(button('Write another message'))
    expect(button('Do all three')).toBeDisabled()
    await waitFor(() => expect(screen.getByLabelText('Commit message')).toHaveValue('Back off when the relay is away, and start over once it answers'))
    expect(button('Do all three')).toBeEnabled()
  })

  it('keeps the person’s message while the page is left', async () => {
    const { connection } = open()
    await openSheet()
    fireEvent.change(screen.getByLabelText('Commit message'), { target: { value: 'My own words' } })
    fireEvent.click(button('Close'))
    fireEvent.click(button('Back to panels'))
    await waitFor(() => expect(screen.queryByRole('region', { name: 'What’s next' })).not.toBeInTheDocument())
    fireEvent.click(await screen.findByRole('button', { name: /^Changes/ }))
    fireEvent.click(within(await card()).getByRole('button', { name: 'Commit' }))
    expect(screen.getByLabelText('Commit message')).toHaveValue('My own words')
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)))
    expect(screen.getByLabelText('Commit message')).toHaveValue('My own words')
    // And it is gone with the commit.
    await waitFor(() => expect(button('Do all three')).toBeEnabled())
    fireEvent.click(button('Do all three'))
    await screen.findByText('Pull request #424 is open')
    expect(connection.sessions.get('node-studio')!.git.calls.find(({ method }) => method === 'commit')!.input).toMatchObject({ message: 'My own words' })
  })

  it('stops saying a push failed once it was pushed on the computer', async () => {
    const { git } = open()
    await openSheet()
    git().failures.set('push', new NetError('git_failed', 'The remote said no.'))
    await waitFor(() => expect(button('Do all three')).toBeEnabled())
    fireEvent.click(button('Do all three'))
    await within(await sheet()).findByRole('alert')
    fireEvent.keyDown(document, { key: 'Escape' })
    await git().push('t-relay', 'relay-backoff', { key: 'on-the-computer' })
    fireEvent.click(button('Refresh'))
    await waitFor(async () => expect(await card()).toHaveTextContent('No pull request yet'))
    expect(screen.queryByText('The push didn’t go through')).not.toBeInTheDocument()
  })

  it('keeps the focus in the sheet as it moves on', async () => {
    open()
    await openSheet()
    await waitFor(() => expect(button('Do all three')).toBeEnabled())
    button('Do all three').focus()
    fireEvent.click(button('Do all three'))
    await screen.findByText('Pull request #424 is open')
    expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true)
  })

  it('stops at a push that is refused: it can be tried again, or handed to the agent', async () => {
    const { git } = open()
    await openSheet()
    git().failures.set('push', new NetError('git_failed', 'The remote said no.'))
    await waitFor(() => expect(button('Do all three')).toBeEnabled())
    fireEvent.click(button('Do all three'))
    expect(await within(await sheet()).findByRole('alert')).toHaveTextContent('The remote said no.')
    git().failures.set('push', new NetError('git_failed', 'Still no.'))
    fireEvent.click(button('Try again'))
    await waitFor(() => expect(within(screen.getByRole('dialog')).getByRole('alert')).toHaveTextContent('Still no.'))
    expect(steps(git())).toEqual(['commit', 'push', 'push'])

    fireEvent.click(button('Ask the agent'))
    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue('Pushing the branch `relay-backoff` failed:\n\n> Still no.\n\nPlease sort it out and finish it.'))
    // Words for the person to send, not sent.
    expect(steps(git())).toEqual(['commit', 'push', 'push'])
  })

  it('goes on when the page is left, and says how it ended where the person is', async () => {
    const { git } = open()
    await openSheet()
    git().stepMs = 40
    await waitFor(() => expect(button('Do all three')).toBeEnabled())
    fireEvent.click(button('Do all three'))
    fireEvent.click(button('Close'))
    expect(await card()).toHaveTextContent('Step 1 of 3')
    fireEvent.click(button('Back to panels'))
    await waitFor(() => expect(currentToasts()[0]).toMatchObject({ message: 'Pull request #424 is open', detail: 'Relay reconnect backoff' }))
    act(() => currentToasts()[0]!.action!.run())
    await waitFor(() => expect(document.querySelector('.thread-page-layer h1')).toHaveTextContent('#424'))
  })

  it('puts a file into the pull request the branch has, once the agent there is done', async () => {
    const first = open('t-redesign')
    expect(await card()).toHaveTextContent('The agent is still working here')
    await waitFor(async () => expect(within(await card()).getByRole('button', { name: 'Commit' })).toBeEnabled(), { timeout: 5_000 })
    fireEvent.click(within(await card()).getByRole('button', { name: 'Commit' }))
    expect(await screen.findByText('Updates pull request #412')).toBeInTheDocument()
    await waitFor(() => expect(button('Commit and push')).toBeEnabled())
    fireEvent.click(button('Commit and push'))
    expect(await screen.findByText('Pull request #412 has it now.')).toBeInTheDocument()
    expect(steps(first.git())).toEqual(['commit', 'push'])
  })

  it('only commits on the main branch unless the person picks more', async () => {
    open('t-voices')
    fireEvent.click(within(await card()).getByRole('button', { name: 'Commit' }))
    await waitFor(() => expect(screen.getByRole('radio', { name: /^Commit Stays/ })).toBeChecked())
    expect(screen.getByRole('radio', { name: /Goes straight to main/ })).toBeEnabled()
    expect(screen.getByRole('radio', { name: /open a pull request/ })).toBeDisabled()
  })

  it('waits while the agent works there', async () => {
    const { git } = open()
    await card()
    const folder = await git().folder('t-relay')
    vi.spyOn(git(), 'folder').mockResolvedValue({ ...folder, agentWorking: true })
    fireEvent.click(button('Refresh'))
    await waitFor(async () => expect(await card()).toHaveTextContent('The agent is still working here'))
    expect(within(await card()).getByRole('button', { name: 'Commit' })).toBeDisabled()
    expect(screen.getByRole('checkbox', { name: 'Commit notes.txt' })).toBeDisabled()
  })

  it('hands conflicts to the agent', async () => {
    const { git } = open()
    await card()
    const now = await git().uncommitted('t-relay')
    vi.spyOn(git(), 'uncommitted').mockResolvedValue({ ...now, files: now.files.map((file, index) => (index ? file : { ...file, change: 'conflict' as const })) })
    fireEvent.click(button('Refresh'))
    await waitFor(async () => expect(await card()).toHaveTextContent('1 file with conflicts'))
    fireEvent.click(within(await card()).getByRole('button', { name: 'Ask the agent' }))
    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue('Some files here have merge conflicts. Please resolve them and tell me how you did.'))
  })

  it('stays open through a dropped link, and reads again once it is back', async () => {
    const { connection, git } = open()
    await card()
    const before = git()
    act(() => connection.goOffline('node-studio'))
    expect(screen.getByRole('checkbox', { name: 'Commit notes.txt' })).toBeInTheDocument()
    act(() => connection.comeBack('node-studio'))
    await waitFor(() => expect(git()).not.toBe(before), { timeout: 5_000 })
    await waitFor(() => expect(git().calls.some(({ method }) => method === 'uncommitted')).toBe(true), { timeout: 5_000 })
    expect(await card()).toHaveTextContent('4 files to commit')
  })

  it('asks once more what the computer takes when it didn’t answer', async () => {
    vi.spyOn(FakeThreadGit.prototype, 'offered').mockRejectedValueOnce(new NetError('timeout'))
    open()
    await waitFor(async () => expect(await card()).toHaveTextContent('4 files to commit'), { timeout: 5_000 })
  })

  it('shows the page as before on a computer that takes no commits from a phone', async () => {
    vi.spyOn(FakeThreadGit.prototype, 'offered').mockResolvedValue(false)
    open()
    expect(await screen.findByText(/2 files/)).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'This thread' })).toHaveAttribute('aria-selected', 'true')
    fireEvent.click(screen.getByRole('tab', { name: 'Uncommitted' }))
    await waitFor(() => expect(within(screen.getByRole('list', { name: 'Changed files' })).getAllByRole('button')).toHaveLength(1))
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'What’s next' })).not.toBeInTheDocument()
  })
})
