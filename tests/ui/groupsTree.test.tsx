import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { GroupsSource } from '../../src/ui/groups/contract'
import { GroupsTree } from '../../src/ui/groups/GroupsTree'
import { useGroups } from '../../src/ui/groups/useGroups'
import { atlasPreview } from './atlasPreview'

afterEach(() => { cleanup(); localStorage.clear() })

function mount(sample = atlasPreview()) {
  let changed!: () => void
  const source: GroupsSource = {
    session: async () => sample.session,
    listen: async notify => {
      changed = () => notify({ groupId: sample.group.groupId, state: 'changed', revision: sample.group.revision, unread: 0 })
      return () => {}
    },
  }
  function Chats() {
    const directory = useGroups(true, source)
    return directory && <GroupsTree directory={directory} />
  }
  render(<Chats />)
  return { ...sample, refresh: () => act(changed) }
}

it('keeps same-name Groups independent, navigates with arrows and restores focus on Escape', async () => {
  mount()
  const [first, second] = await screen.findAllByRole('region', { name: 'Atlas' })
  const collapse = within(first).getByLabelText('Collapse Atlas')
  collapse.focus()
  fireEvent.keyDown(collapse, { key: 'ArrowLeft' })
  expect(within(first).queryByLabelText('Open #general')).toBeNull()
  expect(within(second).getByLabelText('Open #general')).toBeInTheDocument()
  fireEvent.keyDown(collapse, { key: 'ArrowRight' })
  fireEvent.keyDown(collapse, { key: 'ArrowDown' })
  const general = within(first).getByLabelText('Open #general')
  expect(general).toHaveFocus()
  fireEvent.click(general)
  await screen.findByText('Everyone in this Group')
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(general).toHaveFocus()
})

it('creates a channel, opens the saved selection and returns to general on access loss', async () => {
  const { group, session, refresh } = mount()
  const send = vi.spyOn(session, 'request')
  fireEvent.click((await screen.findAllByText('Add channel'))[0])
  fireEvent.change(await screen.findByLabelText('Channel name'), { target: { value: 'Release' } })
  fireEvent.click(screen.getByRole('switch', { name: /Notes/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Create channel' }))
  await screen.findByRole('button', { name: 'Manage access' })
  expect(send).toHaveBeenCalledWith('groups.channels.create', {
    groupId: 'atlas', expectedRevision: '9007199254740993', opId: expect.any(String),
    name: 'Release', memberIds: ['mina'], botIds: ['notes'],
  })
  expect(screen.getByLabelText('Open #Release')).toHaveAttribute('aria-current', 'true')
  expect(screen.queryByText('Jo')).toBeNull()
  expect(screen.queryByText('Build')).toBeNull()
  group.channels.pop()
  refresh()
  expect(screen.queryByText('#Release')).toBeNull()
  await screen.findByText('Everyone in this Group')
  expect(screen.getAllByLabelText('Open #general')[0]).toHaveAttribute('aria-current', 'true')
})

it('uses the new Group roster for general without changing Design and removes the view on loss of membership', async () => {
  const { group, groups, refresh } = mount()
  fireEvent.click(await screen.findByLabelText('Channel info for #Design'))
  await screen.findByText('Notes')
  group.members.push({ memberId: 'sam', name: 'Sam', role: 'member' })
  group.revision = '9007199254740994'
  refresh()
  await screen.findByText('Notes')
  expect(screen.queryByText('Sam')).toBeNull()
  fireEvent.click(screen.getByLabelText('Close'))
  fireEvent.click(screen.getAllByLabelText('Open #general')[0])
  await screen.findByText('Sam')
  groups.shift()
  refresh()
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(screen.queryByText('Sam')).toBeNull()
})

it('removing Jo from Design keeps Jo and Build in the Group', async () => {
  const { session } = mount()
  const send = vi.spyOn(session, 'request')
  fireEvent.click(await screen.findByLabelText('Open #Design'))
  fireEvent.click(await screen.findByText('Manage access'))
  fireEvent.click(screen.getByRole('switch', { name: /^Jo / }))
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
  fireEvent.click(screen.getByText('Remove and save'))
  await screen.findByRole('button', { name: 'Manage access' })
  expect(send).toHaveBeenCalledWith('groups.channels.update', {
    groupId: 'atlas', channelId: 'd', name: 'Design', expectedRevision: '9007199254740993',
    memberIds: ['mina'], botIds: ['notes'], opId: expect.any(String),
  })
  expect(screen.queryByText('Jo')).toBeNull()
  fireEvent.click(screen.getByLabelText('Close'))
  fireEvent.click(screen.getAllByLabelText('Group info for Atlas')[0])
  await screen.findByText('Jo')
  expect(screen.getByText('Build')).toBeInTheDocument()
})

it('blocks members from creating channels when the Group disallows it', async () => {
  const sample = atlasPreview()
  sample.group.role = sample.group.members[0].role = 'member'
  sample.group.membersCanAddChannels = false
  mount(sample)
  const [first] = await screen.findAllByRole('region', { name: 'Atlas' })
  expect(within(first).queryByText('Add channel')).toBeNull()
  fireEvent.click(within(first).getByLabelText('Group info for Atlas'))
  expect(await screen.findByRole('switch', { name: 'Members can add channels' })).toBeDisabled()
})
