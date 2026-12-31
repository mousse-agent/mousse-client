// A thread's own slash commands on the phone: `/secform` with its form, chip and Revoke, and /goal, /clear, /fork,
// /sidechat, /rename, /archive and /usage. None of them goes to the agent as text.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FakeSession, type FakeConnectionOptions, type FakeMousseConnection } from '../../src/ui/dev/fakeConnection'
import { LinkDownError } from '../../src/connection/types'
import { NetError } from '../../src/net/errors'
import { privateScreenForTests } from '../../src/ui/lib/privateScreen'
import { setSendModeWhileReplying } from '../../src/ui/lib/composerPrefs'
import { installMatchMedia, renderApp, savedOnPhone } from './helpers'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const VALUE = 'hunter2-very-secret'

beforeEach(() => installMatchMedia())
afterEach(() => {
  vi.restoreAllMocks()
  setSendModeWhileReplying('queue')
})

async function open(options: FakeConnectionOptions = {}, threadId = 't-relay') {
  const { connection } = renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'thread', nodeId: 'node-studio', threadId }], ...options })
  await screen.findByRole('button', { name: /^Thread settings: / })
  return (connection as FakeMousseConnection).sessions.get('node-studio')!
}

const box = () => screen.getByLabelText<HTMLTextAreaElement>('Message')

function run(text: string, button = 'Send') {
  fireEvent.change(box(), { target: { value: text } })
  fireEvent.click(screen.getByRole('button', { name: button }))
}

async function openForm(command = '/secform for github token', button = 'Send') {
  run(command, button)
  const form = await screen.findByTestId('secform-card')
  return { form, fill: (label: string, value: string) => fireEvent.change(within(form).getByLabelText(label), { target: { value } }), press: (name: string) => fireEvent.click(within(form).getByRole('button', { name })) }
}

/** The app goes to the background and comes back. */
function leaveApp() {
  for (const state of ['hidden', 'visible']) {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: state })
    act(() => void document.dispatchEvent(new Event('visibilitychange')))
  }
}

