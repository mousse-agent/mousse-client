import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { NO_ENGINE_MESSAGE } from '../../src/connection/noEngine'
import { App } from '../../src/ui/App'
import { createFakeConnection } from '../../src/ui/dev/fakeConnection'
import { createFakePlus } from '../../src/ui/dev/fakePlus'
import type { GroupsSource, Session } from '../../src/ui/groups/contract'
import { nativeGroups } from '../../src/ui/groups/native'
import { closeTopLayer } from '../../src/ui/state/backLayers'
import { groupCreationPreview } from './groupCreationPreview'
import { installMatchMedia, renderApp } from './helpers'

vi.mock('../../src/ui/groups/native', () => ({ nativeGroups: vi.fn() }))
vi.mock('@capacitor/browser', () => ({ Browser: { open: vi.fn(async () => {}), close: vi.fn(async () => {}) } }))

beforeEach(() => {
  installMatchMedia()
  vi.mocked(nativeGroups).mockReset()
})

const button = (name: string) => screen.getByRole('button', { name })
const click = (name: string) => fireEvent.click(button(name))
const entry = () => screen.queryByRole('button', { name: 'Open Groups' })
const signIn = 'Sign in with Mousse Plus'

function phone(mode = 'zero') {
  const { session, port } = groupCreationPreview(mode)
  let current: Session | undefined = session
  let reset!: () => void
  let changed!: () => void
  let writable!: (value: boolean) => void
  const stop = vi.fn()
  const listen = vi.fn<GroupsSource['listen']>(async (notify, switched, availability) => {
    reset = switched
    writable = value => availability({ sessionId: session.sessionId, writable: value })
    changed = () => notify({ groupId: 'group-0', state: 'updated', revision: '2', unread: 0 })
    return stop
  })
  const identify = vi.fn(async () => current)
  const create = vi.spyOn(port, 'groups.create')
  const request = vi.spyOn(session, 'request')
  if (mode === 'channels only') session.creation = undefined
  vi.mocked(nativeGroups).mockReturnValue({ listen, session: identify })
  return {
    session, port, create, request, identify, listen, stop,
    change() { act(changed) },
    availability(value: boolean) { act(() => writable(value)) },
    replace(next?: Session) { current = next; act(reset) },
  }
}

function start(accountApi = true) {
  const connection = createFakeConnection({ signedIn: false, latencyMs: 0 })
  const computers = vi.spyOn(connection, 'listComputers')
  const plus = accountApi ? createFakePlus() : undefined
  // Even an initial route into the app must stay behind the gate.
  const { unmount } = render(<App connection={connection} plus={plus} initialRoutes={[{ name: 'settings' }]} />)
  return { computers, plus, unmount }
}

async function open(action = 'New Group') {
  fireEvent.click(await screen.findByRole('button', { name: 'Open Groups' }))
  await waitFor(() => expect(button(action)).toBeEnabled())
  click(action)
  if (action === 'New Group') fireEvent.change(screen.getByLabelText('Group name'), { target: { value: 'Studio' } })
}

it.each(['unlinked', 'no account API'])('creates privately from the first screen without admitting Home: %s', async mode => {
  const { port, create, request, listen, stop, change } = phone()
  const prepare = vi.spyOn(port, 'groups.prepare')
  const confirm = vi.spyOn(port, 'groups.confirm')
  const { computers, plus, unmount } = start(mode === 'unlinked')
  const welcome = await screen.findByRole('button', { name: 'Open Groups' })
  expect(welcome).toHaveAccessibleDescription('Use your own server without signing in.')
  if (plus) expect(button(signIn)).toBeEnabled()
  change()
  expect(request).not.toHaveBeenCalled()

  await open()
  expect(screen.queryByRole('heading', { name: 'Settings' })).toBeNull()
  expect(screen.queryByRole('tab', { name: 'Bots' })).toBeNull()
  expect(button('Create Group')).toBeEnabled()
  click('selfhost your spaces')
  fireEvent.change(screen.getByLabelText('Server link'), { target: { value: 'sample-value' } })
  click('Review server')
  await screen.findByText('team.example')
  expect(screen.getByText('AABB CCDD 1122 3344')).toBeVisible()
  expect(confirm).not.toHaveBeenCalled()
  click('Connect')
  fireEvent.click(await screen.findByRole('button', { name: 'Create on team.example' }))
  await screen.findByText('Everyone in this Group')
  expect(screen.getByLabelText('Open #general')).toHaveAttribute('aria-current', 'true')
  expect(prepare).not.toHaveBeenCalled()
  expect(confirm).toHaveBeenCalledExactlyOnceWith({ operationId: expect.any(String), candidateId: 'candidate', decision: 'connect' })
  expect(create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: 'Studio', target: { serverHandle: 'reviewed' } }))
  expect(request).toHaveBeenCalledWith('groups.info', { groupId: 'group-0' })
  expect(request).toHaveBeenCalledWith('groups.channels.info', { groupId: 'group-0', channelId: 'lobby-0' })

  click('Close')
  click('Back to start')
  expect(entry()).toHaveFocus()
  expect(screen.queryByLabelText('Open #general')).toBeNull()
  if (plus) {
    expect(button(signIn)).toBeEnabled()
    expect(plus.calls).toEqual([])
  }
  expect(computers).not.toHaveBeenCalled()
  expect(listen).toHaveBeenCalledOnce()
  unmount()
  expect(stop).toHaveBeenCalledOnce()
})

