import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { GroupSheet } from '../../src/ui/groups/GroupSheet'
import { ChannelEditor } from '../../src/ui/groups/ChannelEditor'
import { roster } from '../../src/ui/groups/Roster'
import type { GroupSummary, Request } from '../../src/ui/groups/contract'
import { atlas, design } from './atlas'

afterEach(cleanup)

it('shows Inactive for disabled/inactive runner bots and keeps Online/Offline for others', () => {
  const group = atlas()
  group.bots.push({ botId: 'runner', name: 'Runner', ownerMemberId: 'mina', online: false, inactive: true })
  group.bots.find(b => b.botId === 'notes')!.online = true
  group.bots.find(b => b.botId === 'build')!.online = false
  const view = roster(group)
  expect(view.bots.find(b => b.id === 'runner')?.detail).toContain('Inactive')
  expect(view.bots.find(b => b.id === 'notes')?.detail).toContain('Online')
  expect(view.bots.find(b => b.id === 'build')?.detail).toContain('Offline')
})

it('does not offer inactive bots for channel add, while keeping already-added ones visible', () => {
  const group = atlas()
  group.bots.push({ botId: 'runner', name: 'Runner', ownerMemberId: 'mina', online: false, inactive: true })
  const { unmount } = render(<ChannelEditor group={group} save={vi.fn()} busy={false} />)
  expect(screen.queryByRole('switch', { name: /Runner/ })).toBeNull()
  expect(screen.getByRole('switch', { name: /Notes/ })).toBeInTheDocument()
  unmount()

  const channel = { ...design(group), botIds: ['notes', 'runner'] }
  render(<ChannelEditor group={group} channel={channel} save={vi.fn()} busy={false} />)
  expect(screen.getByRole('switch', { name: /Runner/ })).toBeInTheDocument()
})

it('enrolls a discovered-only group on open and stops without retrying on terminal access_denied', async () => {
  const discovered: GroupSummary = {
    groupId: 'disc-1',
    spaceId: 'aa11bb22cc33dd44ee55ff6677889900',
    name: '',
    discovered: true,
    revision: '0',
    myMemberId: '',
    role: 'member',
    membersCanAddChannels: false,
    membersCanInvite: false,
    channels: [],
  }
  const request = vi.fn().mockRejectedValueOnce({ code: 'access_denied' })
  const reload = vi.fn()
  render(
    <GroupSheet
      summary={discovered}
      target={{ groupId: discovered.groupId }}
      create={vi.fn()}
      reload={reload}
      show={vi.fn()}
      directory={{
        sessionVersion: 1,
        version: 1,
        readVersion: 0,
        groups: [discovered],
        status: 'ready',
        refresh: vi.fn(),
        revalidate: vi.fn(),
        current: () => true,
        canWrite: () => false,
        session: { profileId: 'p', sessionId: 's', writable: false, chat: true, manage: true, request: request as Request },
      }}
    />,
  )
  await waitFor(() => expect(request).toHaveBeenCalledWith('groups.info', { groupId: 'disc-1' }))
  expect(await screen.findByText(/no longer allowed/)).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
  expect(reload).not.toHaveBeenCalled()
})
