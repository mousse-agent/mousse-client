import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { forgetCommands } from '../../src/ui/groups/command'
import type { Request } from '../../src/ui/groups/contract'
import { GroupSheet } from '../../src/ui/groups/GroupSheet'
import { YourDevices } from '../../src/ui/groups/YourDevices'
import { atlas } from './atlas'

afterEach(() => { cleanup(); forgetCommands() })

it('lists this device first and the others by their ID, as the computer does, and revokes one via frozen opId', async () => {
  const group = atlas()
  const request = vi.fn()
    .mockResolvedValueOnce({
      groupId: group.groupId,
      devices: [
        { deviceId: '11223344556677889900aabbccddeeff', current: false, revoked: false },
        { deviceId: 'abcdef0123456789abcdef0123456789', current: true, revoked: false, addedAt: 1700000000 },
        { deviceId: 'deadbeef000000000000000000000000', current: false, revoked: true },
      ],
    })
    .mockRejectedValueOnce({ code: 'timeout' })
    .mockResolvedValueOnce({ state: 'committed', opId: 'op1', result: { revision: '9007199254740994' } })
    .mockResolvedValueOnce({
      groupId: group.groupId,
      devices: [
        { deviceId: 'abcdef0123456789abcdef0123456789', current: true, revoked: false, addedAt: 1700000000 },
      ],
    })

  render(<YourDevices profileId="p" group={group} request={request as unknown as Request} gone={vi.fn()} />)
  await screen.findByText('Device 11223344')
  expect([...document.querySelectorAll('.mg-row')].map(row => row.textContent)).toEqual([expect.stringMatching(/^This deviceAdded .*2023Revoke$/), 'Device 11223344Revoke'])

  fireEvent.click(screen.getByRole('button', { name: 'Revoke device 11223344' }))
  fireEvent.click(screen.getByRole('button', { name: 'Confirm: revoke device 11223344' }))
  const retry = await screen.findByRole('button', { name: 'Try again' })
  const revokeCall = request.mock.calls[1]
  expect(revokeCall[0]).toBe('groups.devices')
  expect(revokeCall[1]).toEqual({
    action: 'revoke',
    groupId: 'atlas',
    expectedRevision: group.revision,
    deviceId: '11223344556677889900aabbccddeeff',
    opId: expect.stringMatching(/^[0-9a-f]{32}$/),
  })

  fireEvent.click(retry)
  await waitFor(() => expect(request.mock.calls[2]).toEqual([
    'groups.commands.status',
    { groupId: 'atlas', opId: revokeCall[1].opId },
  ]))
  await waitFor(() => expect(screen.queryByText('Device 11223344')).toBeNull())
})

const THIS = 'abcdef0123456789abcdef0123456789'
const OTHER = '11223344556677889900aabbccddeeff'
const list = (groupId: string) => ({
  groupId,
  devices: [{ deviceId: THIS, current: true, revoked: false }, { deviceId: OTHER, current: false, revoked: false }],
  // A device that waits to be added: the phone has no action to approve it, so it is not shown.
  requests: [{ requestId: 'r1', comparison: '0123456789ab', expires: 1 }],
})

it.each(['unsupported', 'unknown_method', 'access_denied'])('shows nothing where the client refuses the list (%s)', async code => {
  const group = atlas()
  const request = vi.fn().mockRejectedValueOnce({ code })
  const { container } = render(<YourDevices profileId="p" group={group} request={request as unknown as Request} gone={vi.fn()} />)
  await waitFor(() => expect(container).toBeEmptyDOMElement())
  expect(request).toHaveBeenCalledOnce()
})

