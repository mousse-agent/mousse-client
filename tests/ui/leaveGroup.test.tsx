import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { LeaveGroup, UnfinishedDepartures } from '../../src/ui/groups/LeaveGroup'
import { forgetCommands } from '../../src/ui/groups/command'
import type { Request } from '../../src/ui/groups/contract'
import { atlas } from './atlas'

afterEach(() => { cleanup(); forgetCommands() })

function open(request: ReturnType<typeof vi.fn>, role: 'owner' | 'member' = 'member') {
  const gone = vi.fn()
  render(<LeaveGroup profileId="p" group={{ ...atlas(), role }} request={request as unknown as Request} gone={gone} />)
  return gone
}

it('lets a member leave after confirming, with the Group revision', async () => {
  const request = vi.fn().mockResolvedValueOnce({ revision: '9007199254740994' })
  const gone = open(request)
  expect(screen.queryByRole('button', { name: 'Delete Group' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Leave Group' }))
  expect(request).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Leave Atlas' }))
  await waitFor(() => expect(request).toHaveBeenCalledWith('groups.leave', {
    groupId: 'atlas', expectedRevision: '9007199254740993', opId: expect.stringMatching(/^[0-9a-f]{32}$/),
  }))
  await waitFor(() => expect(gone).toHaveBeenCalled())
})

it('lets only the owner delete, and finishes from the command status after a lost reply', async () => {
  const request = vi.fn().mockRejectedValueOnce({ code: 'timeout' })
  const gone = open(request, 'owner')
  expect(screen.queryByRole('button', { name: 'Leave Group' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Delete Group' }))
  fireEvent.click(screen.getByRole('button', { name: 'Delete Atlas' }))
  const sent = await waitFor(() => request.mock.calls.find(c => c[0] === 'groups.delete')![1])
  request.mockResolvedValueOnce({ opId: sent.opId, state: 'committed', result: { revision: '9007199254740994' } })
  fireEvent.click(await screen.findByRole('button', { name: 'Try again' }))
  await waitFor(() => expect(request).toHaveBeenLastCalledWith('groups.commands.status', { groupId: 'atlas', opId: sent.opId }))
  await waitFor(() => expect(gone).toHaveBeenCalled())
  expect(request.mock.calls.filter(c => c[0] === 'groups.delete')).toHaveLength(1)
})

it('confirms a lost departure after its Group has left the list', async () => {
  const request = vi.fn().mockRejectedValueOnce({ code: 'timeout' })
  open(request)
  fireEvent.click(screen.getByRole('button', { name: 'Leave Group' }))
  fireEvent.click(screen.getByRole('button', { name: 'Leave Atlas' }))
  const sent = await waitFor(() => request.mock.calls.find(c => c[0] === 'groups.leave')![1])
  await screen.findByRole('button', { name: 'Try again' })
  cleanup()
  const refresh = vi.fn()
  render(<UnfinishedDepartures profileId="other" listed={[]} request={request as unknown as Request} refresh={refresh} />)
  expect(screen.queryByText('Leaving Atlas is not confirmed yet.')).toBeNull()
  cleanup()
  render(<UnfinishedDepartures profileId="p" listed={[]} request={request as unknown as Request} refresh={refresh} />)
  expect(screen.getByText('Leaving Atlas is not confirmed yet.')).toBeInTheDocument()
  request.mockResolvedValueOnce({ opId: sent.opId, state: 'committed', result: { revision: '2' } })
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  await waitFor(() => expect(refresh).toHaveBeenCalled())
  expect(request).toHaveBeenLastCalledWith('groups.commands.status', { groupId: 'atlas', opId: sent.opId })
})
