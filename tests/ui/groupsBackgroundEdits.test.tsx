import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import type { Changed, GroupsSource, Input, Method, Request } from '../../src/ui/groups/contract'
import { GroupsTree } from '../../src/ui/groups/GroupsTree'
import { useGroups } from '../../src/ui/groups/useGroups'
import { atlasPreview } from './atlasPreview'

afterEach(() => { cleanup(); localStorage.clear() })

// A Group edit, made here or elsewhere, is applied behind what the person is doing: the open channel, its draft and
// focus stay as they were.
function mount() {
  const sample = atlasPreview()
  const answer = sample.session.request
  let hold: Promise<void> | undefined
  let holdList: Promise<void> | undefined
  let fail: string | undefined
  let reads = 0
  sample.session.chat = true
  sample.session.request = (async (method: Method, input: Input<Method>) => {
    if (method === 'groups.open') {
      const { groupId, channelId } = input as Input<'groups.open'>
      return { groupId, channelId, head: '0', messages: [] }
    }
    if (method === 'groups.list' && ++reads > 6) throw new Error('Too many Group list reads')
    if (method === 'groups.list') await holdList
    if ('opId' in input) {
      await hold
      if (fail) throw { code: fail }
    }
    return answer(method, input)
  }) as Request
  let changed!: (event: Changed) => void
  const source: GroupsSource = {
    session: async () => sample.session,
    listen: async notify => {
      changed = notify
      return () => {}
    },
  }
  function Chats() {
    const directory = useGroups(true, source)
    return directory ? <GroupsTree directory={directory} /> : null
  }
  render(<Chats />)
  return {
    ...sample,
    reads: () => reads,
    holdWrites(until: Promise<void>) { hold = until },
    holdLists(until: Promise<void>) { holdList = until },
    failWrites(code: string) { fail = code },
    /** A change saved elsewhere, as the Group's live watch tells it. */
    revised: (channelsRemoved?: string[]) => act(async () => changed({
      groupId: sample.group.groupId, reason: 'revision', revision: sample.group.revision, channelsRemoved,
    })),
  }
}

async function openChannel(name: string) {
  fireEvent.click((await screen.findAllByLabelText(`Open #${name}`))[0])
  const box = await screen.findByRole('textbox', { name: 'Message' })
  fireEvent.change(box, { target: { value: 'half a thought' } })
  box.focus()
  return box
}

it('keeps the channel, its draft and focus through a settings edit made here', async () => {
  mount()
  const box = await openChannel('Design')
  fireEvent.click(screen.getByRole('switch', { name: 'Only admins can post' }))
  await waitFor(() => expect(screen.getByRole('switch', { name: 'Only admins can post' })).toHaveAttribute('aria-checked', 'true'))
  expect(screen.getByRole('textbox', { name: 'Message' })).toBe(box)
  expect(box).toHaveValue('half a thought')
  expect(box).toHaveFocus()
  expect(screen.getByText('#Design')).toBeInTheDocument()
  expect(screen.queryByText(/This Group changed/)).toBeNull()
})

it('lets the person go on writing while an edit is on its way', async () => {
  const { holdWrites } = mount()
  let release!: () => void
  holdWrites(new Promise(resolve => { release = resolve }))
  const box = await openChannel('Design')
  fireEvent.click(screen.getByRole('switch', { name: 'Mute notifications' }))
  expect(box).toBeEnabled()
  expect(box).toHaveFocus()
  fireEvent.change(box, { target: { value: 'half a thought, and more' } })
  expect(box).toHaveValue('half a thought, and more')
  await act(async () => release())
  await waitFor(() => expect(screen.getByRole('switch', { name: 'Mute notifications' })).toHaveAttribute('aria-checked', 'true'))
  expect(screen.getByRole('textbox', { name: 'Message' })).toBe(box)
  expect(box).toHaveValue('half a thought, and more')
})

it('keeps the draft and the channel when an edit fails', async () => {
  const { failWrites } = mount()
  failWrites('offline')
  const box = await openChannel('Design')
  fireEvent.click(screen.getByRole('switch', { name: 'Only admins can post' }))
  expect(await screen.findByText(/Could not complete that change/)).toBeInTheDocument()
  expect(screen.getByRole('textbox', { name: 'Message' })).toBe(box)
  expect(box).toHaveValue('half a thought')
  expect(box).toHaveFocus()
})

it('shows a bot added elsewhere without closing the channel or losing the draft', async () => {
  const { group, revised } = mount()
  const box = await openChannel('general')
  group.bots.push({ botId: 'scout', name: 'Scout', ownerMemberId: 'mina', online: true })
  group.revision = String(BigInt(group.revision) + 1n)
  await revised()
  expect(await screen.findByText('Scout')).toBeInTheDocument()
  expect(screen.getByRole('textbox', { name: 'Message' })).toBe(box)
  expect(box).toHaveValue('half a thought')
  expect(box).toHaveFocus()
  expect(screen.queryByText('Loading Groups…')).toBeNull()
})

it('applies a role taken away elsewhere at once, without closing the channel', async () => {
  const { group, revised } = mount()
  const box = await openChannel('general')
  expect(screen.getByRole('switch', { name: 'Only admins can post' })).toBeEnabled()
  group.role = 'member'
  group.members[0].role = 'member'
  group.revision = String(BigInt(group.revision) + 1n)
  await revised()
  await waitFor(() => expect(screen.getByRole('switch', { name: 'Only admins can post' })).toBeDisabled())
  expect(screen.getByRole('textbox', { name: 'Message' })).toBe(box)
  expect(box).toHaveValue('half a thought')
})

it('moves to general when access to the open channel is taken away elsewhere', async () => {
  const { group, channels, revised } = mount()
  await openChannel('Design')
  channels.find(c => c.channelId === 'd' && c.groupId === group.groupId)!.memberIds = ['jo']
  group.channels = group.channels.filter(c => c.channelId !== 'd')
  group.revision = String(BigInt(group.revision) + 1n)
  await revised()
  expect(await screen.findByText('Everyone in this Group')).toBeInTheDocument()
  expect(screen.queryByText('#Design')).toBeNull()
  const tree = screen.getAllByRole('region', { name: 'Atlas' })[0]
  expect(within(tree).queryByLabelText('Open #Design')).toBeNull()
})

it('takes a channel away at once when the live watch says it is gone, before the list is read again', async () => {
  const { group, channels, revised, holdLists } = mount()
  await openChannel('Design')
  let release!: () => void
  holdLists(new Promise(resolve => { release = resolve }))
  channels.find(c => c.channelId === 'd' && c.groupId === group.groupId)!.memberIds = ['jo']
  group.channels = group.channels.filter(c => c.channelId !== 'd')
  group.revision = String(BigInt(group.revision) + 1n)
  await revised(['d'])
  const tree = screen.getAllByRole('region', { name: 'Atlas' })[0]
  expect(within(tree).queryByLabelText('Open #Design')).toBeNull()
  expect(screen.queryByText('#Design')).toBeNull()
  await act(async () => release())
  expect(await screen.findByText('Everyone in this Group')).toBeInTheDocument()
})
