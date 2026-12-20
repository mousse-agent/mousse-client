import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Availability, Changed, GroupsSource, GroupSummary, Request } from '../../src/ui/groups/contract'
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

it('permanently invalidates captured requests before reconnect starts its list read', async () => {
  let availability!: (event: Availability) => void
  let resume!: () => void
  const request = vi.fn().mockResolvedValueOnce({ groups: [group] })
    .mockImplementationOnce(() => new Promise(resolve => { resume = () => resolve({ groups: [group] }) }))
  const source: GroupsSource = {
    session: async () => ({ profileId: 'p', sessionId: 's', writable: true, request: request as Request }),
    listen: async (_, __, update) => { availability = update; return () => {} },
  }
  const { result } = renderHook(() => useGroups(true, source))
  await waitFor(() => expect(result.current?.canWrite()).toBe(true))
  const previous = result.current!
  const mute = () => previous.session.request('groups.channels.mute', {
    groupId: 'a', channelId: 'g', opId: 'operation', muted: true,
  })
  act(() => {
    availability({ sessionId: 's', writable: false })
    availability({ sessionId: 's', writable: true })
    expect(previous.current()).toBe(false)
    expect(previous.canWrite()).toBe(false)
  })
  expect(result.current?.canWrite()).toBe(false)
  await expect(mute()).rejects.toMatchObject({ code: 'offline' })
  await act(async () => { resume() })
  expect(result.current?.canWrite()).toBe(true)
  await expect(mute()).rejects.toMatchObject({ code: 'offline' })
  expect(request.mock.calls).toEqual([['groups.list', {}], ['groups.list', {}]])
})

it('hides Groups without a compatible session', async () => {
  const source = { session: vi.fn(async () => undefined), listen: async () => () => {} }
  const { result } = renderHook(() => useGroups(true, source))
  await waitFor(() => expect(source.session).toHaveBeenCalledOnce())
  expect(result.current).toBeUndefined()
})

it('lets manage commands through without the edit flag, but not other edits', async () => {
  const request = vi.fn().mockResolvedValueOnce({ groups: [group] }).mockResolvedValue({ revision: '1' })
  const source: GroupsSource = {
    session: async () => ({ profileId: 'p', sessionId: 's', writable: false, manage: true, request: request as Request }),
    listen: async () => () => {},
  }
  const { result } = renderHook(() => useGroups(true, source))
  await waitFor(() => expect(result.current?.status).toBe('ready'))
  const { session } = result.current!
  await expect(session.request('groups.leave', { groupId: 'a', opId: 'o', expectedRevision: '1' })).resolves.toEqual({ revision: '1' })
  await expect(session.request('groups.permissions', {
    groupId: 'a', opId: 'o', expectedRevision: '1', membersCanAddChannels: true, membersCanInvite: true,
  })).rejects.toEqual({ code: 'offline' })
})

it('revalidates a hosted creation through all 60 one-Group pages', async () => {
  const request = vi.fn(async (_method: string, { cursor }: { cursor?: string }) => {
    const index = Number(cursor ?? 0)
    return {
      groups: [{ ...group, groupId: String(index) }],
      ...(index < 59 && { next: String(index + 1) }),
    }
  })
  const source: GroupsSource = {
    async session() {
      return {
        profileId: 'p', sessionId: 's', writable: false, request: request as unknown as Request,
        creation: { port: {
          kind: 'hosted', usage: async () => ({ used: 60, limit: 60 }),
          'groups.create': vi.fn(), 'groups.cancel': vi.fn(),
        } },
      }
    },
    listen: async () => () => {},
  }
  const { result } = renderHook(() => useGroups(true, source))
  await waitFor(() => expect(result.current?.status).toBe('ready'))
  await act(async () => {
    const fresh = await result.current!.revalidate()
    expect(fresh?.groups).toHaveLength(60)
    expect(fresh?.groups.at(-1)?.groupId).toBe('59')
  })
  expect(request).toHaveBeenCalledTimes(120)
})
