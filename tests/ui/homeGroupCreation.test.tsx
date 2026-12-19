import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { App } from '../../src/ui/App'
import { createFakeConnection } from '../../src/ui/dev/fakeConnection'
import { createFakeAccounts } from '../../src/ui/dev/fakeAccounts'
import { createFakePlus } from '../../src/ui/dev/fakePlus'
import { nativeGroups } from '../../src/ui/groups/native'
import { groupCreationPreview } from './groupCreationPreview'
import { installMatchMedia, renderApp } from './helpers'

vi.mock('../../src/ui/groups/native', () => ({ nativeGroups: vi.fn() }))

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

it.each(['threads', 'chats'])('opens a verified Group from %s on a linked phone without computers', async tab => {
  if (tab === 'chats') localStorage.setItem('mousse.sidebar.tab', 'chats')
  const { create, request, identify, listen, stop } = phone()
  const { connection, unmount } = renderApp({ plus: createFakePlus({ linked: true }) })
  expect(connection.hasPairedComputers()).toBe(false)
  const bots = await screen.findByRole('tab', { name: 'Bots' })
  expect(bots).toHaveAttribute('aria-selected', String(tab === 'chats'))
  if (tab === 'threads') {
    expect(screen.getByText('No computers yet')).toBeVisible()
    fireEvent.click(bots)
  }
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

it('keeps account computers in Threads and phone Groups in Bots without a paired computer', async () => {
  const { create, listen } = phone()
  renderApp({ plus: createFakePlus({ linked: true }), accounts: createFakeAccounts() })
  expect(await screen.findByRole('button', { name: 'Connect to Mac' })).toBeEnabled()
  fireEvent.click(await screen.findByRole('tab', { name: 'Bots' }))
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
  localStorage.setItem('mousse.sidebar.tab', 'chats')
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
  localStorage.setItem('mousse.sidebar.tab', 'chats')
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