describe('/secform in a thread', () => {
  it('opens the form above the box, shares it with the thread, and leaves a chip with Revoke', async () => {
    const session = await open()
    const share = vi.spyOn(session.secretShares, 'share')
    const { form, fill, press } = await openForm('/secform for email and password')
    expect(box()).toHaveValue('')
    expect(form).toHaveTextContent('This thread')
    expect(form).toHaveTextContent('Stored on Studio Mac')
    expect(privateScreenForTests().holds()).toBe(1)
    fill('Email', 'me@example.com')
    fill('Password', VALUE)
    press('Save securely')

    await waitFor(() => expect(screen.queryByTestId('secform-card')).not.toBeInTheDocument())
    expect(privateScreenForTests().holds()).toBe(0)
    const chip = await screen.findByTestId('secret-share-chip')
    expect(chip).toHaveTextContent('Shared 2 secrets: EMAIL, PASSWORD')
    expect(share).toHaveBeenCalledTimes(1)
    expect(share.mock.calls[0]!.slice(0, 2)).toEqual(['t-relay', {
      fields: [{ name: 'EMAIL', label: 'Email', value: 'me@example.com' }, { name: 'PASSWORD', label: 'Password', value: VALUE }],
      expiry: '1d',
      singleUse: false,
    }])
    // The agent's own words for it stay out of the chat, nothing went as a message, and no value is kept or shown.
    expect(screen.queryByText(/The user shared secrets with you/)).not.toBeInTheDocument()
    expect(session.sent).toEqual([])
    expect(savedOnPhone()).not.toContain(VALUE)
    expect(document.body.innerHTML).not.toContain(VALUE)

    fireEvent.click(await within(chip).findByRole('button', { name: 'Revoke' }))
    await waitFor(() => expect(chip).toHaveAttribute('data-state', 'revoked'))
    expect(within(chip).queryByRole('button', { name: 'Revoke' })).not.toBeInTheDocument()
  })

  it('opens while a reply runs, and is never queued as text', async () => {
    const session = await open({ tickMs: 200 })
    run('Long job')
    await screen.findByRole('button', { name: 'Stop' })
    const { form, press } = await openForm('/secform 2', 'Queue message')
    expect(within(form).getAllByLabelText('Name')).toHaveLength(2)
    expect(session.sent.map(({ text }) => text)).toEqual(['Long job'])
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    press('Cancel')
    expect(screen.queryByTestId('secform-card')).not.toBeInTheDocument()
  })

  it('sends the same request again after a lost answer, so it is shared once', async () => {
    const session = await open()
    const share = vi.spyOn(session.secretShares, 'share')
    session.secretShares.loseAnswer = true
    const { form, fill, press } = await openForm()
    fill('Github token', VALUE)
    press('Save securely')
    expect(await within(form).findByRole('alert')).toHaveTextContent('This may not have reached Studio Mac. Send again: it is shared only once.')
    expect(document.body.innerHTML).not.toContain(VALUE)
    press('Send again')
    await waitFor(() => expect(screen.queryByTestId('secform-card')).not.toBeInTheDocument())
    expect(share.mock.calls[1]).toEqual(share.mock.calls[0])
    expect(await session.secretShares.list('t-relay')).toHaveLength(1)
    expect(screen.getAllByTestId('secret-share-chip')).toHaveLength(1)
  })

  it('asks what became of a lost answer once the app was left, without the values', async () => {
    const session = await open()
    const result = vi.spyOn(session.secretShares, 'result')
    session.secretShares.loseAnswer = true
    const { form, fill, press } = await openForm()
    fill('Github token', VALUE)
    press('Save securely')
    await within(form).findByRole('button', { name: 'Send again' })
    leaveApp()
    press('Check again')
    await waitFor(() => expect(screen.queryByTestId('secform-card')).not.toBeInTheDocument())
    expect(JSON.stringify(result.mock.calls)).not.toContain(VALUE)
    expect(result.mock.calls[0]![1]).toMatchObject({ fields: [{ name: 'GITHUB_TOKEN' }] })
  })

  it('says so before anything is typed on a computer that takes no secrets from the phone, and gives the words back', async () => {
    const session = await open()
    vi.spyOn(session.secretRequests, 'support').mockResolvedValue({ offered: true, useSaved: true, share: false })
    run('/secform 2')
    expect(await screen.findByText('Mousse on this computer can’t take secrets from the phone yet. Update it there, or use /secform on the computer.')).toBeInTheDocument()
    expect(screen.queryByTestId('secform-card')).not.toBeInTheDocument()
    expect(box()).toHaveValue('/secform 2')
    expect(session.sent).toEqual([])
  })
})

