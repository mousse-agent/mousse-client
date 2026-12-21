import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { forgetCommands } from '../../src/ui/groups/command'
import type { Request } from '../../src/ui/groups/contract'
import { YourDevices } from '../../src/ui/groups/YourDevices'
import { atlas } from './atlas'

afterEach(() => { cleanup(); forgetCommands() })

it('lists hosted devices with short ID and optional date added, then revokes via frozen opId', async () => {
  const group = atlas()
  const request = vi.fn()
    .mockResolvedValueOnce({
      groupId: group.groupId,
      devices: [
        { deviceId: 'abcdef0123456789abcdef0123456789', current: true, revoked: false, addedAt: 1700000000 },
        { deviceId: '11223344556677889900aabbccddeeff', current: false, revoked: false },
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

  render(<YourDevices profileId="p" group={group} request={request as unknown as Request} />)
  expect(await screen.findByText('abcdef01')).toBeInTheDocument()
  expect(screen.getByText(/\(this device\)/)).toBeInTheDocument()
  expect(screen.getByText(/Added /)).toBeInTheDocument()
  expect(screen.getByText('11223344')).toBeInTheDocument()
  expect(screen.queryByText('deadbeef')).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: 'Revoke 11223344' }))
  fireEvent.click(screen.getByRole('button', { name: 'Confirm revoke 11223344' }))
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
  await waitFor(() => expect(screen.queryByText('11223344')).toBeNull())
})
