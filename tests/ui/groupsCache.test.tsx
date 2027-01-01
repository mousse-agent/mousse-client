import { act, cleanup, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { bindGroupsScope, cachedGroups, chatKey, detailsKey, GROUPS_LIST_KEY, groupsScopeOf, savedChat, type CachedGroups } from '../../src/connection/groupsCache'
import { ChannelChat } from '../../src/ui/groups/ChannelChat'
import type { Changed, GroupInfo, GroupSummary, GroupsSource, Message, Session } from '../../src/ui/groups/contract'
import { nativeGroups } from '../../src/ui/groups/native'
import { useGroups, type Directory } from '../../src/ui/groups/useGroups'
import { copyOf, wholePage } from './whole'

vi.mock('../../src/ui/groups/native', () => ({ nativeGroups: vi.fn() }))

let profile = 0
// Hooks of earlier tests would check their own sign-in again on a return to the app, and forget this one's Groups.
afterEach(cleanup)
beforeEach(() => {
  vi.mocked(nativeGroups).mockReset()
  profile += 1
})

const group = (groupId: string, channels = ['general']): GroupSummary => ({
  groupId, name: `Group ${groupId}`, revision: '1', myMemberId: 'me', role: 'member', membersCanAddChannels: true, membersCanInvite: true,
  channels: channels.map(channelId => ({ channelId, name: channelId, isGeneral: channelId === 'general', unread: 0 })),
})
const message = (n: number): Message => ({ messageId: `id${n}`, sequence: String(n), memberId: 'me', text: `m${n}` })
const never = () => new Promise<never>(() => {})
const savedDetails = (groupId: string, channelId: string): CachedGroups => {
  const info = { ...group(groupId), retentionDays: 30, members: [], bots: [] } as GroupInfo
  return { kind: 'details', group: info, channel: { ...info.channels[0]!, channelId, groupId, revision: '1', memberIds: [], botIds: [], canManage: false, adminsOnly: false, muted: false }, savedAt: 1 }
}

/** The phone's own Groups source, signed in as `profileId`, whose list answers with `list()`. */
function phone(profileId: string, list: () => Promise<{ groups: GroupSummary[] }>, session: () => Promise<Session | undefined> = async () => ({
  profileId, sessionId: `s-${profileId}`, writable: true,
  request: ((method: string) => method === 'groups.list' ? list() : never()) as Session['request'],
})) {
  let notify!: (event: Changed) => void
  const source: GroupsSource = { session, listen: async (change) => { notify = change; return () => {} } }
  vi.mocked(nativeGroups).mockReturnValue(source)
  return { change: (event: Changed) => act(() => notify(event)) }
}

const names = (directory?: Directory) => directory?.groups.map(g => g.groupId)

async function opened(profileId: string, groups: GroupSummary[]) {
  phone(profileId, async () => ({ groups }))
  const hook = renderHook(() => useGroups(true))
  await waitFor(() => expect(hook.result.current?.status).toBe('ready'))
  return hook
}

it('shows the saved Groups at once on reopen, unchangeable until the computer answers', async () => {
  const me = `p${profile}`
  ;(await opened(me, [group('g1')])).unmount()
  phone(me, never)
  const { result } = renderHook(() => useGroups(true))
  await waitFor(() => expect(names(result.current)).toEqual(['g1']))
  expect(result.current?.status).toBe('loading')
  expect(result.current?.canWrite()).toBe(false)
})

it('never shows the Groups of another sign-in, and forgets them', async () => {
  const alice = `alice${profile}`, bob = `bob${profile}`
  ;(await opened(alice, [group('g1')])).unmount()
  phone(bob, never)
  const asBob = renderHook(() => useGroups(true))
  await waitFor(() => expect(asBob.result.current?.status).toBe('loading'))
  expect(names(asBob.result.current)).toEqual([])
  asBob.unmount()
  phone(alice, never)
  const asAlice = renderHook(() => useGroups(true))
  await waitFor(() => expect(asAlice.result.current?.status).toBe('loading'))
  expect(names(asAlice.result.current)).toEqual([])
})

it('saves the numbers a live word brought, so one read elsewhere does not come back without a connection', async () => {
  const me = `p${profile}`
  const counting = (unread: number) => ({ ...group('g1'), channels: [{ ...group('g1').channels[0]!, unread }] })
  let unread = 3
  const { change } = phone(me, never, async () => ({
    profileId: me, sessionId: `s-${me}`, writable: true,
    request: ((method: string) => method === 'groups.list' ? Promise.resolve({ groups: [counting(3)] })
      : method === 'groups.info' ? Promise.resolve({ ...counting(unread), retentionDays: 30, members: [], bots: [] }) : never()) as Session['request'],
  }))
  const first = renderHook(() => useGroups(true))
  const shown = (directory?: Directory) => directory?.groups[0]?.channels[0]?.unread
  await waitFor(() => expect(first.result.current?.status).toBe('ready'))
  expect(shown(first.result.current)).toBe(3)
  unread = 0
  await change({ groupId: 'g1', channelId: 'general', reason: 'read', place: '9.0', maxRead: '3' } as Changed)
  await waitFor(() => expect(shown(first.result.current)).toBe(0))
  first.unmount()
  phone(me, never)
  const again = renderHook(() => useGroups(true))
  await waitFor(() => expect(names(again.result.current)).toEqual(['g1']))
  expect(shown(again.result.current)).toBe(0)
})

it('forgets the saved Groups on sign-out', async () => {
  const me = `p${profile}`
  ;(await opened(me, [group('g1')])).unmount()
  const signedOut = vi.fn(() => Promise.reject({ code: 'closed' }))
  phone(me, never, signedOut)
  const out = renderHook(() => useGroups(true))
  await waitFor(() => expect(signedOut).toHaveBeenCalled())
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  out.unmount()
  phone(me, never)
  const { result } = renderHook(() => useGroups(true))
  await waitFor(() => expect(result.current?.status).toBe('loading'))
  expect(names(result.current)).toEqual([])
})

it('drops a Group whose access was refused, and its messages, from what shows next time', async () => {
  const me = `p${profile}`
  phone(me, async () => ({ groups: [group('g1'), group('g2')] }))
  const first = renderHook(() => useGroups(true))
  await waitFor(() => expect(first.result.current?.status).toBe('ready'))
  const scope = groupsScopeOf(first.result.current!.session.request)!
  scope.write(chatKey('g1', 'general'), savedChat(copyOf([message(1)]), 1))
  scope.write(detailsKey('g1', 'general'), savedDetails('g1', 'general'))
  scope.write(detailsKey('g2', 'general'), savedDetails('g2', 'general'))
  first.unmount()
  const again = phone(me, never)
  const second = renderHook(() => useGroups(true))
  await waitFor(() => expect(names(second.result.current)).toEqual(['g1', 'g2']))
  again.change({ groupId: 'g1', reason: 'ended', error: 'access_denied' } as Changed)
  second.unmount()
  phone(me, never)
  const third = renderHook(() => useGroups(true))
  await waitFor(() => expect(names(third.result.current)).toEqual(['g2']))
  expect(scope.peek(chatKey('g1', 'general'))).toBeUndefined()
  expect(scope.peek(detailsKey('g1', 'general'))).toBeUndefined()
  expect(scope.peek(detailsKey('g2', 'general'))).toBeDefined()
})

it('drops the saved messages of a channel gone from the whole list', async () => {
  const me = `p${profile}`
  let groups = [group('g1', ['general', 'side'])]
  phone(me, async () => ({ groups }))
  const { result } = renderHook(() => useGroups(true))
  await waitFor(() => expect(result.current?.status).toBe('ready'))
  const scope = groupsScopeOf(result.current!.session.request)!
  scope.write(chatKey('g1', 'side'), savedChat(copyOf([message(1)]), 1))
  scope.write(chatKey('g1', 'general'), savedChat(copyOf([message(2)]), 1))
  scope.write(detailsKey('g1', 'side'), savedDetails('g1', 'side'))
  scope.write(detailsKey('g1', 'general'), savedDetails('g1', 'general'))
  groups = [group('g1', ['general'])]
  await act(async () => { result.current!.refresh() })
  await waitFor(() => expect(scope.peek(chatKey('g1', 'side'))).toBeUndefined())
  expect(scope.peek(detailsKey('g1', 'side'))).toBeUndefined()
  expect(scope.peek(chatKey('g1', 'general'))).toBeDefined()
  expect(scope.peek(detailsKey('g1', 'general'))).toBeDefined()
})

it('a channel shows its saved messages at once, then joins the answer to them without repeats', async () => {
  const me = `p${profile}`
  let answer!: (page: unknown) => void
  phone(me, async () => ({ groups: [group('g1')] }))
  const { result } = renderHook(() => useGroups(true))
  await waitFor(() => expect(result.current?.status).toBe('ready'))
  const directory = result.current!
  groupsScopeOf(directory.session.request)!.write(chatKey('g1', 'general'), savedChat(copyOf([message(1), message(2)]), 1))
  const original = directory.session.request
  const request = ((method: string, input: unknown) => method === 'groups.open'
    ? new Promise(resolve => { answer = resolve as (page: unknown) => void })
    : original(method as never, input as never)) as Session['request']
  // The chat reads the scope of the request it is given (GroupSheet passes the directory's own).
  const scoped = request
  bindGroupsScope(scoped, groupsScopeOf(original)!)
  const info = { ...group('g1'), retentionDays: 30, members: [], bots: [] } as GroupInfo
  const channel = { ...info.channels[0], groupId: 'g1', revision: '1', memberIds: [], botIds: [], canManage: false, adminsOnly: false, muted: false }
  render(<ChannelChat group={info} channel={channel} request={scoped} writable={false} />)
  expect(screen.getByText('m1')).toBeTruthy()
  expect(screen.getByText('m2')).toBeTruthy()
  await act(async () => answer(wholePage({ groupId: 'g1', channelId: 'general', messages: [message(2), message(3)] })))
  await waitFor(() => expect(screen.getByText('m3')).toBeTruthy())
  expect(screen.getByText('m1')).toBeTruthy()
  expect(screen.getAllByText('m2')).toHaveLength(1)
})

it('a chat of a source not saved on this phone reads no saved messages', () => {
  const request = vi.fn(never) as unknown as Session['request']
  const info = { ...group('g1'), retentionDays: 30, members: [], bots: [] } as GroupInfo
  const channel = { ...info.channels[0], groupId: 'g1', revision: '1', memberIds: [], botIds: [], canManage: false, adminsOnly: false, muted: false }
  render(<ChannelChat group={info} channel={channel} request={request} writable={false} />)
  expect(screen.getByText('Loading messages…')).toBeTruthy()
})

it('forgets a Group refused while the sign-in was checked again, before showing what was saved', async () => {
  const me = `p${profile}`
  const answers: Array<(session: Session) => void> = []
  const sessionOf = (list: () => Promise<{ groups: GroupSummary[] }>): Session => ({
    profileId: me, sessionId: `s-${me}`, writable: true,
    request: ((method: string) => method === 'groups.list' ? list() : never()) as Session['request'],
  })
  let ready = true
  const live = phone(me, never, () => ready ? Promise.resolve(sessionOf(async () => ({ groups: [group('g1'), group('g2')] }))) : new Promise(resolve => { answers.push(resolve) }))
  const { result } = renderHook(() => useGroups(true))
  await waitFor(() => expect(result.current?.status).toBe('ready'))
  ready = false
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  await waitFor(() => expect(answers.length).toBeGreaterThan(0))
  live.change({ groupId: 'g1', reason: 'ended', error: 'access_denied' } as Changed)
  await act(async () => { for (const answer of answers) answer(sessionOf(never)) })
  await waitFor(() => expect(result.current?.status).toBe('loading'))
  await waitFor(() => expect(names(result.current)).toEqual(['g2']))
})

it('drops the saved messages of a Group that was unreachable and then left the list', async () => {
  const me = `p${profile}`
  let groups: GroupSummary[] = [group('g1'), { ...group('g2'), unreachable: 'offline' }]
  phone(me, async () => ({ groups }))
  const { result } = renderHook(() => useGroups(true))
  await waitFor(() => expect(result.current?.status).toBe('ready'))
  const scope = groupsScopeOf(result.current!.session.request)!
  scope.write(chatKey('g2', 'general'), savedChat(copyOf([message(1)]), 1))
  await act(async () => { result.current!.refresh() })
  await waitFor(() => expect(result.current?.status).toBe('ready'))
  expect(scope.peek(chatKey('g2', 'general'))).toBeDefined()
  groups = [group('g1')]
  await act(async () => { result.current!.refresh() })
  await waitFor(() => expect(scope.peek(chatKey('g2', 'general'))).toBeUndefined())
})

it('a Group synced from another device is saved once this phone is admitted, and forgotten when access is revoked', async () => {
  const me = `p${profile}`
  let groups: GroupSummary[] = [{ ...group('g1'), discovered: true, name: 'native-id-name' }]
  phone(me, async () => ({ groups }))
  const first = renderHook(() => useGroups(true))
  await waitFor(() => expect(first.result.current?.status).toBe('ready'))
  const scope = groupsScopeOf(first.result.current!.session.request)!
  // Only discovered: nothing of it is saved, its native name least of all.
  expect(cachedGroups(scope.peek(GROUPS_LIST_KEY))).toEqual([])
  // Admitted: the list now says it can be read, like a Group made here.
  groups = [group('g1')]
  await act(async () => { first.result.current!.refresh() })
  await waitFor(() => expect(cachedGroups(scope.peek(GROUPS_LIST_KEY))?.map(g => g.groupId)).toEqual(['g1']))
  scope.write(chatKey('g1', 'general'), savedChat(copyOf([message(1)]), 1))
  first.unmount()
  // Reopen: shown at once from what was saved, under the same sign-in only.
  const live = phone(me, never)
  const second = renderHook(() => useGroups(true))
  await waitFor(() => expect(names(second.result.current)).toEqual(['g1']))
  expect(second.result.current?.groups[0].name).toBe('Group g1')
  // Revoked: gone from what is saved, messages included.
  live.change({ groupId: 'g1', reason: 'ended', error: 'access_denied' } as Changed)
  await waitFor(() => expect(cachedGroups(scope.peek(GROUPS_LIST_KEY))).toEqual([]))
  expect(scope.peek(chatKey('g1', 'general'))).toBeUndefined()
  second.unmount()
  phone(me, never)
  const third = renderHook(() => useGroups(true))
  await waitFor(() => expect(third.result.current?.status).toBe('loading'))
  expect(names(third.result.current)).toEqual([])
})

it('a channel taken away by the live watch takes its saved messages and details along', async () => {
  const me = `p${profile}`
  const live = phone(me, async () => ({ groups: [group('g1', ['general', 'side'])] }))
  const { result } = renderHook(() => useGroups(true))
  await waitFor(() => expect(result.current?.status).toBe('ready'))
  const scope = groupsScopeOf(result.current!.session.request)!
  scope.write(chatKey('g1', 'side'), savedChat(copyOf([message(1)]), 1))
  scope.write(detailsKey('g1', 'side'), { kind: 'details', group: { ...group('g1'), retentionDays: 30, members: [], bots: [] }, savedAt: 1 } as CachedGroups)
  live.change({ groupId: 'g1', reason: 'revision', revision: '2', channelsRemoved: ['side'] } as Changed)
  expect(scope.peek(chatKey('g1', 'side'))).toBeUndefined()
  expect(scope.peek(detailsKey('g1', 'side'))).toBeUndefined()
})

it('forgets a Group refused while the sign-in was checked again, also when Groups closes before the check ends', async () => {
  const me = `p${profile}`
  let ready = true
  const sessionOf = (list: () => Promise<{ groups: GroupSummary[] }>): Session => ({
    profileId: me, sessionId: `s-${me}`, writable: true,
    request: ((method: string) => method === 'groups.list' ? list() : never()) as Session['request'],
  })
  const live = phone(me, never, () => ready ? Promise.resolve(sessionOf(async () => ({ groups: [group('g1'), group('g2')] }))) : never())
  const first = renderHook(() => useGroups(true))
  await waitFor(() => expect(first.result.current?.status).toBe('ready'))
  ready = false
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  live.change({ groupId: 'g1', reason: 'ended', error: 'access_denied' } as Changed)
  first.unmount()
  phone(me, never)
  const second = renderHook(() => useGroups(true))
  await waitFor(() => expect(names(second.result.current)).toEqual(['g2']))
})

it('a channel taken away by the live watch does not come back from what was saved after reopening', async () => {
  const me = `p${profile}`
  const live = phone(me, async () => ({ groups: [group('g1', ['general', 'side'])] }))
  const first = renderHook(() => useGroups(true))
  await waitFor(() => expect(first.result.current?.status).toBe('ready'))
  const scope = groupsScopeOf(first.result.current!.session.request)!
  scope.write(chatKey('g1', 'side'), savedChat(copyOf([message(1)]), 1))
  live.change({ groupId: 'g1', reason: 'revision', revision: '2', channelsRemoved: ['side'] } as Changed)
  expect(scope.peek(chatKey('g1', 'side'))).toBeUndefined()
  first.unmount()
  phone(me, never)
  const second = renderHook(() => useGroups(true))
  await waitFor(() => expect(names(second.result.current)).toEqual(['g1']))
  expect(second.result.current?.groups[0].channels.map(c => c.channelId)).toEqual(['general'])
})

async function savedWithSide(me: string) {
  const live = phone(me, async () => ({ groups: [group('g1', ['general', 'side'])] }))
  const hook = renderHook(() => useGroups(true))
  await waitFor(() => expect(hook.result.current?.status).toBe('ready'))
  return { ...hook, live }
}
async function reopenedChannels(me: string) {
  phone(me, never)
  const { result } = renderHook(() => useGroups(true))
  await waitFor(() => expect(names(result.current)).toEqual(['g1']))
  return result.current!.groups[0].channels.map(c => c.channelId)
}

it('a channel taken away while the first sign-in check is under way does not come back after reopening', async () => {
  const me = `p${profile}`
  ;(await savedWithSide(me)).unmount()
  const checking = phone(me, never, never)
  const second = renderHook(() => useGroups(true))
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  checking.change({ groupId: 'g1', reason: 'revision', revision: '2', channelsRemoved: ['side'] } as Changed)
  second.unmount()
  expect(await reopenedChannels(me)).toEqual(['general'])
})

it('a channel taken away while the app is in the background leaves what is saved at once', async () => {
  const me = `p${profile}`
  const first = await savedWithSide(me)
  const visibility = Object.getOwnPropertyDescriptor(Document.prototype, 'visibilityState')!
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
  try {
    first.live.change({ groupId: 'g1', reason: 'revision', revision: '2', channelsRemoved: ['side'] } as Changed)
  } finally {
    delete (document as unknown as Record<string, unknown>).visibilityState
    void visibility
  }
  first.unmount()
  expect(await reopenedChannels(me)).toEqual(['general'])
})

it('a list read before a channel was taken away in the background does not save it back', async () => {
  const me = `p${profile}`
  const answers: Array<(page: { groups: GroupSummary[] }) => void> = []
  const live = phone(me, () => answers.length ? new Promise(resolve => { answers.push(resolve) }) : (answers.push(() => {}), Promise.resolve({ groups: [group('g1', ['general', 'side'])] })))
  const { result, unmount } = renderHook(() => useGroups(true))
  await waitFor(() => expect(result.current?.status).toBe('ready'))
  await act(async () => { result.current!.refresh() })
  await waitFor(() => expect(answers.length).toBe(2))
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
  try {
    live.change({ groupId: 'g1', reason: 'revision', revision: '2', channelsRemoved: ['side'] } as Changed)
    await act(async () => answers[1]!({ groups: [group('g1', ['general', 'side'])] }))
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  } finally {
    delete (document as unknown as Record<string, unknown>).visibilityState
  }
  unmount()
  expect(await reopenedChannels(me)).toEqual(['general'])
})

it('relaunched offline, the saved Groups stay on screen, read-only, with the failure', async () => {
  const me = `p${profile}`
  ;(await opened(me, [group('g1')])).unmount()
  phone(me, () => Promise.reject({ code: 'offline' }))
  const { result } = renderHook(() => useGroups(true))
  await waitFor(() => expect(result.current?.status).toBe('failed'))
  expect(names(result.current)).toEqual(['g1'])
  expect(result.current?.canWrite()).toBe(false)
})

it.each(['signed_out', 'access_denied'])('a list that fails with %s shows nothing saved', async code => {
  const me = `p${profile}`
  ;(await opened(me, [group('g1')])).unmount()
  phone(me, () => Promise.reject({ code }))
  const { result } = renderHook(() => useGroups(true))
  await waitFor(() => expect(result.current?.status).toBe('failed'))
  expect(names(result.current)).toEqual([])
})

it('the tree shows the failure above the saved Groups, which still open', async () => {
  const { GroupsTree } = await import('../../src/ui/groups/GroupsTree')
  const me = `p${profile}`
  ;(await opened(me, [group('g1')])).unmount()
  phone(me, () => Promise.reject({ code: 'offline' }))
  function Tree() {
    const directory = useGroups(true)
    return directory ? <GroupsTree directory={directory} /> : null
  }
  render(<Tree />)
  await waitFor(() => expect(screen.getByRole('button', { name: 'Try loading Groups again' })).toBeTruthy())
  expect(screen.getAllByText('Group g1').length).toBeGreaterThan(0)
})

it('a list refused as a whole takes what was saved away, so a retry offline shows none of it', async () => {
  const me = `p${profile}`
  ;(await opened(me, [group('g1')])).unmount()
  phone(me, () => Promise.reject({ code: 'access_denied' }))
  const refused = renderHook(() => useGroups(true))
  await waitFor(() => expect(refused.result.current?.status).toBe('failed'))
  refused.unmount()
  phone(me, () => Promise.reject({ code: 'offline' }))
  const offline = renderHook(() => useGroups(true))
  await waitFor(() => expect(offline.result.current?.status).toBe('failed'))
  expect(names(offline.result.current)).toEqual([])
})

it('a Group refused on one page of the list stays out of what was saved when a later page fails', async () => {
  const me = `p${profile}`
  ;(await opened(me, [group('g1'), group('g2')])).unmount()
  const pages = (input: { cursor?: string }) => input.cursor
    ? Promise.reject({ code: 'offline' })
    : Promise.resolve({ groups: [{ ...group('g1'), unreachable: 'access_denied' }], next: 'page-2' })
  phone(me, never, async () => ({
    profileId: me, sessionId: `s-${me}`, writable: true,
    request: ((method: string, input: { cursor?: string }) => method === 'groups.list' ? pages(input) : never()) as Session['request'],
  }))
  const { result } = renderHook(() => useGroups(true))
  await waitFor(() => expect(result.current?.status).toBe('failed'))
  expect(names(result.current)).toEqual(['g2'])
})

it('a channel taken away by the live watch tells open screens, also of a Group out of reach', async () => {
  const { onSavedChannelGone } = await import('../../src/connection/groupsCache')
  const me = `p${profile}`
  const live = phone(me, async () => ({ groups: [{ ...group('g1', ['general', 'side']) }] }))
  const { result } = renderHook(() => useGroups(true))
  await waitFor(() => expect(result.current?.status).toBe('ready'))
  const heard: string[] = []
  const stop = onSavedChannelGone((groupId, channelId) => heard.push(`${groupId}/${channelId}`))
  live.change({ groupId: 'g1', reason: 'revision', revision: '2', channelsRemoved: ['side'] } as Changed)
  stop()
  expect(heard).toEqual(['g1/side'])
})

it('a quiet read refused as a whole takes the Groups on screen away, not only what was saved', async () => {
  const me = `p${profile}`
  let refusedNow = false
  const live = phone(me, () => refusedNow ? Promise.reject({ code: 'access_denied' }) : Promise.resolve({ groups: [group('g1')] }))
  const { result } = renderHook(() => useGroups(true))
  await waitFor(() => expect(result.current?.status).toBe('ready'))
  refusedNow = true
  live.change({ groupId: 'g1', reason: 'discovery' } as Changed)
  await waitFor(() => expect(result.current?.status).toBe('failed'))
  expect(names(result.current)).toEqual([])
  expect(result.current?.canWrite()).toBe(false)
})

it('a Group out of reach then refused on a page loses its saved messages, even when a later page fails', async () => {
  const me = `p${profile}`
  let step = 0
  const pages = (input: { cursor?: string }) => {
    if (step === 0) return Promise.resolve({ groups: [group('g1'), { ...group('g2'), unreachable: 'timeout' }] })
    return input.cursor ? Promise.reject({ code: 'offline' })
      : Promise.resolve({ groups: [group('g1'), { ...group('g2'), unreachable: 'access_denied' }], next: 'page-2' })
  }
  const live = phone(me, never, async () => ({
    profileId: me, sessionId: `s-${me}`, writable: true,
    request: ((method: string, input: { cursor?: string }) => method === 'groups.list' ? pages(input) : never()) as Session['request'],
  }))
  const { result } = renderHook(() => useGroups(true))
  await waitFor(() => expect(result.current?.status).toBe('ready'))
  const scope = groupsScopeOf(result.current!.session.request)!
  scope.write(chatKey('g2', 'general'), savedChat(copyOf([message(1)]), 1))
  step = 1
  live.change({ groupId: 'g1', reason: 'discovery' } as Changed)
  await waitFor(() => expect(scope.peek(chatKey('g2', 'general'))).toBeUndefined())
  await waitFor(() => expect(result.current?.groups.find(g => g.groupId === 'g2')?.unreachable).toBe('access_denied'))
})

it('a Group refused on a page, readable again, then refused again loses what was saved again', async () => {
  const me = `p${profile}`
  let step = 0
  const refusedPage = () => Promise.resolve({ groups: [group('g1'), { ...group('g2'), unreachable: 'access_denied' }], next: 'page-2' })
  const pages = (input: { cursor?: string }) => {
    if (step === 1 || step === 3) return input.cursor ? Promise.reject({ code: 'offline' }) : refusedPage()
    return Promise.resolve({ groups: [group('g1'), group('g2')] })
  }
  const live = phone(me, never, async () => ({
    profileId: me, sessionId: `s-${me}`, writable: true,
    request: ((method: string, input: { cursor?: string }) => method === 'groups.list' ? pages(input) : never()) as Session['request'],
  }))
  const { result } = renderHook(() => useGroups(true))
  await waitFor(() => expect(result.current?.status).toBe('ready'))
  const scope = groupsScopeOf(result.current!.session.request)!
  for (step = 1; step <= 3; step++) {
    scope.write(chatKey('g2', 'general'), savedChat(copyOf([message(step)]), step))
    live.change({ groupId: 'g1', reason: 'discovery' } as Changed)
    if (step === 2) await waitFor(() => expect(result.current?.groups.find(g => g.groupId === 'g2')?.unreachable).toBeUndefined())
    else await waitFor(() => expect(scope.peek(chatKey('g2', 'general'))).toBeUndefined())
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  }
})

it('the live watch of a Group going on tells open screens that it answered', async () => {
  const { onGroupAnswered } = await import('../../src/connection/groupsCache')
  const me = `p${profile}`
  const live = phone(me, async () => ({ groups: [group('g1')] }))
  const { result } = renderHook(() => useGroups(true))
  await waitFor(() => expect(result.current?.status).toBe('ready'))
  const heard: string[] = []
  const stop = onGroupAnswered(groupId => heard.push(groupId))
  live.change({ groupId: 'g1', reason: 'resumed' } as Changed)
  stop()
  expect(heard).toEqual(['g1'])
})