describe('a thread’s other commands', () => {
  it('lists them all, and finds archive by its other name', async () => {
    await open()
    fireEvent.change(box(), { target: { value: '/' } })
    const names = within(await screen.findByRole('listbox', { name: 'Commands' })).getAllByRole('option').map((option) => option.textContent ?? '')
    for (const name of ['secform', 'goal', 'clear', 'fork', 'sidechat', 'rename', 'archive', 'usage', 'new', 'skills']) expect(names.some((text) => text.startsWith(`/${name}`)), name).toBe(true)
    fireEvent.change(box(), { target: { value: '/settle' } })
    expect(within(screen.getByRole('listbox', { name: 'Commands' })).getByRole('option')).toHaveTextContent('/archive')
  })

  it('sets, shows and clears the goal', async () => {
    const session = await open()
    run('/goal')
    expect(await screen.findByText('This thread has no goal.')).toBeInTheDocument()
    run('/goal all tests pass')
    await waitFor(() => expect(session.goals.get('t-relay')).toBe('all tests pass'))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument())
    run('/goal')
    expect(await screen.findByText('Goal: all tests pass')).toBeInTheDocument()
    run('/goal clear')
    expect(await screen.findByText('Goal cleared.')).toBeInTheDocument()
    expect(session.goals.size).toBe(0)
  })

  it('starts a fresh session with /clear, not while a reply runs', async () => {
    const session = await open({ tickMs: 200 })
    run('/clear')
    expect(await screen.findByText('Context cleared')).toBeInTheDocument()
    run('Long job')
    await screen.findByRole('button', { name: 'Stop' })
    const clear = vi.spyOn(session, 'clearContext')
    run('/clear', 'Queue message')
    expect(await screen.findByText('Wait for the reply to finish to use /clear.')).toBeInTheDocument()
    expect(box()).toHaveValue('/clear')
    expect(clear).not.toHaveBeenCalled()
  })

  it('refuses words after a command that takes none', async () => {
    const session = await open()
    const fork = vi.spyOn(session, 'forkThread')
    run('/fork the tests')
    expect(await screen.findByText('/fork takes no text.')).toBeInTheDocument()
    expect(box()).toHaveValue('/fork the tests')
    expect(fork).not.toHaveBeenCalled()
  })

  it('forks once however often a lost answer is tried again, and opens the fork', async () => {
    const session = await open()
    const fork = vi.spyOn(session, 'forkThread').mockRejectedValueOnce(new LinkDownError())
    run('/fork')
    await waitFor(() => expect(box()).toHaveValue('/fork'))
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(await screen.findByText(/Forked from Relay reconnect backoff/)).toBeInTheDocument()
    expect(fork).toHaveBeenCalledTimes(2)
    expect(fork.mock.calls[1]![1].clientRequestId).toBe(fork.mock.calls[0]![1].clientRequestId)
  })

  it('forks anew after a refusal, whose answer the computer keeps under its key', async () => {
    const session = await open()
    const fork = vi.spyOn(session, 'forkThread').mockRejectedValueOnce(new NetError('no_forkable_run', 'No run'))
    run('/fork')
    expect(await screen.findByText('Nothing to fork yet: send this thread a message first.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(await screen.findByText(/Forked from Relay reconnect backoff/)).toBeInTheDocument()
    expect(fork.mock.calls[1]![1].clientRequestId).not.toBe(fork.mock.calls[0]![1].clientRequestId)
  })

  it('stays where the person went when the fork is made after they left', async () => {
    const session = await open()
    let made = (_id: string): void => undefined
    vi.spyOn(session, 'forkThread').mockImplementation(() => new Promise((resolve) => { made = resolve }))
    run('/fork')
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    await waitFor(() => expect(screen.queryByLabelText('Message')).not.toBeInTheDocument())
    await act(async () => made('t-voices'))
    expect(screen.queryByLabelText('Message')).not.toBeInTheDocument()
  })

  it('sets one goal however often a lost answer is tried again', async () => {
    const session = await open()
    const goal = vi.spyOn(session, 'threadGoal').mockRejectedValueOnce(new LinkDownError())
    run('/goal all tests pass')
    await waitFor(() => expect(box()).toHaveValue('/goal all tests pass'))
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(goal).toHaveBeenCalledTimes(2))
    expect(goal.mock.calls[1]).toEqual(goal.mock.calls[0])
    expect(goal.mock.calls[0]![3]).toMatch(UUID)
    // Cleared and set again, it is a new one.
    const idle = () => waitFor(() => expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument())
    await waitFor(() => expect(box()).toHaveValue(''))
    await waitFor(() => expect(session.goals.size).toBe(1))
    await idle()
    run('/goal clear')
    expect(await screen.findByText('Goal cleared.')).toBeInTheDocument()
    run('/goal all tests pass')
    await waitFor(() => expect(goal).toHaveBeenCalledTimes(4))
    expect(goal.mock.calls[3]![3]).not.toBe(goal.mock.calls[0]![3])
  })

  it('keeps the link of a thread named in a goal, and brings it back as it was when the goal is refused', async () => {
    const session = await open()
    const goal = vi.spyOn(session, 'threadGoal').mockRejectedValueOnce(new NetError('invalid_params', 'No.'))
    const link = 'mousse://thread/t-voices'
    fireEvent.change(box(), { target: { value: `/goal finish ${link} today` } })
    await waitFor(() => expect(box().value).toMatch(/Fetch/))
    const shown = box().value
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByText('No.')
    expect(goal.mock.calls[0]!.slice(1, 3)).toEqual(['set', `finish ${link} today`])
    expect(box()).toHaveValue(shown)
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(goal).toHaveBeenCalledTimes(2))
    expect(goal.mock.calls[1]![2]).toBe(`finish ${link} today`)
  })

  it('asks a question in a new side chat', async () => {
    const session = await open()
    run('/sidechat what does the backoff do?')
    await waitFor(() => expect(session.sent).toMatchObject([{ kind: 'send', threadId: expect.stringMatching(/^t-side-/), text: 'what does the backoff do?' }]))
    expect(await screen.findByText('what does the backoff do?')).toBeInTheDocument()
  })

  it('renames with a title, and opens the rename box without one', async () => {
    const session = await open()
    const rename = vi.spyOn(session.threadMenu, 'rename')
    run('/rename Backoff, take two')
    await waitFor(() => expect(rename).toHaveBeenCalledWith('t-relay', 'Backoff, take two'))
    await screen.findByRole('heading', { name: 'Backoff, take two' })
    run('/rename')
    const sheet = await screen.findByRole('dialog', { name: 'Backoff, take two' })
    expect(within(sheet).getByLabelText('Name')).toHaveValue('Backoff, take two')
    fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('archives the thread and goes back to the list', async () => {
    const session = await open()
    const archive = vi.spyOn(session.threadMenu, 'archive')
    run('/archive')
    await waitFor(() => expect(archive).toHaveBeenCalled())
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Thread settings: / })).not.toBeInTheDocument())
    expect(await screen.findByRole('button', { name: 'Undo' })).toBeInTheDocument()
  })

  it('leaves an archived thread archived', async () => {
    const session = await open({}, 't-icons')
    const archive = vi.spyOn(session.threadMenu, 'archive')
    run('/archive')
    expect(await screen.findByText('This thread is archived already.')).toBeInTheDocument()
    expect(archive).not.toHaveBeenCalled()
  })

  it('is never sent as text where it can’t be used: an agent’s chat has no archive', async () => {
    const session = await open({}, 'ct-review')
    fireEvent.change(box(), { target: { value: '/arch' } })
    expect(screen.queryByRole('option', { name: /archive/ })).not.toBeInTheDocument()
    run('/archive')
    expect(await screen.findByText('/archive can’t be used in this thread.')).toBeInTheDocument()
    expect(box()).toHaveValue('/archive')
    expect(session.sent).toEqual([])
  })

  it('opens the Usage screen', async () => {
    const session = await open()
    run('/usage')
    expect(await screen.findByRole('heading', { name: /^Usage/ })).toBeInTheDocument()
    expect(session.sent).toEqual([])
    // Back in the thread, the command is not left in the box.
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    await waitFor(() => expect(box()).toHaveValue(''))
  })
})

