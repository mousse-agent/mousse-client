import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { JoinGroupSheet, forgetJoins } from '../../src/ui/groups/JoinGroupSheet'
import type { Request } from '../../src/ui/groups/contract'

afterEach(() => { cleanup(); forgetJoins() })

const preview = { kind: 'standalone', host: 'https://spaces.example', fingerprint: 'ab'.repeat(32), expires: 1 }
const pending = (operationId: string) => ({ operationId, state: 'pending', comparison: '0a1b2c', expires: 2 })

function open(request: ReturnType<typeof vi.fn>) {
  const joined = vi.fn()
  render(<JoinGroupSheet profileId="p" request={request as unknown as Request} close={vi.fn()} joined={joined} />)
  return joined
}

async function apply(request: ReturnType<typeof vi.fn>) {
  fireEvent.change(await screen.findByRole('textbox', { name: 'Invite link' }), { target: { value: 'mousse://join/abc' } })
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
  expect(await screen.findByText('https://spaces.example')).toBeInTheDocument()
  fireEvent.change(screen.getByRole('textbox', { name: 'Your name in this Group' }), { target: { value: 'Jo' } })
  fireEvent.click(screen.getByRole('button', { name: 'Ask to join' }))
  await waitFor(() => expect(request).toHaveBeenCalledWith('groups.join', {
    operationId: expect.stringMatching(/^[0-9a-f]{32}$/), locator: 'mousse://join/abc', displayName: 'Jo',
  }))
  return request.mock.calls.find(c => c[0] === 'groups.join')![1]
}

it('previews the invite, asks to join and shows the comparison code', async () => {
  const request = vi.fn().mockResolvedValueOnce(preview)
    .mockImplementationOnce(async (_: string, input: { operationId: string }) => pending(input.operationId))
  open(request)
  await apply(request)
  expect(await screen.findByText('0a1b2c')).toBeInTheDocument()
})

it('applies again with the same operation ID and input only when the status says retry', async () => {
  const request = vi.fn().mockResolvedValueOnce(preview).mockRejectedValueOnce({ code: 'uncertain' })
  open(request)
  const input = await apply(request)
  request.mockResolvedValueOnce({ operationId: input.operationId, state: 'retry' })
  fireEvent.click(await screen.findByRole('button', { name: 'Check status' }))
  await waitFor(() => expect(request).toHaveBeenLastCalledWith('groups.join.status', { operationId: input.operationId }))
  expect(screen.queryByRole('button', { name: 'Ask to join' })).toBeNull()
  request.mockResolvedValueOnce(pending(input.operationId))
  fireEvent.click(await screen.findByRole('button', { name: 'Apply again' }))
  await waitFor(() => expect(request).toHaveBeenLastCalledWith('groups.join', input))
})

it('keeps the operation across a remount and opens the Group once joined', async () => {
  const request = vi.fn().mockResolvedValueOnce(preview)
    .mockImplementationOnce(async (_: string, input: { operationId: string }) => pending(input.operationId))
  open(request)
  const input = await apply(request)
  cleanup()
  request.mockResolvedValueOnce({ operationId: input.operationId, state: 'joined', groupId: 'g1', memberId: 'm', channelId: 'c1' })
  const joined = open(request)
  await waitFor(() => expect(request).toHaveBeenLastCalledWith('groups.join.status', { operationId: input.operationId }))
  await waitFor(() => expect(joined).toHaveBeenCalledWith('g1', 'c1'))
})
