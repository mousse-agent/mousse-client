import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { App } from '../../src/ui/App'
import { createFakeConnection } from '../../src/ui/dev/fakeConnection'
import { createFakeAccounts } from '../../src/ui/dev/fakeAccounts'
import { createFakePlus } from '../../src/ui/dev/fakePlus'
import { nativeGroups } from '../../src/ui/groups/native'
import { mergeLists } from '../../src/ui/sidebar/model'
import { Sidebar } from '../../src/ui/sidebar/Sidebar'
import { groupCreationPreview } from './groupCreationPreview'
import { installMatchMedia, renderApp } from './helpers'

vi.mock('../../src/ui/groups/native', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/ui/groups/native')>(),
  nativeGroups: vi.fn(),
}))

beforeEach(() => {
  installMatchMedia()
  vi.mocked(nativeGroups).mockReset()
})

function phone(mode = 'zero') {
  const { session, port } = groupCreationPreview(mode)
  const stop = vi.fn()
  const listen = vi.fn(async () => stop)
  const identify = vi.fn(async () => session)
  const create = vi.spyOn(port, 'groups.create')
  const request = vi.spyOn(session, 'request')
  vi.mocked(nativeGroups).mockReturnValue({ session: identify, listen })
  return { session, port, create, request, identify, listen, stop }
}

async function createGroup() {
  await waitFor(() => expect(screen.getByRole('button', { name: 'New Group' })).toBeEnabled())
  fireEvent.click(screen.getByRole('button', { name: 'New Group' }))
  fireEvent.change(screen.getByLabelText('Your display name'), { target: { value: 'Mina' } })
  fireEvent.change(screen.getByLabelText('Group name'), { target: { value: 'Studio' } })
  fireEvent.click(screen.getByRole('button', { name: 'Create Group' }))
}

it.each(['threads', 'groups'])('opens a verified Group from %s on a linked phone without computers', async tab => {
  if (tab === 'groups') localStorage.setItem('mousse.sidebar.tab', 'groups')
  const { create, request, identify, listen, stop } = phone()
  const { connection, unmount } = renderApp({ plus: createFakePlus({ linked: true }) })
  expect(connection.hasPairedComputers()).toBe(false)
  const groups = await screen.findByRole('tab', { name: 'Groups' })
  expect(groups).toHaveAttribute('aria-selected', String(tab === 'groups'))
  if (tab === 'threads') {
    expect(screen.getByText('No computers yet')).toBeVisible()
    fireEvent.click(groups)
  }
  // Nothing else to list: the whole tab says what a Group is.
  expect(await screen.findByRole('heading', { name: 'Start a Group' })).toBeVisible()
  await createGroup()
  await screen.findByText('Everyone in this Group')
  expect(screen.queryByText('No computers yet')).toBeNull()
  expect(screen.getByLabelText('Open #general')).toHaveAttribute('aria-current', 'true')
  expect(create).toHaveBeenCalledOnce()
  expect(request).toHaveBeenCalledWith('groups.info', { groupId: 'group-0' })
  expect(request).toHaveBeenCalledWith('groups.channels.info', { groupId: 'group-0', channelId: 'lobby-0' })
  expect(identify).toHaveBeenCalledOnce()
  expect(listen).toHaveBeenCalledOnce()
  fireEvent.click(screen.getByRole('button', { name: 'Close' }))
  fireEvent.click(screen.getByRole('tab', { name: 'Threads' }))
  expect(await screen.findByText('No computers yet')).toBeVisible()
  expect(screen.getByRole('button', { name: 'Settings' })).toBeEnabled()
  unmount()
  expect(stop).toHaveBeenCalledOnce()
})

it('keeps account computers in Threads and phone Groups in their tab without a paired computer', async () => {
  const { create, listen } = phone()
  renderApp({ plus: createFakePlus({ linked: true }), accounts: createFakeAccounts() })
  expect(await screen.findByRole('button', { name: 'Connect to Mac' })).toBeEnabled()
  fireEvent.click(await screen.findByRole('tab', { name: 'Groups' }))
  await createGroup()
  await screen.findByText('Everyone in this Group')
  expect(screen.queryByRole('heading', { name: 'Your computers' })).toBeNull()
  expect(screen.getByLabelText('Open #general')).toHaveAttribute('aria-current', 'true')
  expect(create).toHaveBeenCalledOnce()
  fireEvent.click(screen.getByRole('button', { name: 'Close' }))
  fireEvent.click(screen.getByRole('tab', { name: 'Threads' }))
  expect(await screen.findByRole('button', { name: 'Connect to Mac' })).toBeEnabled()
  expect(listen).toHaveBeenCalledOnce()
})