describe('a message that starts with a slash', () => {
  // The computer may start a workflow for one, and takes only a UUID as its request's key.
  it.each([['queue', 'Queue message'], ['steer', 'Steer message']] as const)('goes to a running reply (%s) with a key the computer takes', async (mode, button) => {
    setSendModeWhileReplying(mode)
    const session = await open({ tickMs: 200 })
    run('Long job')
    await screen.findByRole('button', { name: 'Stop' })
    run('/deploy staging', button)
    await waitFor(() => expect(session.sent).toHaveLength(2))
    expect(session.sent[1]).toMatchObject({ kind: mode, text: '/deploy staging', options: { clientRequestId: expect.stringMatching(UUID) } })
    expect(screen.queryByText('Invalid workflow request identity')).not.toBeInTheDocument()
  })
})

describe('commands in a new thread', () => {
  it('asks for a message first instead of sending the command to the agent', async () => {
    const { connection } = renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'new', nodeId: 'node-studio', projectId: 'p-mousse' }] })
    await screen.findByLabelText('Message')
    await waitFor(() => expect(box()).not.toBeDisabled())
    const create = vi.spyOn(FakeSession.prototype, 'createThread')
    run('/secform 2')
    expect(await screen.findByText('Send a message first, then /secform.')).toBeInTheDocument()
    expect(box()).toHaveValue('/secform 2')
    expect(create).not.toHaveBeenCalled()
    run('/usage of memory grows')
    expect(await screen.findByText('/usage takes no text.')).toBeInTheDocument()
    expect(box()).toHaveValue('/usage of memory grows')
    fireEvent.change(box(), { target: { value: '/' } })
    expect(screen.queryByRole('option', { name: /\/secform/ })).not.toBeInTheDocument()
    expect((connection as FakeMousseConnection).sessions.get('node-studio')!.sent).toEqual([])
  })
})
