import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { GroupsSource, Input, Method, Reply, Request } from '../../src/ui/groups/contract'
import { GroupsTree } from '../../src/ui/groups/GroupsTree'
import { useGroups } from '../../src/ui/groups/useGroups'
import { atlasPreview } from './atlasPreview'

afterEach(() => { cleanup(); localStorage.clear() })

function mount(sample = atlasPreview()) {
  let changed!: () => void
  let reset!: () => void
  let availability!: (writable: boolean) => void
  const source: GroupsSource = {
    session: async () => sample.session,
    listen: async (notify, switched, update) => {
      availability = writable => update({ sessionId: sample.session.sessionId, writable })
      reset = switched
      changed = () => notify({ groupId: sample.group.groupId, state: 'changed', revision: sample.group.revision, unread: 0 })
      return () => {}
    },
  }
  function Chats() {
    const directory = useGroups(true, source)
    return directory && <GroupsTree directory={directory} />
  }
  render(<Chats />)
  return { ...sample, availability, refresh: () => act(changed), reset: () => act(reset) }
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

it('shows a Group by its letter, and marks the channels with something unread', async () => {
  mount()
  const [group] = await screen.findAllByRole('region', { name: 'Atlas' })
  expect(within(group).getByLabelText('Group info for Atlas').querySelector('.m-chat-avatar')).toHaveTextContent('A')
  const rows = within(group).getAllByLabelText(/^Open #/)
  const marked = rows.filter(row => row.hasAttribute('data-unread'))
  expect(marked.length).toBeGreaterThan(0)
  expect(marked).toEqual(rows.filter(row => within(row).queryByLabelText(/unread$/)))
})

// A fast list can otherwise starve even the test timeout if creation loops.
function boundedAtlas(limit = 3) {
  const sample = atlasPreview()
  const request = sample.session.request
  let reads = 0
  sample.session.request = (method, input) => {
    if (method === 'groups.list' && ++reads > limit) throw new Error('Too many Group list reads')
    return request(method, input)
  }
  return { ...sample, listReads: () => reads }
}

it('creates a channel, opens the saved selection and returns to general on access loss', async () => {
  const sample = boundedAtlas()
  const { group, session, refresh } = mount(sample)
  const send = vi.spyOn(session, 'request')
  fireEvent.click((await screen.findAllByText('Add channel'))[0])
  fireEvent.change(await screen.findByLabelText('Channel name'), { target: { value: 'Release' } })
  fireEvent.click(screen.getByRole('button', { name: 'Create channel' }))
  await screen.findByRole('button', { name: 'Manage access' })
  expect(sample.listReads()).toBe(2) // Initial list and one post-reply check.
  expect(send).toHaveBeenCalledWith('groups.channels.create', {
    groupId: 'atlas', expectedRevision: '9007199254740993', opId: expect.any(String),
    name: 'Release', memberIds: ['mina'], botIds: [],
  })
  expect(screen.getByLabelText('Open #Release')).toHaveAttribute('aria-current', 'true')
  expect(screen.queryByText('Jo')).toBeNull()
  expect(screen.queryByText('Build')).toBeNull()
  group.channels.pop()
  refresh()
  expect(screen.queryByText('#Release')).toBeNull()
  await screen.findByText('Everyone in this Group')
  expect(screen.getAllByLabelText('Open #general')[0]).toHaveAttribute('aria-current', 'true')
  expect(sample.listReads()).toBe(3)
})

it('revalidates exactly once per fast create without reusing the previous check', async () => {
  const sample = boundedAtlas()
  mount(sample)
  for (const name of ['Release', 'Planning']) {
    fireEvent.click((await screen.findAllByText('Add channel'))[0])
    fireEvent.change(await screen.findByLabelText('Channel name'), { target: { value: name } })
    fireEvent.click(screen.getByRole('button', { name: 'Create channel' }))
    await screen.findByText(`#${name}`)
    expect(screen.getByLabelText(`Open #${name}`)).toHaveAttribute('aria-current', 'true')
    fireEvent.click(screen.getByLabelText('Close'))
  }
  expect(sample.listReads()).toBe(3)
})

// Commit the write in the fixture, but deliver the change notification before its reply.
async function delayedCreate() {
  const sample = boundedAtlas()
  const request = sample.session.request
  let release!: () => void
  const waiting = new Promise<void>(resolve => { release = resolve })
  const send = vi.fn(async (method: Method, input: Input<Method>) => {
    const reply = await request(method, input)
    if (method === 'groups.channels.create') await waiting
    return reply
  })
  sample.session.request = send as Request
  const view = mount(sample)
  fireEvent.click((await screen.findAllByText('Add channel'))[0])
  fireEvent.change(await screen.findByLabelText('Channel name'), { target: { value: 'Release' } })
  fireEvent.click(screen.getByRole('button', { name: 'Create channel' }))
  view.refresh()
  await screen.findByText('Creating channel…')
  expect(screen.queryByLabelText('Channel name')).toBeNull()
  return { ...view, send, reply: () => act(async () => { release() }) }
}

async function timedOutCreate(notify = true) {
  const sample = boundedAtlas(4)
  const request = sample.session.request
  const submissions: Input<'groups.channels.create'>[] = []
  let receipt: Reply<'groups.channels.create'> | undefined
  let timeout!: () => void
  const waiting = new Promise<void>(resolve => { timeout = resolve })
  sample.session.request = (async (method: Method, input: Input<Method>) => {
    if (method !== 'groups.channels.create') return request(method, input)
    const create = input as Input<'groups.channels.create'>
    submissions.push(structuredClone(create))
    if (submissions.length > 2) throw new Error('Duplicate create')
    if (receipt) return receipt
    receipt = await request('groups.channels.create', create)
    await waiting
    throw { code: 'timeout' }
  }) as Request
  const view = mount(sample)
  fireEvent.click((await screen.findAllByText('Add channel'))[0])
  fireEvent.change(await screen.findByLabelText('Channel name'), { target: { value: 'Release' } })
  fireEvent.click(screen.getByRole('switch', { name: /^Jo / }))
  fireEvent.click(screen.getByRole('button', { name: 'Create channel' }))
  if (notify) {
    view.refresh()
    await screen.findByText('Creating channel…')
  }
  await act(async () => { timeout() })
  const retry = await screen.findByRole('button', { name: 'Try again' })
  expect(submissions).toHaveLength(1)
  return { ...view, submissions, retry, listReads: sample.listReads }
}

it.each([true, false])('manually retries the identical create after timeout (early change: %s)', async notify => {
  const { retry, submissions, listReads } = await timedOutCreate(notify)
  expect(submissions[0]).toEqual({
    groupId: 'atlas', opId: expect.stringMatching(/^[0-9a-f]{32}$/), expectedRevision: '9007199254740993',
    name: 'Release', memberIds: ['jo', 'mina'], botIds: [],
  })
  const before = listReads()
  act(() => {
    fireEvent.click(retry)
    fireEvent.click(retry)
  })
  await screen.findByText('#Release')
  expect(submissions).toEqual([submissions[0], submissions[0]])
  expect(listReads()).toBe(before + 1)
  expect(screen.getByLabelText('Open #Release')).toHaveAttribute('aria-current', 'true')
})

it('requires manual confirmation after reconnecting with an unresolved create', async () => {
  const { retry, availability, submissions, listReads } = await timedOutCreate()
  act(() => availability(false))
  expect(retry).toBeDisabled()
  fireEvent.click(retry)
  act(() => availability(true))
  const fresh = await screen.findByRole('button', { name: 'Try again' })
  expect(fresh).not.toBe(retry)
  expect(submissions).toHaveLength(1)
  fireEvent.click(fresh)
  await screen.findByText('#Release')
  expect(submissions).toEqual([submissions[0], submissions[0]])
  expect(listReads()).toBe(4)
})

it.each(['cancel', 'reset', 'membership', 'permission'])('forgets a timed-out create on %s', async reason => {
  const { group, reset, refresh, submissions } = await timedOutCreate()
  if (reason === 'cancel') fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  if (reason === 'membership') group.myMemberId = 'jo'
  if (reason === 'permission') {
    group.role = group.members[0].role = 'member'
    group.membersCanAddChannels = false
  }
  if (reason === 'reset') reset()
  else refresh()
  await screen.findByLabelText('Open #Release')
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(submissions).toHaveLength(1)
})

it('selects the returned channel only after rechecking its Group when a change beats the reply', async () => {
  const { send, reply } = await delayedCreate()
  const lists = () => send.mock.calls.filter(([method]) => method === 'groups.list').length
  const before = lists()
  await reply()
  await screen.findByText('#Release')
  expect(lists()).toBe(before + 1)
  expect(screen.getByLabelText('Open #Release')).toHaveAttribute('aria-current', 'true')
  expect(send.mock.calls.filter(([method]) => method === 'groups.channels.create')).toHaveLength(1)
})

it('never opens a returned ID which is now visible only in another Group', async () => {
  const { group, second, reply, send } = await delayedCreate()
  second.channels.push(group.channels.pop()!)
  await reply()
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(send).not.toHaveBeenCalledWith('groups.channels.info', expect.anything())
})

it('discards a delayed create reply after closing and navigating elsewhere', async () => {
  const { reply } = await delayedCreate()
  fireEvent.click(screen.getByLabelText('Close'))
  fireEvent.click(screen.getByLabelText('Open #Design'))
  await screen.findByText('#Design')
  await reply()
  expect(screen.getByText('#Design')).toBeInTheDocument()
})

it.each(['reset', 'profile', 'revoked'])('drops a delayed create after %s', async scenario => {
  const { session, groups, reset, refresh, reply, send } = await delayedCreate()
  if (scenario === 'revoked') {
    groups.shift()
    refresh()
  } else {
    if (scenario === 'profile') session.profileId = 'second'
    reset()
  }
  await screen.findAllByLabelText('Group info for Atlas')
  await reply()
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(send).not.toHaveBeenCalledWith('groups.channels.info', expect.anything())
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

it('uses only the refreshed general ID after a channel write is denied', async () => {
  const { group, session, channels } = mount()
  const original = session.request
  const send = vi.spyOn(session, 'request')
  fireEvent.click(await screen.findByLabelText('Open #Design'))
  const mute = await screen.findByRole('switch', { name: 'Mute notifications' })
  group.channels[0].channelId = 'new-general'
  channels.find(c => c.groupId === group.groupId && c.isGeneral)!.channelId = 'new-general'
  // Only the mute is refused: channel info also asks what works in the Group.
  let denied = false
  send.mockImplementation(((method: string, input: unknown) => {
    if (method !== 'groups.channels.mute' || denied) return original(method as never, input as never)
    denied = true
    return Promise.reject({ code: 'access_denied' })
  }) as unknown as typeof original)
  fireEvent.click(mute)
  await screen.findByText('Everyone in this Group')
  expect(denied).toBe(true)
  expect(screen.getAllByLabelText('Open #general')[0]).toHaveAttribute('aria-current', 'true')
  expect(send.mock.calls.filter(([method]) => method === 'groups.channels.info').at(-1)).toEqual(['groups.channels.info', { groupId: 'atlas', channelId: 'new-general' }])
  expect(screen.queryByText('#Design')).toBeNull()
})

it.each(['removed', 'general denied'])('ends a denied channel fallback when %s', async scenario => {
  const sample = atlasPreview()
  const request = sample.session.request
  const attempts: string[] = []
  sample.session.request = (async (method: Method, input: Input<Method>) => {
    if (method === 'groups.channels.info' && 'channelId' in input) {
      attempts.push(input.channelId!)
      if (scenario === 'removed') sample.groups.shift()
      if (attempts.length <= 2) throw { code: 'access_denied' }
    }
    return request(method, input)
  }) as Request
  mount(sample)
  const design = await screen.findByLabelText('Open #Design')
  await act(async () => { fireEvent.click(design) })
  expect(attempts).toEqual(scenario === 'removed' ? ['d'] : ['d', 'g'])
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('ignores an old channel denial after a fresh view opens', async () => {
  const { session, refresh } = mount()
  const design = await screen.findByLabelText('Open #Design')
  let deny!: () => void
  const delayed = new Promise<never>((_, reject) => { deny = () => reject({ code: 'access_denied' }) })
  const request = session.request
  vi.spyOn(session, 'request').mockImplementationOnce(request).mockReturnValueOnce(delayed)
  fireEvent.click(design)
  refresh()
  await screen.findByText('#Design')
  await act(async () => { deny() })
  expect(screen.getByText('#Design')).toBeInTheDocument()
  expect(screen.queryByText('Everyone in this Group')).toBeNull()
})

it('disables open channel controls on disconnect, including dispatch before the next render', async () => {
  const sample = boundedAtlas(2)
  const { session, availability } = mount(sample)
  const send = vi.spyOn(session, 'request')
  fireEvent.click(await screen.findByLabelText('Open #Design'))
  const mute = await screen.findByRole('switch', { name: 'Mute notifications' })
  const posting = screen.getByRole('switch', { name: 'Only admins can post' })
  act(() => {
    availability(false)
    fireEvent.click(mute)
    fireEvent.click(posting)
  })
  expect(mute).toBeDisabled()
  expect(posting).toBeDisabled()
  expect(screen.getByText('Manage access').closest('button')).toBeDisabled()
  expect(screen.getByText('Notes')).toBeInTheDocument()
  expect(screen.getAllByText('Add channel')[0]).toBeDisabled()
  act(() => availability(true))
  expect(mute).not.toBeInTheDocument()
  const fresh = await screen.findByRole('switch', { name: 'Mute notifications' })
  expect(fresh).not.toBe(mute)
  expect(fresh).toBeEnabled()
  expect(screen.getByRole('switch', { name: 'Only admins can post' })).toBeEnabled()
  expect(screen.getByRole('button', { name: 'Manage access' })).toBeEnabled()
  expect(sample.listReads()).toBe(2)
  expect(send).not.toHaveBeenCalledWith('groups.channels.mute', expect.anything())
  expect(send).not.toHaveBeenCalledWith('groups.channels.posting', expect.anything())
})

it.each(['channel', 'general', 'removed'])('revalidates the open target on reconnect: %s', async outcome => {
  const sample = boundedAtlas(2)
  const request = sample.session.request
  let reconnecting = false
  let releaseList!: () => void
  let releaseDetails!: () => void
  const listing = new Promise<void>(resolve => { releaseList = resolve })
  const loading = new Promise<void>(resolve => { releaseDetails = resolve })
  const send = vi.fn(async (method: Method, input: Input<Method>) => {
    if (reconnecting && method === 'groups.list') await listing
    if (reconnecting && method === 'groups.channels.info') await loading
    return request(method, input)
  })
  sample.session.request = send as Request
  const { group, groups, availability } = mount(sample)
  fireEvent.click(await screen.findByLabelText('Open #Design'))
  const stale = await screen.findByRole('switch', { name: 'Mute notifications' })
  act(() => availability(false))
  if (outcome === 'removed') groups.shift()
  if (outcome === 'general') group.channels = group.channels.filter(c => c.isGeneral)
  group.revision = '9007199254740994'
  group.members[1].name = 'Josephine'
  reconnecting = true
  act(() => {
    availability(true)
    availability(true)
    fireEvent.click(stale)
  })
  expect(screen.getByText('Loading Groups…')).toBeInTheDocument()
  expect(screen.queryByText('#Design')).toBeNull()
  expect(screen.queryByText('Jo')).toBeNull()
  expect(stale).not.toBeInTheDocument()
  await act(async () => { releaseList() })
  expect(sample.listReads()).toBe(2)
  expect(screen.queryByRole('switch')).toBeNull()
  expect(screen.queryByText('Jo')).toBeNull()
  expect(send.mock.calls.filter(([, input]) => 'opId' in input)).toHaveLength(0)
  await act(async () => { releaseDetails() })
  if (outcome === 'removed') {
    expect(screen.queryByRole('dialog')).toBeNull()
  } else {
    expect(screen.getByText(outcome === 'general' ? '#general' : '#Design')).toBeInTheDocument()
    expect(screen.getByText('Josephine')).toBeInTheDocument()
    expect(screen.getByRole('switch', { name: 'Mute notifications' })).toBeEnabled()
  }
})

it('preserves an open Group but blocks both permission edits while offline', async () => {
  const { session, availability } = mount()
  const send = vi.spyOn(session, 'request')
  fireEvent.click((await screen.findAllByLabelText('Group info for Atlas'))[0])
  await screen.findByText('Manage Group')
  act(() => availability(false))
  for (const control of screen.getAllByRole('switch')) {
    expect(control).toBeDisabled()
    fireEvent.click(control)
  }
  expect(screen.getByText('Reconnect to make changes.')).toBeInTheDocument()
  expect(send).not.toHaveBeenCalledWith('groups.permissions', expect.anything())
})

it('disables a removal confirmation already open over the channel form', async () => {
  const { session, availability } = mount()
  const send = vi.spyOn(session, 'request')
  fireEvent.click(await screen.findByLabelText('Open #Design'))
  fireEvent.click(await screen.findByText('Manage access'))
  fireEvent.click(screen.getByRole('switch', { name: /^Jo / }))
  fireEvent.click(screen.getByText('Save changes'))
  const confirm = screen.getByRole('button', { name: 'Remove and save' })
  act(() => availability(false))
  expect(confirm).toBeDisabled()
  fireEvent.click(confirm)
  expect(send).not.toHaveBeenCalledWith('groups.channels.update', expect.anything())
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
