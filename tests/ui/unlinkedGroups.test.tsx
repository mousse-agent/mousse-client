import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { NO_ENGINE_MESSAGE } from '../../src/connection/noEngine'
import { plusUrl, setPlusAddress } from '../../src/plus/plusAddress'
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

afterEach(() => setPlusAddress(''))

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
  const submit = port['groups.create']
  const create = vi.spyOn(port, 'groups.create')
  const request = vi.spyOn(session, 'request')
  if (mode === 'channels only') session.creation = undefined
  vi.mocked(nativeGroups).mockReturnValue({ listen, session: identify })
  return {
    session, port, submit, create, request, identify, listen, stop,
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

async function linkedCreation(reply: 'held' | 'lost', withAgent = false, lateAccount = false) {
  const sample = phone(withAgent ? 'agents' : 'signin')
  const { create, submit, port } = sample
  if (withAgent) vi.spyOn(port, 'groups.prepare').mockResolvedValueOnce({ state: 'sign_in' })
  const lookup = port['groups.status']
  const status = vi.spyOn(port, 'groups.status')
  const plus = createFakePlus()
  const connection = createFakeConnection({ signedIn: false, latencyMs: 0 })
  const computers = vi.spyOn(connection, 'listComputers')
  let approve!: () => void
  const approval = new Promise<void>(resolve => { approve = resolve })
  vi.spyOn(port, 'groups.confirm').mockImplementationOnce(async () => {
    await approval
    return { state: 'ready' as const }
  })
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  create.mockImplementationOnce(async input => {
    const receipt = await submit(input)
    if (reply === 'lost') throw { code: 'timeout' }
    await held
    return receipt
  })

  const { unmount } = render(<App connection={connection} plus={plus} />)
  await open()
  if (withAgent) fireEvent.click(screen.getByRole('switch', { name: 'Notes' }))
  click('Create Group')
  fireEvent.click(await screen.findByRole('button', { name: 'Continue in browser' }))
  await act(async () => {
    await plus.linkStart()
    if (!lateAccount) plus.finish('approved')
  })
  expect(computers).not.toHaveBeenCalled()
  expect(create).not.toHaveBeenCalled()
  await act(async () => { approve() })
  expect(create).toHaveBeenCalledOnce()
  expect(create.mock.calls[0][0].target).toBe('hosted')
  if (reply === 'held') expect(button('Check status')).toBeDisabled()
  else expect(button('Check status')).toBeEnabled()
  click('Close')
  expect(computers).not.toHaveBeenCalled()
  return { ...sample, status, release, lookup, computers, unmount, plus }
}

it.each(['lost', 'held'] as const)('recovers a %s hosted reply in Home only after an explicit check', async reply => {
  if (reply === 'held') localStorage.setItem('mousse.sidebar.tab', 'chats')
  const { create, status, release, lookup, identify, session, port, listen, stop } = await linkedCreation(reply)
  const check = vi.fn(lookup)
  identify.mockResolvedValue({ ...session, creation: { port: { ...port, 'groups.status': check } } })
  click('Back to start')
  const bots = await screen.findByRole('tab', { name: 'Bots' })
  expect(bots).toHaveAttribute('aria-selected', String(reply === 'held'))
  if (reply === 'lost') fireEvent.click(bots)
  await waitFor(() => expect(button('Check Group status')).toBeEnabled())
  expect(listen).toHaveBeenCalledTimes(2)
  expect(stop.mock.invocationCallOrder[0]).toBeLessThan(listen.mock.invocationCallOrder[1])
  expect(identify).toHaveBeenCalledTimes(2)
  await act(async () => { release() })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.queryByText('New Group')).toBeNull()
  click('Check Group status')
  expect(screen.getByRole('dialog')).toHaveTextContent('Studio')
  expect(check).not.toHaveBeenCalled()
  click('Check status')
  await screen.findByText('Everyone in this Group')
  expect(screen.getByLabelText('Open #general')).toHaveAttribute('aria-current', 'true')
  expect(create).toHaveBeenCalledOnce()
  expect(status).not.toHaveBeenCalled()
  expect(check).toHaveBeenCalledExactlyOnceWith({ operationId: create.mock.calls[0][0].opId })
})

it.each(['', 'https://plus.example:8443'])('keeps the original request when Plus first reports the configured address after Back (%s)', async address => {
  setPlusAddress(address)
  const { create, status, plus } = await linkedCreation('lost', false, true)
  click('Back to start')
  await screen.findByRole('button', { name: 'Open Groups' })
  expect((await plus.status()).url).toBeUndefined()
  await plus.open(plusUrl())
  await act(async () => { plus.finish('approved') })
  fireEvent.click(await screen.findByRole('tab', { name: 'Bots' }))
  await waitFor(() => expect(button('Check Group status')).toBeEnabled())
  expect(status).not.toHaveBeenCalled()
  click('Check Group status')
  click('Check status')
  await screen.findByText('Everyone in this Group')
  expect(status).toHaveBeenCalledExactlyOnceWith({ operationId: create.mock.calls[0][0].opId })
  expect(create).toHaveBeenCalledOnce()
})

