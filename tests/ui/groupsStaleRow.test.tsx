import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cachedGroups, chatKey, detailsKey, GROUPS_LIST_KEY, groupsScopeOf, savedChat, type GroupsCacheScope } from '../../src/connection/groupsCache'
import { forgetUnconfirmedSends } from '../../src/ui/groups/ChannelChat'
import type { ChannelInfo, GroupInfo, GroupSummary, GroupsSource, Session } from '../../src/ui/groups/contract'
import { GroupsTree } from '../../src/ui/groups/GroupsTree'
import { nativeGroups } from '../../src/ui/groups/native'
import { useGroups, type Directory } from '../../src/ui/groups/useGroups'
import { copyOf, wholePage } from './whole'

vi.mock('../../src/ui/groups/native', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/ui/groups/native')>(),
  nativeGroups: vi.fn(),
}))

/*
 * With only the list on screen, a private server has no way to say that this person was removed: the Group's row stays.
 * What was read before is on this phone still, read-only, until the server is asked. These say what a tap on that row does.
 */
let profile = 0
beforeEach(() => { vi.mocked(nativeGroups).mockReset(); profile += 1 })
afterEach(() => { cleanup(); forgetUnconfirmedSends(); localStorage.clear() })

const row = (groupId: string): GroupSummary => ({
  groupId, name: `Group ${groupId}`, revision: '1', myMemberId: 'me', role: 'member', membersCanAddChannels: true, membersCanInvite: true,
  channels: [{ channelId: `${groupId}-general`, name: `${groupId}-general`, isGeneral: true, unread: 0 }],
})
const info = (groupId: string): GroupInfo => ({ ...row(groupId), retentionDays: 30, members: [{ memberId: 'me', name: 'Me', role: 'member' }], bots: [] })
const channel = (groupId: string): ChannelInfo => ({
  ...row(groupId).channels[0]!, groupId, revision: '1', memberIds: ['me'], botIds: [], canManage: false, adminsOnly: false, muted: false,
})
const KEYS = (groupId: string) => [chatKey(groupId, `${groupId}-general`), detailsKey(groupId, `${groupId}-general`)]

type Asked = { method: string; groupId?: string; resolve(value: unknown): void; reject(reason: unknown): void }

/** Two Groups on screen, each with a saved chat. The test answers every read of a Group by hand. */
async function list() {
  let groups = [row('g1'), row('g2')]
  const asked: Asked[] = []
  const request = ((method: string, input: { groupId?: string }) => method === 'groups.list' ? Promise.resolve({ groups })
    : new Promise((resolve, reject) => { asked.push({ method, groupId: input.groupId, resolve, reject }) })) as Session['request']
  const source: GroupsSource = {
    session: async () => ({ profileId: `stale${profile}`, sessionId: `s${profile}`, writable: true, chat: true, request }),
    listen: async () => () => {},
  }
  vi.mocked(nativeGroups).mockReturnValue(source)
  let directory: Directory | undefined
  function Tree() {
    directory = useGroups(true)
    return directory ? <GroupsTree directory={directory} /> : null
  }
  render(<Tree />)
  await screen.findByLabelText('Open #g1-general')
  const scope: GroupsCacheScope = groupsScopeOf(directory!.session.request)!
  for (const id of ['g1', 'g2']) {
    scope.write(KEYS(id)[0]!, savedChat(copyOf([{ messageId: `${id}m`, sequence: '1', memberId: 'me', text: `read before in ${id}` }]), 1))
    scope.write(KEYS(id)[1]!, { kind: 'details', group: info(id), channel: channel(id), savedAt: 1 })
  }
  return {
    scope, asked,
    /** The server no longer has this person in the Group. Nothing tells the phone. */
    removed: () => { groups = [row('g2')] },
    /** Every read of the Group that waits, answered with the same code. */
    refuse: (code: string) => act(async () => { for (const one of asked.splice(0)) one.reject({ code }) }),
  }
}
const kept = (scope: GroupsCacheScope, groupId: string) => KEYS(groupId).map(key => scope.peek(key) !== undefined)
const tap = () => fireEvent.click(screen.getByLabelText('Open #g1-general'))

