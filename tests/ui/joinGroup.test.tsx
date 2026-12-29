import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { JoinGroupSheet, forgetJoins, forgetJoinsInMemoryOnly } from '../../src/ui/groups/JoinGroupSheet'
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

it('has the keyboard change nothing in a link', async () => {
  open(vi.fn())
  const field = await screen.findByRole('textbox', { name: 'Invite link' })
  expect(field).toHaveAttribute('autocapitalize', 'none')
  expect(field).toHaveAttribute('autocorrect', 'off')
  expect(field).toHaveAttribute('spellcheck', 'false')
})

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

it('only offers Check status after Apply again times out', async () => {
  const request = vi.fn().mockResolvedValueOnce(preview).mockRejectedValueOnce({ code: 'timeout' })
  open(request)
  const input = await apply(request)
  request.mockResolvedValueOnce({ operationId: input.operationId, state: 'retry' }).mockRejectedValueOnce({ code: 'timeout' })
  fireEvent.click(await screen.findByRole('button', { name: 'Check status' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Apply again' }))
  expect(await screen.findByRole('button', { name: 'Check status' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Apply again' })).toBeNull()
})

it('keeps the invite form after a preview failure and reuses the ID when nothing was journaled', async () => {
  const request = vi.fn().mockRejectedValueOnce({ code: 'timeout' })
  open(request)
  fireEvent.change(await screen.findByRole('textbox', { name: 'Invite link' }), { target: { value: 'mousse://join/abc' } })
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
  expect(await screen.findByRole('button', { name: 'Continue' })).toBeEnabled()
  expect(screen.queryByRole('button', { name: 'Check status' })).toBeNull()
  cleanup()
  request.mockReset()
  request.mockResolvedValueOnce(preview).mockRejectedValueOnce({ code: 'timeout' })
  open(request)
  const input = await apply(request)
  request.mockRejectedValueOnce({ code: 'unknown_operation' })
  fireEvent.click(await screen.findByRole('button', { name: 'Check status' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Ask to join' }))
  await waitFor(() => expect(request).toHaveBeenLastCalledWith('groups.join', input))
})

it('keeps the restored invite field editable until Apply again', async () => {
  const request = vi.fn().mockResolvedValueOnce(preview).mockRejectedValueOnce({ code: 'timeout' })
  open(request)
  const input = await apply(request)
  cleanup()
  forgetJoinsInMemoryOnly()
  request.mockResolvedValueOnce({ operationId: input.operationId, state: 'retry' })
  open(request)
  const field = await screen.findByRole('textbox', { name: 'Invite link' })
  fireEvent.change(field, { target: { value: 'm' } })
  expect(screen.getByRole('textbox', { name: 'Invite link' })).toHaveValue('m')
  fireEvent.change(field, { target: { value: 'mousse://join/abc' } })
  request.mockResolvedValueOnce(pending(input.operationId))
  fireEvent.click(screen.getByRole('button', { name: 'Apply again' }))
  await waitFor(() => expect(request).toHaveBeenLastCalledWith('groups.join', input))
})

it('asks for the original link again when Apply again gets id_conflict', async () => {
  const request = vi.fn().mockResolvedValueOnce(preview).mockRejectedValueOnce({ code: 'timeout' })
  open(request)
  const input = await apply(request)
  cleanup()
  forgetJoinsInMemoryOnly()
  request.mockResolvedValueOnce({ operationId: input.operationId, state: 'retry' })
  open(request)
  fireEvent.change(await screen.findByRole('textbox', { name: 'Invite link' }), { target: { value: 'mousse://join/wrong' } })
  request.mockRejectedValueOnce({ code: 'id_conflict' })
  fireEvent.click(screen.getByRole('button', { name: 'Apply again' }))
  expect(await screen.findByText('This is not the link you used before. Paste the original invite link.')).toBeInTheDocument()
  fireEvent.change(screen.getByRole('textbox', { name: 'Invite link' }), { target: { value: 'mousse://join/abc' } })
  request.mockResolvedValueOnce(pending(input.operationId))
  fireEvent.click(screen.getByRole('button', { name: 'Apply again' }))
  await waitFor(() => expect(request).toHaveBeenLastCalledWith('groups.join', input))
})

it('says plainly that a link to a server this phone does not know yet ends there, and sends nothing else', async () => {
  const request = vi.fn().mockRejectedValueOnce({ code: 'trust_failed' })
  open(request)
  fireEvent.change(await screen.findByRole('textbox', { name: 'Invite link' }), { target: { value: 'mousse://spaces/device#msd2_abc' } })
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
  expect(await screen.findByText('This phone doesn’t know this server, or its identity changed. Nothing was sent.')).toBeVisible()
  expect(request.mock.calls).toEqual([['groups.join.preview', { locator: 'mousse://spaces/device#msd2_abc' }]])
  expect(screen.queryByRole('button', { name: 'Add this phone' })).toBeNull()
  expect(localStorage.getItem('mousse.groups.join.p')).toBeNull()
  expect(localStorage.getItem('mousse.groups.device.p')).toBeNull()
})

it('keeps the join and its status when the server’s address now leads somewhere it was not trusted at', async () => {
  const request = vi.fn().mockResolvedValueOnce(preview).mockRejectedValueOnce({ code: 'blocked_address' })
  open(request)
  const input = await apply(request)
  expect(await screen.findByText(/leads somewhere this phone was not told to trust, so Mousse did not connect/)).toBeVisible()
  // Asked before under this ID, perhaps: only its status goes next, never another join.
  request.mockResolvedValueOnce(pending(input.operationId))
  fireEvent.click(await screen.findByRole('button', { name: 'Check status' }))
  expect(await screen.findByText(/0a1b/)).toBeVisible()
  expect(request.mock.calls.map(call => call[0])).toEqual(['groups.join.preview', 'groups.join', 'groups.join.status'])
})
