import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { NO_ENGINE_MESSAGE } from '../../src/connection/noEngine'
import { bytesToBase64 } from '../../src/connection/speech'
import { sha256 } from '../../src/net/crypto'
import { plusUrl, setPlusAddress } from '../../src/plus/plusAddress'
import { App } from '../../src/ui/App'
import { createFakeConnection } from '../../src/ui/dev/fakeConnection'
import { createFakePlus } from '../../src/ui/dev/fakePlus'
import type { GroupsSource, Session } from '../../src/ui/groups/contract'
import { nativeGroups } from '../../src/ui/groups/native'
import { closeTopLayer } from '../../src/ui/state/backLayers'
import { groupCreationPreview } from './groupCreationPreview'
import { installMatchMedia, renderApp } from './helpers'
import { wholePage } from './whole'

vi.mock('../../src/ui/groups/native', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/ui/groups/native')>(),
  nativeGroups: vi.fn(),
}))
vi.mock('@capacitor/browser', () => ({ Browser: { open: vi.fn(async () => {}), close: vi.fn(async () => {}) } }))

beforeEach(() => {
  installMatchMedia()
  vi.mocked(nativeGroups).mockReset()
})

afterEach(() => setPlusAddress(''))

const button = (name: string) => screen.getByRole('button', { name })
const click = (name: string) => fireEvent.click(button(name))
const entry = () => screen.queryByRole('button', { name: 'Open Groups' })
const signIn = 'Sign in with Mousse ID'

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
  const answer = session.request
  const request = vi.spyOn(session, 'request')
  if (mode === 'channels only') session.creation = undefined
  vi.mocked(nativeGroups).mockReturnValue({ listen, session: identify })
  return {
    session, port, submit, create, answer, request, identify, listen, stop,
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
  if (action === 'New Group' && screen.queryByLabelText('Group name')) fillNames()
}

function fillNames() {
  fireEvent.change(screen.getByLabelText('Group name'), { target: { value: 'Studio' } })
  fireEvent.change(screen.getByLabelText('Your display name'), { target: { value: 'Mina' } })
}

it.each(['unlinked', 'no account API'])('creates privately from the first screen without admitting Home: %s', async mode => {
  const { port, create, request, listen, stop, change } = phone('private')
  if (port.kind !== 'private') throw new Error()
  const confirm = vi.spyOn(port, 'confirm')
  const { computers, plus, unmount } = start(mode === 'unlinked')
  const welcome = await screen.findByRole('button', { name: 'Open Groups' })
  expect(welcome).toHaveAccessibleDescription('Use your own server without signing in.')
  if (plus) expect(button(signIn)).toBeEnabled()
  change()
  expect(request).not.toHaveBeenCalled()

  await open()
  expect(screen.queryByRole('heading', { name: 'Settings' })).toBeNull()
  expect(screen.queryByRole('tab', { name: 'Groups' })).toBeNull()
  expect(screen.queryByText('Create Group')).toBeNull()
  fireEvent.change(screen.getByLabelText('Server link'), { target: { value: 'sample-value' } })
  click('Review server')
  await screen.findByText('team.example')
  expect(screen.getByText('AABB CCDD 1122 3344')).toBeVisible()
  expect(confirm).not.toHaveBeenCalled()
  click('Connect')
  await screen.findByLabelText('Your display name')
  fillNames()
  click('Create Group')
  await screen.findByText('Everyone in this Group')
  expect(screen.getByLabelText('Open #general')).toHaveAttribute('aria-current', 'true')
  expect(confirm).toHaveBeenCalledExactlyOnceWith('candidate')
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

it('opens a file of a message over its channel without signing in, and closes it with Back', async () => {
  const { session, request, answer } = phone()
  session.chat = true
  URL.createObjectURL = () => 'blob:notes'
  URL.revokeObjectURL = () => {}
  const bytes = new TextEncoder().encode('Twenty posters'), place = { groupId: 'group-0', channelId: 'lobby-0' }
  const file = { index: 0, name: 'Notes.txt', type: 'text/plain', size: String(bytes.length), sha256: Array.from(sha256(bytes), byte => byte.toString(16).padStart(2, '0')).join('') }
  request.mockImplementation((async (method: string, input: never) => {
    if (method === 'groups.open') return wholePage({ ...place, messages: [{ messageId: 'm1', sequence: '1', memberId: 'mina', text: 'The prices', files: [file] }] })
    if (method === 'groups.files.read') return { offset: '0', size: file.size, sha256: file.sha256, data: bytesToBase64(bytes), more: false }
    return answer(method as never, input)
  }) as typeof answer)
  start()
  await open()
  click('Create Group')
  fireEvent.click(await screen.findByRole('button', { name: 'Open Notes.txt, 14 B' }))
  expect(await screen.findByRole('dialog', { name: 'Notes.txt' })).toBeVisible()
  act(() => { closeTopLayer() })
  expect(screen.queryByRole('dialog', { name: 'Notes.txt' })).toBeNull()
  expect(screen.getByText('The prices')).toBeVisible()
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
  localStorage.setItem('mousse.sidebar.tab', 'groups')
  renderApp({ signedIn: mode === 'paired', plus: createFakePlus({ linked: mode === 'linked' }) })
  await screen.findByRole('tab', { name: 'Groups' })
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
  expect(create).toHaveBeenCalledOnce()
  click('Check status')
  await screen.findByText('Everyone in this Group')
  expect(create.mock.calls[1][0]).toEqual(create.mock.calls[0][0])
  expect(listen).toHaveBeenCalledOnce()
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

it('keeps saying why when private Groups cannot be opened again, and recovers', async () => {
  const { request, identify, availability } = phone()
  request.mockRejectedValueOnce({ code: 'offline' })
  start()
  fireEvent.click(await screen.findByRole('button', { name: 'Open Groups' }))
  const retry = 'Try loading Groups again'
  await screen.findByRole('button', { name: retry })
  // The connection changes while it is asked for again, which asks once more.
  const fails: (() => void)[] = []
  const pending = () => new Promise<never>((_, reject) => { fails.push(() => reject({ code: 'storage_unavailable' })) })
  identify.mockImplementationOnce(pending).mockImplementationOnce(pending)
  click(retry)
  availability(false)
  for (const fail of fails) {
    // Never the sign-in screen meanwhile: Groups would take its place again.
    expect(screen.getByText('Loading Groups…')).toBeVisible()
    expect(button('Back to start')).toBeEnabled()
    expect(screen.queryByRole('button', { name: signIn })).toBeNull()
    await act(async () => fail())
  }
  expect(fails).toHaveLength(2)
  expect(await screen.findByText(/could not read its saved Groups/)).toBeVisible()
  click(retry)
  expect(await screen.findByRole('button', { name: 'New Group' })).toBeEnabled()
  act(() => { closeTopLayer() })
  expect(await screen.findByRole('button', { name: 'Open Groups' })).toBeVisible()
})
