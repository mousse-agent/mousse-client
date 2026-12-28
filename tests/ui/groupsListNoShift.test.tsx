import { act, cleanup, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { GroupSummary, GroupsSource, Session } from '../../src/ui/groups/contract'
import { nativeGroups } from '../../src/ui/groups/native'
import { useGroups, type Directory } from '../../src/ui/groups/useGroups'
import { mergeLists } from '../../src/ui/sidebar/model'
import { Sidebar } from '../../src/ui/sidebar/Sidebar'

vi.mock('../../src/ui/groups/native', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/ui/groups/native')>(),
  nativeGroups: vi.fn(),
}))
afterEach(cleanup)

let profile = 0
const group = (groupId: string): GroupSummary => ({
  groupId, name: `Group ${groupId}`, revision: '1', myMemberId: 'me', role: 'member', membersCanAddChannels: true, membersCanInvite: true,
  channels: [{ channelId: 'general', name: 'general', isGeneral: true, unread: 0 }],
})
const never = () => new Promise<never>(() => {})
function phone(profileId: string, list: () => Promise<{ groups: GroupSummary[] }>) {
  const source: GroupsSource = {
    session: async () => ({ profileId, sessionId: `s-${profileId}`, writable: true, chat: true,
      request: ((method: string) => method === 'groups.list' ? list() : never()) as Session['request'] }),
    listen: async () => () => {},
  }
  vi.mocked(nativeGroups).mockReturnValue(source)
}
/** What the Groups tab shows above its first Group, in order: what a tap there lands on depends on it. */
function above() {
  const first = screen.getByRole('region', { name: 'Group g1' })
  const items: string[] = []
  for (let node: Element | null = first; node && !node.classList.contains('m-sidebar'); node = node.parentElement)
    for (let before = node.previousElementSibling; before; before = before.previousElementSibling) items.unshift(before.className || before.tagName)
  return items
}
function Groups() {
  const directory = useGroups(true)
  return <Sidebar lists={mergeLists([])} tab="groups" directory={directory} onOpenThread={() => {}} onOpenChat={() => {}} />
}
async function savedThenRelaunch(list: () => Promise<{ groups: GroupSummary[] }>) {
  const me = `shift${++profile}`
  phone(me, async () => ({ groups: [group('g1')] }))
  const first = renderHook(() => useGroups(true))
  await waitFor(() => expect(first.result.current?.status).toBe('ready'))
  first.unmount()
  phone(me, list)
  render(<Groups />)
  await waitFor(() => expect(screen.getByRole('region', { name: 'Group g1' })).toBeTruthy())
}

it('the saved Groups shown on a relaunch have the search above them already, so the live list moves nothing', async () => {
  let answer!: (page: { groups: GroupSummary[] }) => void
  await savedThenRelaunch(() => new Promise(resolve => { answer = resolve }))
  expect(screen.getByPlaceholderText('Search Groups')).toBeTruthy()
  const before = above()
  await act(async () => answer({ groups: [group('g1')] }))
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  expect(above()).toEqual(before)
})

it('the saved Groups shown offline have the search above them, as the live list will', async () => {
  await savedThenRelaunch(() => Promise.reject({ code: 'offline' }))
  await waitFor(() => expect(screen.getByRole('button', { name: 'Try loading Groups again' })).toBeTruthy())
  expect(screen.getByPlaceholderText('Search Groups')).toBeTruthy()
})

it('no search takes room while nothing is listed yet', async () => {
  phone(`shift${++profile}`, never)
  render(<Groups />)
  await waitFor(() => expect(screen.getByText('Loading Groups…')).toBeTruthy())
  expect(screen.queryByPlaceholderText('Search Groups')).toBeNull()
})

// The directory shape the search follows, without the hook: a list read again behind what is on screen keeps it.
it('a list read again behind the Groups on screen keeps the search in place', () => {
  const directory = (status: Directory['status'], groups: GroupSummary[]): Directory => ({
    session: { profileId: 'p', sessionId: 's', writable: true, request: (() => never()) as Session['request'] },
    sessionVersion: 1, version: 1, groups, status, current: () => true, canWrite: () => false, refresh: () => {}, revalidate: async () => undefined,
  })
  const view = render(<Sidebar lists={mergeLists([])} tab="groups" directory={directory('ready', [group('g1')])} onOpenThread={() => {}} onOpenChat={() => {}} />)
  expect(screen.getByPlaceholderText('Search Groups')).toBeTruthy()
  view.rerender(<Sidebar lists={mergeLists([])} tab="groups" directory={directory('loading', [])} onOpenThread={() => {}} onOpenChat={() => {}} />)
  expect(screen.getByPlaceholderText('Search Groups')).toBeTruthy()
})
