import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Changed, GroupsSource, GroupSummary, Request } from '../../src/ui/groups/contract'
import { useGroups } from '../../src/ui/groups/useGroups'

afterEach(cleanup)

const group: GroupSummary = {
  groupId: 'a', name: 'Atlas', role: 'owner', revision: '9007199254740993', myMemberId: 'm',
  membersCanAddChannels: true, membersCanInvite: false,
  channels: [{ channelId: 'g', name: 'general', isGeneral: true, unread: 1 }],
}

it('paginates, invalidates immediately and discards a late page after switching profiles', async () => {
  let change!: (event: Changed) => void
  let reset!: () => void
  let finish!: (page: { groups: GroupSummary[] }) => void
  let profileId = 'first'
  const stop = vi.fn()
  const request = vi.fn()
    .mockResolvedValueOnce({ groups: [group], next: 'more' })
    .mockResolvedValueOnce({ groups: [{ ...group, groupId: 'b' }] })
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    .mockResolvedValueOnce({ groups: [] })
  const source: GroupsSource = {
    session: async () => ({ profileId, sessionId: profileId, writable: true, request: request as Request }),
    listen: async (changed, switched) => {
      change = changed
      reset = switched
      return stop
    },
  }
  const { result, unmount } = renderHook(() => useGroups(true, source))
  await waitFor(() => expect(result.current?.groups).toHaveLength(2))
  expect(request).toHaveBeenLastCalledWith('groups.list', { cursor: 'more' })
  const first = result.current!
  act(() => change({ groupId: 'a', revision: '9007199254740994', state: 'changed', unread: 0 }))
  expect(first.current()).toBe(false)
  expect(result.current?.groups).toEqual([])
  profileId = 'second'
  act(reset)
  await waitFor(() => expect(result.current?.status).toBe('ready'))
  await act(async () => finish({ groups: [group] }))
  expect(result.current?.session.profileId).toBe('second')
  expect(result.current?.groups).toEqual([])
  unmount()
  expect(stop).toHaveBeenCalledOnce()
})

it('hides Groups without a compatible session', async () => {
  const source = { session: vi.fn(async () => undefined), listen: async () => () => {} }
  const { result } = renderHook(() => useGroups(true, source))
  await waitFor(() => expect(source.session).toHaveBeenCalledOnce())
  expect(result.current).toBeUndefined()
})