it.each(['legacy', 'channels only', 'no engine'])('keeps the original first screen without creation: %s', async mode => {
  const sample = mode === 'channels only' ? phone(mode) : undefined
  start(mode !== 'no engine')
  if (mode === 'no engine') expect(await screen.findByText(NO_ENGINE_MESSAGE)).toBeVisible()
  else expect(await screen.findByRole('button', { name: signIn })).toBeEnabled()
  if (sample) {
    await waitFor(() => expect(sample.identify).toHaveBeenCalledOnce())
    expect(sample.request).not.toHaveBeenCalled()
  }
  expect(entry()).toBeNull()
})

it.each(['linked', 'paired'])('uses only the Home directory when already %s', async mode => {
  const { listen, identify } = phone()
  localStorage.setItem('mousse.sidebar.tab', 'chats')
  renderApp({ signedIn: mode === 'paired', plus: createFakePlus({ linked: mode === 'linked' }) })
  await screen.findByRole('tab', { name: 'Bots' })
  await waitFor(() => expect(button('New Group')).toBeEnabled())
  expect(button('Settings')).toBeEnabled()
  expect(entry()).toBeNull()
  expect(listen).toHaveBeenCalledOnce()
  expect(identify).toHaveBeenCalledOnce()
})

it('leaves an active account sign-in alone and returns to one idle entry on Cancel', async () => {
  const { listen, request } = phone()
  start()
  await screen.findByRole('button', { name: 'Open Groups' })
  click(signIn)
  await screen.findByRole('heading', { name: 'Finish in your browser' })
  expect(entry()).toBeNull()
  click('Cancel')
  expect(await screen.findByRole('button', { name: 'Open Groups' })).toBeEnabled()
  expect(listen).toHaveBeenCalledOnce()
  expect(request).not.toHaveBeenCalled()
})

it('retains the submitted operation across Back and checks it only on request', async () => {
  const { create, port, listen, change, request } = phone('pending')
  const status = vi.spyOn(port, 'groups.status')
  start()
  await open()
  click('Create Group')
  await waitFor(() => expect(button('Check status')).toBeEnabled())
  act(() => { closeTopLayer() })
  expect(button('Back to start')).toBeVisible()
  act(() => { closeTopLayer() })
  expect(entry()).toHaveFocus()
  const reads = request.mock.calls.length
  change()
  expect(request).toHaveBeenCalledTimes(reads)
  await open('Check Group status')
  expect(status).not.toHaveBeenCalled()
  click('Check status')
  await screen.findByText('Everyone in this Group')
  expect(create).toHaveBeenCalledOnce()
  expect(status).toHaveBeenCalledExactlyOnceWith({ operationId: create.mock.calls[0][0].opId })
  expect(listen).toHaveBeenCalledOnce()
})

it('respects offline authority without reading a hidden directory or enabling creation prematurely', async () => {
  const { availability, request, create } = phone()
  start()
  await screen.findByRole('button', { name: 'Open Groups' })
  availability(false)
  availability(true)
  availability(false)
  expect(request).not.toHaveBeenCalled()
  await act(async () => { click('Open Groups') })
  expect(button('New Group')).toBeDisabled()
  availability(true)
  expect(button('New Group')).toBeDisabled()
  await waitFor(() => expect(button('New Group')).toBeEnabled())
  expect(request).toHaveBeenCalledTimes(2)
  expect(create).not.toHaveBeenCalled()
})

it.each(['untouched', 'moved'])('restores focus after Back during a foreground check with focus %s', async focus => {
  const { session, identify, request } = phone()
  start()
  fireEvent.click(await screen.findByRole('button', { name: 'Open Groups' }))
  await waitFor(() => expect(button('New Group')).toBeEnabled())
  let finish!: () => void
  identify.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(session) }))
  const visible = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  try {
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(button('New Group')).toBeDisabled()
    click('Back to start')
    expect(button(signIn)).toBeVisible()
    if (focus === 'moved') button(signIn).focus()
    await act(async () => { finish() })
    expect(entry()).toBeEnabled()
    expect(focus === 'moved' ? button(signIn) : entry()).toHaveFocus()
    expect(request).toHaveBeenCalledExactlyOnceWith('groups.list', {})
    expect(screen.queryByRole('button', { name: 'New Group' })).toBeNull()
  } finally {
    visible.mockRestore()
  }
})

it('retires a late creation on reset and requires fresh opt-in for another profile', async () => {
  const { create, replace, request } = phone()
  let finish!: () => void
  create.mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ state: 'created', groupId: 'group-0', channelId: 'lobby-0' })
  }))
  start()
  await open()
  click('Create Group')
  await waitFor(() => expect(create).toHaveBeenCalledOnce())
  const replacement = groupCreationPreview().session
  const next = vi.spyOn(replacement, 'request')
  replace({ ...replacement, profileId: 'different', sessionId: 'another' })
  await screen.findByRole('button', { name: 'Open Groups' })
  await act(async () => { finish() })
  expect(request).toHaveBeenCalledExactlyOnceWith('groups.list', {})
  expect(next).not.toHaveBeenCalled()
  expect(screen.queryByRole('dialog')).toBeNull()
  await open()
  expect(screen.queryByText('Check Group status')).toBeNull()
  replace()
  await screen.findByRole('button', { name: signIn })
  expect(entry()).toBeNull()
  expect(screen.queryByRole('dialog')).toBeNull()
})
