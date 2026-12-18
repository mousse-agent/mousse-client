import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { JoinRequests } from '../../src/ui/groups/JoinRequests'
import { forgetCommands } from '../../src/ui/groups/command'
import type { Request } from '../../src/ui/groups/contract'
import { atlas } from './atlas'

afterEach(() => { cleanup(); forgetCommands() })

const list = (requests: { requestId: string; displayName: string; comparison: string }[]) => ({ groupId: 'atlas', requests })
const sam = { requestId: 'r1', displayName: 'Sam', comparison: '0a1b2c' }

function open(request: ReturnType<typeof vi.fn>, role: 'owner' | 'member' = 'owner') {
  render(<JoinRequests profileId="p" group={{ ...atlas(), role }} request={request as unknown as Request} />)
}

it('lists requests with their code and approves with the Group revision', async () => {
  const request = vi.fn().mockResolvedValueOnce(list([sam])).mockResolvedValueOnce({ revision: '9007199254740994' })
    .mockResolvedValueOnce(list([]))
  open(request)
  expect(await screen.findByText('0a1b2c')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Approve Sam' }))
  await waitFor(() => expect(request).toHaveBeenCalledWith('groups.pending.decide', {
    groupId: 'atlas', requestId: 'r1', approve: true, expectedRevision: '9007199254740993',
    opId: expect.stringMatching(/^[0-9a-f]{32}$/),
  }))
  expect(await screen.findByText('No one is waiting to join.')).toBeInTheDocument()
})

it('checks the command status and retries with the same opId after a lost reply', async () => {
  const request = vi.fn().mockResolvedValueOnce(list([sam])).mockRejectedValueOnce({ code: 'access_denied' })
  open(request)
  fireEvent.click(await screen.findByRole('button', { name: 'Decline Sam' }))
  const first = await waitFor(() => request.mock.calls.find(c => c[0] === 'groups.pending.decide')![1])
  cleanup()
  request.mockResolvedValueOnce(list([sam]))
    .mockRejectedValueOnce({ code: 'unknown_operation' })
    .mockResolvedValueOnce({ revision: '9007199254740994' })
    .mockResolvedValueOnce(list([]))
  open(request)
  fireEvent.click(await screen.findByRole('button', { name: 'Try again' }))
  await waitFor(() => expect(request).toHaveBeenCalledWith('groups.commands.status', { groupId: 'atlas', opId: first.opId }))
  await waitFor(() => expect(request.mock.calls.filter(c => c[0] === 'groups.pending.decide')[1][1]).toEqual(first))
  expect(screen.queryByRole('button', { name: 'Approve Sam' })).toBeNull()
})

it('is not shown to members', () => {
  const request = vi.fn()
  open(request, 'member')
  expect(request).not.toHaveBeenCalled()
  expect(screen.queryByText('Join requests')).toBeNull()
})

it('unlocks the queue when another admin already decided the request', async () => {
  const request = vi.fn().mockResolvedValueOnce(list([sam, { ...sam, requestId: 'r2', displayName: 'Lee' }]))
    .mockRejectedValueOnce({ code: 'not_found' })
    .mockResolvedValueOnce({ ...atlas(), revision: '9007199254740995' })
    .mockResolvedValueOnce(list([{ ...sam, requestId: 'r2', displayName: 'Lee' }]))
  open(request)
  fireEvent.click(await screen.findByRole('button', { name: 'Approve Sam' }))
  expect(await screen.findByRole('button', { name: 'Approve Lee' })).toBeEnabled()
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
  expect(screen.queryByText('Sam')).toBeNull()
  request.mockResolvedValueOnce({ revision: '9007199254740996' }).mockResolvedValueOnce(list([]))
  fireEvent.click(screen.getByRole('button', { name: 'Approve Lee' }))
  await waitFor(() => expect(request).toHaveBeenCalledWith('groups.pending.decide', expect.objectContaining({ requestId: 'r2', expectedRevision: '9007199254740995' })))
})
