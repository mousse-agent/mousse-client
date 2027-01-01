import { forgetUnconfirmedSends } from '../../src/ui/groups/ChannelChat'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import type { Changed, GroupsSource, Input, Method, Request } from '../../src/ui/groups/contract'
import { GroupsTree } from '../../src/ui/groups/GroupsTree'
import { useGroups } from '../../src/ui/groups/useGroups'
import { atlasPreview } from './atlasPreview'
import { wholePage } from './whole'

afterEach(() => { cleanup(); localStorage.clear(); forgetUnconfirmedSends() })

// A Group edit, made here or elsewhere, is applied behind what the person is doing: the open channel, its draft and
// focus stay as they were.
function mount() {
  const sample = atlasPreview()
  const answer = sample.session.request
  let hold: Promise<void> | undefined
  let holdList: Promise<void> | undefined
  let holdInfo: Promise<void> | undefined
  let staleList: unknown
  let failList: string | undefined
  let fail: string | undefined
  let late = false
  const writes: Input<Method>[] = []
  let reads = 0
  sample.session.chat = true
  sample.session.request = (async (method: Method, input: Input<Method>) => {
    if (method === 'groups.open') {
      const { groupId, channelId } = input as Input<'groups.open'>
      return wholePage({ groupId, channelId, messages: [] })
    }
    if (method === 'groups.list' && ++reads > 6) throw new Error('Too many Group list reads')
    if (method === 'groups.list') {
      const snapshot = staleList
      const failing = failList
      await holdList
      if (failing) throw { code: failing }
      if (snapshot) return structuredClone(snapshot)
    }
    if (method === 'groups.info' || method === 'groups.channels.info') await holdInfo
    if ('opId' in input) writes.push(input)
    if ('opId' in input && late) {
      const reply = await answer(method, input)
      await hold
      return reply
    }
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
    writes,
    holdWrites(until: Promise<void>) { hold = until },
    /** Writes are saved at once, and their answers wait. */
    answerLate(until: Promise<void>) { late = true; hold = until },
    holdLists(until: Promise<void>) { holdList = until },
    holdDetails(until: Promise<void>) { holdInfo = until },
    /** The next lists answer with what the Group is now, as one that began before a change would. */
    freezeLists() { staleList = { groups: structuredClone(sample.groups) } },
    failLists(code?: string) { failList = code },
    failWrites(code?: string) { fail = code },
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

/** Channel info, from the list or, with a chat open, from its header. */
async function openInfo(name: string) {
  const chat = screen.queryByRole('dialog')
  fireEvent.click(chat ? within(chat).getByRole('button', { name: `Channel info for #${name}` })
    : (await screen.findAllByLabelText(`Channel info for #${name}`))[0])
  await screen.findByRole('switch', { name: 'Mute notifications' })
}

/** Channel info opened from the chat closes back to it. */
async function backToChat() {
  fireEvent.click(screen.getByRole('button', { name: 'Close' }))
  return screen.findByRole('textbox', { name: 'Message' })
}

it('keeps the channel and its draft through a settings edit made in its info', async () => {
  mount()
  await openChannel('Design')
  await openInfo('Design')
  fireEvent.click(screen.getByRole('switch', { name: 'Only admins can post' }))
  await waitFor(() => expect(screen.getByRole('switch', { name: 'Only admins can post' })).toHaveAttribute('aria-checked', 'true'))
  expect(screen.queryByText(/This Group changed/)).toBeNull()
  expect(await backToChat()).toHaveValue('half a thought')
  expect(screen.getByText('#Design')).toBeInTheDocument()
})

it('shows an edit through once it is saved, and the draft is still there after', async () => {
  const { holdWrites } = mount()
  let release!: () => void
  holdWrites(new Promise(resolve => { release = resolve }))
  await openChannel('Design')
  await openInfo('Design')
  fireEvent.click(screen.getByRole('switch', { name: 'Mute notifications' }))
  await act(async () => release())
  await waitFor(() => expect(screen.getByRole('switch', { name: 'Mute notifications' })).toHaveAttribute('aria-checked', 'true'))
  expect(await backToChat()).toHaveValue('half a thought')
})

it('keeps the draft and the channel when an edit fails', async () => {
  const { failWrites } = mount()
  failWrites('offline')
  await openChannel('Design')
  await openInfo('Design')
  fireEvent.click(screen.getByRole('switch', { name: 'Only admins can post' }))
  expect(await screen.findByText(/Could not complete that change/)).toBeInTheDocument()
  expect(await backToChat()).toHaveValue('half a thought')
})

it('shows a bot added elsewhere without closing the channel or losing the draft', async () => {
  const { group, revised } = mount()
  const box = await openChannel('general')
  group.bots.push({ botId: 'scout', name: 'Scout', ownerMemberId: 'mina', online: true })
  group.revision = String(BigInt(group.revision) + 1n)
  await revised()
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
  expect(screen.getByRole('textbox', { name: 'Message' })).toBe(box)
  expect(box).toHaveValue('half a thought')
  expect(box).toHaveFocus()
  expect(screen.queryByText('Loading Groups…')).toBeNull()
  await openInfo('general')
  expect(await screen.findByText('Scout')).toBeInTheDocument()
})

it('applies a role taken away elsewhere at once, without closing the channel', async () => {
  const { group, revised } = mount()
  const box = await openChannel('general')
  group.role = 'member'
  group.members[0].role = 'member'
  group.revision = String(BigInt(group.revision) + 1n)
  await revised()
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
  expect(screen.getByRole('textbox', { name: 'Message' })).toBe(box)
  expect(box).toHaveValue('half a thought')
  await openInfo('general')
  await waitFor(() => expect(screen.getByRole('switch', { name: 'Only admins can post' })).toBeDisabled())
})

it('keeps the chat and what was written there when access to the open channel is taken away elsewhere', async () => {
  const { group, channels, revised } = mount()
  await openChannel('Design')
  channels.find(c => c.channelId === 'd' && c.groupId === group.groupId)!.memberIds = ['jo']
  group.channels = group.channels.filter(c => c.channelId !== 'd')
  group.revision = String(BigInt(group.revision) + 1n)
  await revised()
  expect(await screen.findByRole('textbox', { name: 'What you wrote' })).toHaveValue('half a thought')
  expect(screen.queryByRole('list', { name: 'Messages' })).toBeNull()
  const tree = screen.getAllByRole('region', { name: 'Atlas' })[0]
  expect(within(tree).queryByLabelText('Open #Design')).toBeNull()
})

it('moves to general when access to the open channel is taken away elsewhere and nothing was written', async () => {
  const { group, channels, revised } = mount()
  fireEvent.click((await screen.findAllByLabelText('Open #Design'))[0])
  await screen.findByRole('textbox', { name: 'Message' })
  channels.find(c => c.channelId === 'd' && c.groupId === group.groupId)!.memberIds = ['jo']
  group.channels = group.channels.filter(c => c.channelId !== 'd')
  group.revision = String(BigInt(group.revision) + 1n)
  await revised()
  expect(await screen.findByRole('dialog', { name: /#general/ })).toBeInTheDocument()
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
  await act(async () => release())
  // What the person wrote there stays, to copy or remove; the history and the message box go.
  expect(await screen.findByRole('textbox', { name: 'What you wrote' })).toHaveValue('half a thought')
  expect(screen.getByRole('dialog', { name: '#Design' })).toBeInTheDocument()
  expect(screen.queryByRole('list', { name: 'Messages' })).toBeNull()
  expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull()
})

it('goes to general when the live watch takes away a channel where nothing was written', async () => {
  const { group, channels, revised } = mount()
  fireEvent.click((await screen.findAllByLabelText('Open #Design'))[0])
  await screen.findByRole('textbox', { name: 'Message' })
  channels.find(c => c.channelId === 'd' && c.groupId === group.groupId)!.memberIds = ['jo']
  group.channels = group.channels.filter(c => c.channelId !== 'd')
  group.revision = String(BigInt(group.revision) + 1n)
  await revised(['d'])
  expect(await screen.findByRole('dialog', { name: /#general/ })).toBeInTheDocument()
})

it('keeps a channel the live watch took away out of a list that began before, also when the next list fails', async () => {
  const { group, channels, revised, holdLists, freezeLists, failLists, reads } = mount()
  await openChannel('general')
  const before = reads()
  let release!: () => void
  holdLists(new Promise(resolve => { release = resolve }))
  freezeLists()
  // A quiet read that is on its way when the channel is taken away, and answers with it still there.
  await revised()
  channels.find(c => c.channelId === 'd' && c.groupId === group.groupId)!.memberIds = ['jo']
  group.channels = group.channels.filter(c => c.channelId !== 'd')
  group.revision = String(BigInt(group.revision) + 1n)
  await revised(['d'])
  failLists('offline')
  await act(async () => release())
  // The old list is in, and the one after it failed.
  await waitFor(() => expect(reads()).toBe(before + 2))
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
  const tree = screen.getAllByRole('region', { name: 'Atlas' })[0]
  expect(within(tree).queryByLabelText('Open #Design')).toBeNull()
  expect(within(tree).getByLabelText('Open #general')).toBeInTheDocument()
})

it('takes posting away from the chat as soon as the list says so, while the Group is still read again', async () => {
  const { group, channels, revised, holdDetails } = mount()
  channels.find(c => c.channelId === 'd' && c.groupId === group.groupId)!.adminsOnly = true
  const box = await openChannel('Design')
  holdDetails(new Promise(() => {}))
  group.role = 'member'
  group.members[0].role = 'member'
  group.revision = String(BigInt(group.revision) + 1n)
  await revised()
  expect(await screen.findByText('Only admins can post in this channel.')).toBeInTheDocument()
  expect(box).not.toBeInTheDocument()
  expect(screen.getByText('#Design')).toBeInTheDocument()
})

it('still says an edit failed when the list was read again while it was on its way', async () => {
  const { group, holdWrites, failWrites, revised } = mount()
  let release!: () => void
  holdWrites(new Promise(resolve => { release = resolve }))
  failWrites('offline')
  await openInfo('general')
  fireEvent.click(screen.getByRole('switch', { name: 'Only admins can post' }))
  group.bots.push({ botId: 'scout', name: 'Scout', ownerMemberId: 'mina', online: true })
  group.revision = String(BigInt(group.revision) + 1n)
  await revised()
  expect(await screen.findByText('Scout')).toBeInTheDocument()
  await act(async () => release())
  expect(await screen.findByText(/Could not complete that change/)).toBeInTheDocument()
})

it('goes back from the editor when a save ends after the list was read again', async () => {
  const { group, answerLate, revised } = mount()
  let release!: () => void
  answerLate(new Promise(resolve => { release = resolve }))
  await openInfo('Design')
  fireEvent.click(await screen.findByText('Manage access'))
  fireEvent.click(screen.getByRole('switch', { name: /^Jo / }))
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
  fireEvent.click(screen.getByText('Remove and save'))
  group.bots.push({ botId: 'scout', name: 'Scout', ownerMemberId: 'mina', online: true })
  group.revision = String(BigInt(group.revision) + 1n)
  await revised()
  await act(async () => release())
  expect(await screen.findByRole('button', { name: 'Manage access' })).toBeInTheDocument()
})

async function renameDesign() {
  await openInfo('Design')
  fireEvent.click(await screen.findByText('Manage access'))
  fireEvent.change(screen.getByLabelText('Channel name'), { target: { value: 'Studio' } })
}

it('never gives a bot back its access when it was removed elsewhere while the editor is open', async () => {
  const { group, channels, writes, revised } = mount()
  const design = channels.find(c => c.channelId === 'd' && c.groupId === group.groupId)!
  design.botIds = ['build', 'notes']
  await renameDesign()
  design.botIds = ['build']
  group.revision = String(BigInt(group.revision) + 1n)
  await revised()
  await waitFor(() => expect(screen.queryByRole('switch', { name: /^Notes / })).toBeNull())
  expect(screen.getByLabelText('Channel name')).toHaveValue('Studio')
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
  await waitFor(() => expect(writes).toHaveLength(1))
  expect(writes[0]).toMatchObject({ name: 'Studio', botIds: ['build'], expectedRevision: '9007199254740994' })
  await waitFor(() => expect(design).toMatchObject({ name: 'Studio', botIds: ['build'] }))
})

it('saves nothing when a bot was removed elsewhere and this phone has not heard of it', async () => {
  const { group, channels, writes } = mount()
  const design = channels.find(c => c.channelId === 'd' && c.groupId === group.groupId)!
  await renameDesign()
  design.botIds = []
  group.revision = String(BigInt(group.revision) + 1n)
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
  expect(await screen.findByText('This Group changed. Review the updated list before saving again.')).toBeInTheDocument()
  expect(writes).toHaveLength(1)
  expect(design).toMatchObject({ name: 'Design', botIds: [] })
})

it('shows what an edit saved when the list was read again before it was saved', async () => {
  const { group, holdWrites, revised } = mount()
  let release!: () => void
  holdWrites(new Promise(resolve => { release = resolve }))
  await openInfo('Design')
  fireEvent.click(screen.getByRole('switch', { name: 'Mute notifications' }))
  group.bots.push({ botId: 'scout', name: 'Scout', ownerMemberId: 'mina', online: true })
  group.revision = String(BigInt(group.revision) + 1n)
  await revised()
  await act(async () => release())
  await waitFor(() => expect(screen.getByRole('switch', { name: 'Mute notifications' })).toHaveAttribute('aria-checked', 'true'))
})

it('tries an unconfirmed edit again with the same operation after the list was read again', async () => {
  const { group, writes, failWrites, revised } = mount()
  failWrites('timeout')
  await openInfo('Design')
  fireEvent.click(screen.getByRole('switch', { name: 'Mute notifications' }))
  const retry = await screen.findByRole('button', { name: 'Try again' })
  group.bots.push({ botId: 'scout', name: 'Scout', ownerMemberId: 'mina', online: true })
  group.revision = String(BigInt(group.revision) + 1n)
  await revised()
  failWrites()
  fireEvent.click(retry)
  await waitFor(() => expect(screen.getByRole('switch', { name: 'Mute notifications' })).toHaveAttribute('aria-checked', 'true'))
  expect(writes).toHaveLength(2)
  expect(writes[1]).toEqual(writes[0])
})

it('takes away the Try again of an admin edit once the role is taken away', async () => {
  const { group, writes, failWrites, revised } = mount()
  failWrites('timeout')
  await openInfo('general')
  fireEvent.click(screen.getByRole('switch', { name: 'Only admins can post' }))
  expect(await screen.findByRole('button', { name: 'Try again' })).toBeInTheDocument()
  failWrites()
  group.role = 'member'
  group.members[0].role = 'member'
  group.revision = String(BigInt(group.revision) + 1n)
  await revised()
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull())
  expect(screen.getByRole('switch', { name: 'Only admins can post' })).toBeDisabled()
  expect(writes).toHaveLength(1)
})

it('lets a member make the edits still theirs after a retried admin edit and a role taken away', async () => {
  const { group, writes, failWrites, revised } = mount()
  failWrites('timeout')
  await openInfo('Design')
  fireEvent.click(screen.getByRole('switch', { name: 'Only admins can post' }))
  const retry = await screen.findByRole('button', { name: 'Try again' })
  failWrites()
  fireEvent.click(retry)
  await waitFor(() => expect(screen.getByRole('switch', { name: 'Only admins can post' })).toHaveAttribute('aria-checked', 'true'))
  group.role = 'member'
  group.members[0].role = 'member'
  group.revision = String(BigInt(group.revision) + 1n)
  await revised()
  await waitFor(() => expect(screen.getByRole('switch', { name: 'Only admins can post' })).toBeDisabled())
  await waitFor(() => expect(screen.getByRole('switch', { name: 'Mute notifications' })).toBeEnabled())
  fireEvent.click(screen.getByRole('switch', { name: 'Mute notifications' }))
  await waitFor(() => expect(screen.getByRole('switch', { name: 'Mute notifications' })).toHaveAttribute('aria-checked', 'true'))
  expect(writes).toHaveLength(3)
})

it('keeps the draft of a channel the live watch takes away, and posting comes back with it when access does', async () => {
  const { group, channels, revised } = mount()
  await openChannel('Design')
  const design = channels.find(c => c.channelId === 'd' && c.groupId === group.groupId)!
  const row = group.channels.find(c => c.channelId === 'd')!
  const members = design.memberIds
  design.memberIds = ['jo']
  group.channels = group.channels.filter(c => c.channelId !== 'd')
  group.revision = String(BigInt(group.revision) + 1n)
  await revised(['d'])
  expect(await screen.findByRole('textbox', { name: 'What you wrote' })).toHaveValue('half a thought')
  // Access comes back.
  design.memberIds = members
  group.channels.push(row)
  group.revision = String(BigInt(group.revision) + 1n)
  await revised()
  fireEvent.click(screen.getByRole('button', { name: 'Back' }))
  fireEvent.click((await screen.findAllByLabelText('Open #Design'))[0])
  expect(await screen.findByRole('textbox', { name: 'Message' })).toHaveValue('half a thought')
  expect(screen.queryByText(/You can’t post here any more/)).toBeNull()
})

it('takes history and posting away at once when the live watch removes the channel, before any read answers', async () => {
  const { group, channels, revised, holdLists, holdDetails } = mount()
  await openChannel('Design')
  holdLists(new Promise(() => {}))
  holdDetails(new Promise(() => {}))
  channels.find(c => c.channelId === 'd' && c.groupId === group.groupId)!.memberIds = ['jo']
  group.channels = group.channels.filter(c => c.channelId !== 'd')
  group.revision = String(BigInt(group.revision) + 1n)
  await revised(['d'])
  expect(screen.queryByRole('button', { name: 'Send' })).toBeNull()
  expect(screen.queryByRole('list', { name: 'Messages' })).toBeNull()
  expect(await screen.findByRole('textbox', { name: 'What you wrote' })).toHaveValue('half a thought')
})