it.each(['legacy', 'channels only'])('keeps the no-computer screen without creation support: %s', async mode => {
  localStorage.setItem('mousse.sidebar.tab', 'groups')
  const sample = mode === 'legacy' ? undefined : phone()
  if (sample) sample.session.creation = undefined
  renderApp({ plus: createFakePlus({ linked: true }) })
  await screen.findByText('No computers yet')
  if (sample) await waitFor(() => expect(sample.request).toHaveBeenCalledWith('groups.list', {}))
  expect(screen.queryByRole('tablist', { name: 'Home' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'New Group' })).toBeNull()
  expect(screen.getByRole('button', { name: 'Settings' })).toBeEnabled()
})

it('keeps a single pending Group while computer lists arrive and disappear', async () => {
  localStorage.setItem('mousse.sidebar.tab', 'groups')
  const { port, create, identify, listen } = phone('pending')
  const connection = createFakeConnection({ signedIn: true, latencyMs: 0 })
  const list = connection.listComputers.bind(connection)
  let paired = false
  let reload!: () => void
  connection.hasPairedComputers = () => paired
  connection.listComputers = async () => paired ? list() : []
  connection.onComputersChange = listener => { reload = listener; return () => {} }
  render(<App connection={connection} plus={createFakePlus({ linked: true })} />)
  await createGroup()
  await screen.findByRole('button', { name: 'Check status' })
  fireEvent.click(screen.getByRole('button', { name: 'Close' }))
  paired = true
  act(reload)
  await screen.findByText('Release crew')
  fireEvent.click(screen.getByRole('button', { name: 'Check Group status' }))
  paired = false
  act(reload)
  await waitFor(() => expect(screen.queryByText('Release crew')).toBeNull())
  fireEvent.click(screen.getByRole('button', { name: 'Check status' }))
  await screen.findByText('Everyone in this Group')
  expect(create).toHaveBeenCalledTimes(2)
  expect(create.mock.calls[1][0]).toEqual(create.mock.calls[0][0])
  expect(identify).toHaveBeenCalledOnce()
  expect(listen).toHaveBeenCalledOnce()
})