it.each(['lost', 'held', 'reset', 'switch', 'service'] as const)('scopes recovery when account status arrives after Back (%s)', async mode => {
  const { create, status, plus, replace, session, release, listen } = await linkedCreation(mode === 'held' ? 'held' : 'lost', false, true)
  const id = create.mock.calls[0][0].opId
  click('Back to start')
  await screen.findByRole('button', { name: 'Open Groups' })
  expect(await plus.status()).toMatchObject({ linked: false })
  if (mode === 'reset') replace(session)
  if (mode === 'switch') replace({ ...session, sessionId: 'different' })
  if (mode === 'service') await plus.open('https://other.example')
  await act(async () => { plus.finish('approved') })
  fireEvent.click(await screen.findByRole('tab', { name: 'Bots' }))
  await act(async () => { release() })
  expect(listen).toHaveBeenCalledTimes(2)
  expect(status).not.toHaveBeenCalled()
  if (mode === 'lost' || mode === 'held') {
    await waitFor(() => expect(button('Check Group status')).toBeEnabled())
    click('Check Group status')
    click('Check status')
    await screen.findByText('Everyone in this Group')
    expect(status).toHaveBeenCalledExactlyOnceWith({ operationId: id })
  } else {
    await waitFor(() => expect(button('New Group')).toBeEnabled())
    expect(screen.queryByText('Check Group status')).toBeNull()
    expect(status).not.toHaveBeenCalled()
  }
  expect(create).toHaveBeenCalledOnce()
})

it('reuses the immutable hosted submission only if the status check explicitly requests a retry', async () => {
  localStorage.setItem('mousse.sidebar.tab', 'chats')
  const { status, create } = await linkedCreation('lost')
  const original = create.mock.calls[0][0]
  expect(Object.isFrozen(original)).toBe(true)
  status.mockResolvedValueOnce({ state: 'retry' })
  click('Back to start')
  await waitFor(() => expect(button('Check Group status')).toBeEnabled())
  click('Check Group status')
  expect(create).toHaveBeenCalledOnce()
  click('Check status')
  await screen.findByText('Everyone in this Group')
  expect(status).toHaveBeenCalledExactlyOnceWith({ operationId: original.opId })
  expect(create).toHaveBeenCalledTimes(2)
  expect(create.mock.calls[1][0]).toBe(original)
})

it('keeps a completed agent decision when final verification is interrupted before Home', async () => {
  localStorage.setItem('mousse.sidebar.tab', 'chats')
  const { request, port, create } = await linkedCreation('lost', true)
  click('Check Group status')
  click('Check status')
  await screen.findByText('Add agents to your Group?')
  request.mockRejectedValueOnce({ code: 'offline' })
  click('Add agents')
  await screen.findByText(/Your Group is not available yet/)
  click('Close')
  click('Back to start')
  await waitFor(() => expect(button('Check Group status')).toBeEnabled())
  click('Check Group status')
  click('Check status')
  await screen.findByText('Everyone in this Group')
  expect(create).toHaveBeenCalledOnce()
  expect(port['groups.confirm']).toHaveBeenCalledTimes(2)
  expect(port['groups.confirm']).toHaveBeenLastCalledWith({ operationId: create.mock.calls[0][0].opId, decision: 'add_agents' })
})

it('observes a reset before Threads gets its computers, without reading Groups early', async () => {
  const { session, computers, listen, identify, request, replace, status } = await linkedCreation('lost')
  let finish!: () => void
  const waiting = new Promise<void>(resolve => { finish = resolve })
  // Home and the app's link and share handlers all refresh the shared list.
  computers.mockImplementation(async () => { await waiting; return [] })
  click('Back to start')
  await waitFor(() => expect(listen).toHaveBeenCalledTimes(2))
  expect(computers).toHaveBeenCalled()
  replace(session)
  expect(identify).toHaveBeenCalledOnce()
  expect(request).toHaveBeenCalledExactlyOnceWith('groups.list', {})
  await act(async () => { finish() })
  fireEvent.click(await screen.findByRole('tab', { name: 'Bots' }))
  await waitFor(() => expect(button('New Group')).toBeEnabled())
  expect(status).not.toHaveBeenCalled()
})

it.each(['profile', 'session', 'identity', 'source', 'reset', 'remount'])('drops a pending creation on %s change at Home', async change => {
  localStorage.setItem('mousse.sidebar.tab', 'chats')
  const { session, identify, status, create, replace, port, listen, unmount, plus } = await linkedCreation('lost')
  const next = {
    ...session,
    ...(change === 'profile' && { profileId: 'new' }),
    ...(change === 'session' && { sessionId: 'new' }),
    ...(change === 'identity' && { creation: { port: { ...port, displayName: 'Other' } } }),
  }
  identify.mockResolvedValue(next)
  if (change === 'source') vi.mocked(nativeGroups).mockReturnValue({ session: identify, listen })
  click('Back to start')
  if (change === 'reset' || change === 'remount') {
    await waitFor(() => expect(button('Check Group status')).toBeEnabled())
    if (change === 'reset') replace(session)
    else {
      unmount()
      renderApp({ plus })
    }
  }
  await waitFor(() => expect(button('New Group')).toBeEnabled())
  expect(screen.queryByText('Check Group status')).toBeNull()
  expect(status).not.toHaveBeenCalled()
  expect(create).toHaveBeenCalledOnce()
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