it.each([['with nothing typed', ''], ['with something typed', 'typed'], ['with something sent', 'sent']])('asks the server on a tap, sends nothing meanwhile, and lets go of everything of the Group once refused, %s', async (_, typing) => {
  const { scope, asked, removed, refuse } = await list()
  // Another channel of it, saved and not on screen.
  scope.write(chatKey('g1', 'side'), savedChat(copyOf([{ messageId: 'side', sequence: '1', memberId: 'me', text: 'side' }]), 1))
  removed()
  tap()
  await waitFor(() => expect(asked.some(one => one.method === 'groups.info' && one.groupId === 'g1')).toBe(true))
  if (typing) fireEvent.change(await screen.findByLabelText('Message'), { target: { value: 'too late' } })
  const send = await screen.findByRole('button', { name: 'Send' })
  if (typing === 'sent') fireEvent.click(send)
  await refuse('access_denied')
  await waitFor(() => expect(screen.queryByText('read before in g1')).toBeNull())
  await waitFor(() => expect(kept(scope, 'g1')).toEqual([false, false]))
  await waitFor(() => expect(scope.peek(chatKey('g1', 'side'))).toBeUndefined())
  // Their own words stay, to copy or remove.
  if (typing) {
    expect(screen.getByLabelText('What you wrote')).toHaveValue('too late')
    // It asks once, not again and again.
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
    expect(asked).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
  }
  await waitFor(() => expect(cachedGroups(scope.peek(GROUPS_LIST_KEY))?.map(group => group.groupId)).toEqual(['g2']))
  expect(asked.some(one => one.method === 'groups.send')).toBe(false)
  // The other Group keeps what is its own.
  expect(kept(scope, 'g2')).toEqual([true, true])
})

it.each(['offline', 'timeout', 'unavailable', 'busy'])('deletes nothing for a failure that is no refusal (%s)', async code => {
  const { scope, asked, refuse } = await list()
  tap()
  await waitFor(() => expect(asked.length).toBeGreaterThan(0))
  await refuse(code)
  expect(kept(scope, 'g1')).toEqual([true, true])
  expect(cachedGroups(scope.peek(GROUPS_LIST_KEY))?.map(group => group.groupId)).toEqual(['g1', 'g2'])
})

it('removed while the phone was offline: goes at the first answer after it, and an answer from before the removal brings nothing back', async () => {
  const { scope, asked, removed, refuse } = await list()
  tap()
  await waitFor(() => expect(asked.map(one => one.method)).toEqual(expect.arrayContaining(['groups.info', 'groups.channels.info', 'groups.open'])))
  // The read of its messages stays on its way, from before the removal. The rest find no connection.
  const late = asked.splice(asked.findIndex(one => one.method === 'groups.open'), 1)[0]!
  await refuse('offline')
  expect(kept(scope, 'g1')).toEqual([true, true])
  removed()
  fireEvent.click(await screen.findByRole('button', { name: 'Try again' }))
  await waitFor(() => expect(screen.queryByText('read before in g1')).toBeNull())
  await refuse('access_denied')
  await waitFor(() => expect(kept(scope, 'g1')).toEqual([false, false]))
  await act(async () => late.resolve(wholePage({ groupId: 'g1', channelId: 'g1-general', messages: [{ messageId: 'g1m', sequence: '1', memberId: 'me', text: 'read before in g1' }] })))
  expect(kept(scope, 'g1')).toEqual([false, false])
  expect(screen.queryByText('read before in g1')).toBeNull()
  expect(screen.queryByLabelText('Open #g1-general')).toBeNull()
  expect(kept(scope, 'g2')).toEqual([true, true])
})