const groupsTab = () => { localStorage.setItem('mousse.sidebar.tab', 'groups') }
const add = () => screen.getByRole('button', { name: 'Add a Group' })
const computerGroups = () => screen.getByRole('region', { name: 'On your computers' })
const comesAfter = (first: Element, then: Element) => expect(first.compareDocumentPosition(then) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

it('makes a Group from the round button, with no New Group row above the list', async () => {
  groupsTab()
  const { create } = phone()
  renderApp({ signedIn: true, plus: createFakePlus({ linked: true }) })
  // None of its own yet: the computers' Groups come first, then one line and the button.
  const line = await screen.findByText('A Group is a shared chat for people.')
  comesAfter(computerGroups(), line)
  comesAfter(line, screen.getByRole('button', { name: 'New Group' }))
  expect(screen.queryByRole('heading', { name: 'Start a Group' })).toBeNull()
  await waitFor(() => expect(add()).toBeEnabled())
  // This account can only make one, so there is nothing to choose.
  fireEvent.click(add())
  fireEvent.change(screen.getByLabelText('Your display name'), { target: { value: 'Mina' } })
  fireEvent.change(screen.getByLabelText('Group name'), { target: { value: 'Studio' } })
  fireEvent.click(screen.getByRole('button', { name: 'Create Group' }))
  await screen.findByText('Everyone in this Group')
  expect(create).toHaveBeenCalledOnce()
  fireEvent.click(screen.getByRole('button', { name: 'Close' }))
  // The new Group goes above the computers' own, and the line is gone.
  comesAfter(screen.getByRole('region', { name: 'Studio' }), computerGroups())
  expect(screen.queryByText(/^A Group is a shared chat/)).toBeNull()
  expect(screen.queryByRole('button', { name: 'New Group' })).toBeNull()
  fireEvent.click(add())
  expect(screen.getByLabelText('Group name')).toBeVisible()
})

it('asks whether to make or join a Group where both are possible, and opens nothing when the tab opens again', async () => {
  groupsTab()
  const { session } = phone('private')
  session.manage = true
  renderApp({ signedIn: true, plus: createFakePlus() })
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Join a Group' })).toBeEnabled())
  await waitFor(() => expect(add()).toBeEnabled())
  fireEvent.click(add())
  const choice = await screen.findByRole('dialog', { name: 'Add a Group' })
  fireEvent.click(within(choice).getByRole('button', { name: /^Join a Group/ }))
  expect(await screen.findByRole('dialog', { name: 'Join a Group' })).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Close' }))
  fireEvent.click(add())
  fireEvent.click(within(await screen.findByRole('dialog', { name: 'Add a Group' })).getByRole('button', { name: /^New Group/ }))
  expect(await screen.findByRole('dialog', { name: 'Connect your server' })).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Close' }))
  fireEvent.click(screen.getByRole('tab', { name: 'Bots' }))
  fireEvent.click(screen.getByRole('tab', { name: 'Groups' }))
  await waitFor(() => expect(add()).toBeEnabled())
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('keeps the retry in the tab when Groups cannot be read', async () => {
  groupsTab()
  const { request } = phone()
  request.mockRejectedValue(new Error('offline'))
  renderApp({ signedIn: true, plus: createFakePlus({ linked: true }) })
  expect(await screen.findByRole('button', { name: 'Try loading Groups again' })).toBeEnabled()
  expect(add()).toBeDisabled()
})

it.each([false, true])('adds one line under the computers’ Groups where this phone has none of its own (signed in: %s)', async linked => {
  groupsTab()
  renderApp({ signedIn: true, plus: createFakePlus({ linked }) })
  await screen.findByText('Release crew')
  comesAfter(computerGroups(), screen.getByRole('status'))
  expect(screen.getByRole('status')).toHaveTextContent('Loading Groups…')
  const line = await screen.findByText(linked ? 'You can make Groups in Mousse on your computer.' : 'Sign in to see your own Groups or make one.', undefined, { timeout: 3_000 })
  comesAfter(computerGroups(), line)
  expect(document.querySelector('.m-empty')).toBeNull()
  expect(add()).toBeDisabled()
  const signIn = screen.queryByRole('button', { name: 'Sign in with Mousse ID' })
  if (linked) return expect(signIn).toBeNull()
  fireEvent.click(signIn!)
  expect(screen.queryByRole('tab', { name: 'Groups' })).toBeNull()
})

it.each([false, true])('says what Groups are and what to do where there is nothing to list (can sign in: %s)', async canSignIn => {
  const onSignIn = vi.fn()
  render(<Sidebar lists={mergeLists([])} tab="groups" onOpenThread={() => {}} onOpenChat={() => {}} {...(canSignIn ? { onSignIn } : {})} />)
  expect(await screen.findByRole('heading', { name: canSignIn ? 'Chat in Groups' : 'No Groups on this phone yet' }, { timeout: 3_000 })).toBeVisible()
  expect(screen.getByText(/^A Group is a shared chat/)).toBeVisible()
  expect(screen.queryByRole('region', { name: 'On your computers' })).toBeNull()
  const signIn = screen.queryByRole('button', { name: 'Sign in with Mousse ID' })
  if (!canSignIn) return expect(signIn).toBeNull()
  fireEvent.click(signIn!)
  expect(onSignIn).toHaveBeenCalledOnce()
})

it.each([true, false])('signs in again from a list that failed because Plus no longer takes the sign-in (unlink works: %s)', async works => {
  groupsTab()
  const { request } = phone()
  request.mockRejectedValue({ code: 'signed_out' })
  const plus = createFakePlus({ linked: true })
  if (!works) vi.spyOn(plus, 'unlink').mockRejectedValue({ code: 'offline' })
  renderApp({ signedIn: true, plus })
  fireEvent.click(await screen.findByRole('button', { name: 'Sign in with Mousse ID' }))
  expect(screen.queryByRole('button', { name: 'Try loading Groups again' })).toBeNull()
  if (!works) {
    expect(await screen.findByText(/^Couldn’t sign in/)).toBeInTheDocument()
    return expect(plus.calls).not.toContain('linkStart')
  }
  await waitFor(() => expect(plus.calls).toContain('linkStart'))
  expect(plus.calls.filter(call => ['unlink', 'linkStart'].includes(call))).toEqual(['unlink', 'linkStart'])
})