it('reads the list again after a failure that is not a refusal, and shows no waiting request', async () => {
  const group = atlas()
  const request = vi.fn().mockRejectedValueOnce({ code: 'timeout' }).mockResolvedValueOnce(list(group.groupId))
  render(<YourDevices profileId="p" group={group} request={request as unknown as Request} gone={vi.fn()} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Reload devices' }))
  expect(await screen.findByText('Device 11223344')).toBeInTheDocument()
  expect(screen.queryByText(/0123 4567/)).toBeNull()
  expect(screen.queryByRole('button', { name: /Approve|Add/ })).toBeNull()
})

it('keeps no list that answers for another Group, or that comes after it closed', async () => {
  const group = atlas()
  let answer!: (page: unknown) => void
  const request = vi.fn().mockResolvedValueOnce(list('elsewhere'))
  render(<YourDevices profileId="p" group={group} request={request as unknown as Request} gone={vi.fn()} />)
  await waitFor(() => expect(request).toHaveBeenCalledOnce())
  expect(screen.queryByText('Device 11223344')).toBeNull()
  cleanup()
  request.mockReturnValueOnce(new Promise(resolve => { answer = resolve }))
  render(<YourDevices profileId="p" group={group} request={request as unknown as Request} gone={vi.fn()} />)
  cleanup()
  await act(async () => answer(list(group.groupId)))
  expect(screen.queryByText('Device 11223344')).toBeNull()
})

it('says in plain words what removing this phone means, and lets the Group go once it is removed', async () => {
  const group = atlas()
  const gone = vi.fn()
  const request = vi.fn().mockResolvedValueOnce(list(group.groupId))
    .mockResolvedValueOnce({ groupId: group.groupId, revision: '9007199254740994' })
  render(<YourDevices profileId="p" group={group} request={request as unknown as Request} gone={gone} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Revoke this device' }))
  expect(screen.getByText(/takes this phone out of the Group/)).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Confirm: revoke this device' }))
  await waitFor(() => expect(gone).toHaveBeenCalledOnce())
  expect(request.mock.calls[1]).toEqual(['groups.devices', {
    action: 'revoke', groupId: 'atlas', expectedRevision: group.revision, deviceId: THIS, opId: expect.stringMatching(/^[0-9a-f]{32}$/),
  }])
  // The list is not read again as a device that is no longer in the Group.
  expect(request).toHaveBeenCalledTimes(2)
})

it('asks nothing about another device it removes, and lets the Group go when Try again confirms this phone was removed', async () => {
  const group = atlas()
  const gone = vi.fn()
  const request = vi.fn().mockResolvedValueOnce(list(group.groupId)).mockRejectedValueOnce({ code: 'timeout' })
    .mockResolvedValueOnce({ state: 'committed', opId: 'x', result: { revision: '9007199254740994' } })
  render(<YourDevices profileId="p" group={group} request={request as unknown as Request} gone={gone} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Revoke device 11223344' }))
  expect(screen.queryByText(/takes this phone out of the Group/)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  fireEvent.click(screen.getByRole('button', { name: 'Revoke this device' }))
  fireEvent.click(screen.getByRole('button', { name: 'Confirm: revoke this device' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Try again' }))
  await waitFor(() => expect(gone).toHaveBeenCalledOnce())
  expect(request.mock.calls[2]).toEqual(['groups.commands.status', { groupId: 'atlas', opId: request.mock.calls[1][1].opId }])
})

type Ask = (method: string, input?: unknown) => Promise<unknown>

function sheet(request: Ask) {
  const group = atlas()
  const reload = vi.fn()
  const show = vi.fn()
  const refresh = vi.fn()
  const ask = ((method: string, input: unknown) =>
    (method === 'groups.features' ? Promise.resolve({ methods: [] }) : request(method, input))) as Request
  render(<GroupSheet summary={group} target={{ groupId: group.groupId }} create={vi.fn()}
    directory={{ sessionVersion: 1, version: 1, readVersion: 0, groups: [group], status: 'ready', refresh, revalidate: vi.fn(), current: () => true, canWrite: () => true,
      session: { profileId: 'p', sessionId: 's', writable: true, manage: true, request: ask } }}
    show={show} reload={reload} />)
  return { reload, show, refresh }
}

it('shows Your devices on Group info of a private Group too, and closes it once this phone is removed there', async () => {
  let devices = 0
  const request: Ask = method => {
    if (method === 'groups.info') return Promise.resolve(atlas())
    if (method === 'groups.pending.list') return Promise.resolve({ groupId: 'atlas', requests: [] })
    if (method === 'groups.devices') return Promise.resolve(++devices > 1 ? { groupId: 'atlas', revision: '9007199254740994' } : list('atlas'))
    return Promise.reject({ code: 'timeout' })
  }
  // A private Group: the session has no hosted port.
  const { show, refresh } = sheet(request)
  fireEvent.click(await screen.findByRole('button', { name: 'Revoke this device' }))
  fireEvent.click(screen.getByRole('button', { name: 'Confirm: revoke this device' }))
  await waitFor(() => expect(show).toHaveBeenCalledWith())
  expect(refresh).toHaveBeenCalled()
})

it('opens nothing more of a Group after this phone was removed from it elsewhere, and does not ask for it again', async () => {
  const request = vi.fn((_method: string, _input?: unknown): Promise<unknown> => Promise.reject({ code: 'access_denied' }))
  const { reload } = sheet(request)
  await waitFor(() => expect(reload).toHaveBeenCalledWith(undefined, 'You no longer have access.'))
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
  expect(request.mock.calls.filter(([m]) => m === 'groups.info')).toHaveLength(1)
  expect(request.mock.calls.some(([m]) => m === 'groups.devices')).toBe(false)
  expect(screen.queryByRole('region', { name: 'Your devices' })).toBeNull()
  expect(screen.queryByRole('switch')).toBeNull()
})
