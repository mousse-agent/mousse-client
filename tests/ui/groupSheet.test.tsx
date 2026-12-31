import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { GroupSheet } from '../../src/ui/groups/GroupSheet'
import type { ChannelInfo, Request } from '../../src/ui/groups/contract'
import { atlas, design } from './atlas'

afterEach(cleanup)

/** What works in the Group is asked beside the calls a test answers in order: here, none of the newer parts. */
const apart = (request: ReturnType<typeof vi.fn>) => ((method: string, input: unknown) =>
  (method === 'groups.features' ? Promise.resolve({ methods: [] }) : request(method, input))) as Request

function open(group = atlas(), channel?: ChannelInfo, chat = false, manage = false) {
  if (channel && !channel.isGeneral) group.channels.push(channel)
  const request = vi.fn().mockResolvedValueOnce(group)
  if (channel) request.mockResolvedValueOnce(channel)
  const reload = vi.fn()
  const canWrite = vi.fn(() => true)
  render(<GroupSheet summary={group} target={{ groupId: group.groupId, channelId: channel?.channelId }}
    create={vi.fn()} directory={{ sessionVersion: 1, version: 1, readVersion: 0, groups: [group], status: 'ready', refresh: vi.fn(), revalidate: vi.fn(), current: () => true, canWrite,
      session: { profileId: 'p', sessionId: 's', writable: true, chat, manage, request: apart(request) } }}
    show={vi.fn()} reload={reload} />)
  return { request, reload, canWrite }
}

it('sends both permissions with the revision shown and the same operation ID on a timeout', async () => {
  const { request, reload } = open()
  request.mockRejectedValueOnce({ code: 'timeout' }).mockResolvedValueOnce({ revision: '9007199254740994' })
  fireEvent.click(await screen.findByRole('switch', { name: 'Members can invite people' }))
  expect(request).toHaveBeenLastCalledWith('groups.permissions', {
    groupId: 'atlas', opId: expect.stringMatching(/^[0-9a-f]{32}$/), expectedRevision: '9007199254740993',
    membersCanAddChannels: true, membersCanInvite: true,
  })
  fireEvent.click(await screen.findByText('Try again'))
  await waitFor(() => expect(reload).toHaveBeenCalledOnce())
  expect(request.mock.calls[2]).toEqual(request.mock.calls[1])
})

it('rechecks availability inside the retry callback even before the button is disabled', async () => {
  const { request, canWrite } = open()
  request.mockRejectedValueOnce({ code: 'timeout' })
  fireEvent.click(await screen.findByRole('switch', { name: 'Members can invite people' }))
  const retry = await screen.findByText('Try again')
  canWrite.mockReturnValue(false)
  fireEvent.click(retry)
  expect(request).toHaveBeenCalledTimes(2)
})

it('requires a channel grant even for the owner', async () => {
  const group = atlas()
  const { reload } = open(group, { ...design(group), memberIds: ['jo'] })
  await waitFor(() => expect(reload).toHaveBeenCalledWith(
    { groupId: group.groupId, fallbackFor: group.myMemberId }, expect.stringContaining('access'),
  ))
  expect(screen.queryByText('Jo')).toBeNull()
})

it('derives general from everyone, forbids narrowing it and sends posting policy with a revision', async () => {
  const group = atlas()
  const { request, reload } = open(group, { ...design(group), ...group.channels[0], memberIds: [], botIds: [] })
  expect(await screen.findByText('Everyone in this Group')).toBeInTheDocument()
  expect(screen.getByText('Notes')).toBeInTheDocument()
  expect(screen.getByText('Jo')).toBeInTheDocument()
  expect(screen.queryByText('Manage access')).toBeNull()
  request.mockRejectedValueOnce({ code: 'stale_revision' })
  fireEvent.click(screen.getByRole('switch', { name: 'Only admins can post' }))
  expect(request).toHaveBeenLastCalledWith('groups.channels.posting', {
    groupId: 'atlas', channelId: 'g', opId: expect.any(String), expectedRevision: group.revision, adminsOnly: true,
  })
  await waitFor(() => expect(reload).toHaveBeenCalledWith(undefined, expect.stringContaining('changed')))
})

it('lets an ordinary member mute a read-only channel without a revision', async () => {
  const group = atlas()
  group.members[0].role = group.role = 'member'
  const { request } = open(group, { ...design(group), canManage: false })
  expect(await screen.findByRole('switch', { name: 'Only admins can post' })).toBeDisabled()
  expect(screen.queryByText('Manage access')).toBeNull()
  expect(screen.queryByText('Build')).toBeNull()
  request.mockResolvedValueOnce({ muted: true })
  fireEvent.click(screen.getByRole('switch', { name: 'Mute notifications' }))
  expect(request).toHaveBeenLastCalledWith('groups.channels.mute', {
    groupId: 'atlas', channelId: 'd', opId: expect.any(String), muted: true,
  })
  await waitFor(() => expect(screen.getByRole('switch', { name: 'Mute notifications' })).toBeEnabled())
})

it('keeps the chat out of Channel info, also when the profile reports chat', async () => {
  const group = atlas()
  open(group, design(group), true)
  expect(await screen.findByText('Mute notifications')).toBeInTheDocument()
  expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull()
  expect(screen.queryByRole('list', { name: 'Messages' })).toBeNull()
})

it('shows join requests on Group info only when the profile can manage', async () => {
  const { request } = open(atlas(), undefined, false, true)
  request.mockResolvedValueOnce({ groupId: 'atlas', requests: [] })
  expect(await screen.findByText('No one is waiting to join.')).toBeInTheDocument()
  cleanup()
  open()
  expect(await screen.findByRole('switch', { name: 'Members can invite people' })).toBeInTheDocument()
  expect(screen.queryByText('Join requests')).toBeNull()
})

it('offers Delete Group to the owner on Group info when the profile can manage', async () => {
  const { request } = open(atlas(), undefined, false, true)
  request.mockResolvedValueOnce({ groupId: 'atlas', requests: [] })
  expect(await screen.findByRole('button', { name: 'Delete Group' })).toBeInTheDocument()
})

it('counts on Group info only the channels still in the list as not live', async () => {
  const group = atlas()
  const request = vi.fn().mockResolvedValueOnce(group)
  render(<GroupSheet summary={group} target={{ groupId: 'atlas' }} create={vi.fn()}
    directory={{ sessionVersion: 1, version: 1, readVersion: 0, groups: [group], status: 'ready', refresh: vi.fn(), revalidate: vi.fn(), current: () => true, canWrite: () => true,
      notLive: new Map([['atlas', ['g', 'gone', 'also-gone']]]),
      session: { profileId: 'p', sessionId: 's', writable: true, request: request as unknown as Request } }}
    show={vi.fn()} reload={vi.fn()} />)
  expect(await screen.findByText('New messages in 1 of the channels do not show by themselves. This Group’s server needs an update.')).toBeVisible()
})

it('lays out Group info like the desktop panel: its picture, totals, actions, then counted sections', async () => {
  const group = atlas()
  open(group, undefined, false, true)
  const manage = await screen.findByRole('button', { name: 'Manage Group' })
  const hero = manage.closest('.mg-hero')!
  expect(hero.querySelector('.m-chat-avatar')).toHaveTextContent('A')
  expect(hero.querySelector('.mg-actions')).toContainElement(manage)
  expect(screen.getByRole('heading', { name: `People · ${group.members.length}` })).toBeInTheDocument()
  expect(screen.getByRole('heading', { name: `Bots · ${group.bots.length}` })).toBeInTheDocument()
  expect(screen.getByRole('switch', { name: 'Members can add channels' })).toBeEnabled()
  expect(screen.getByRole('button', { name: 'Delete Group' })).toBeInTheDocument()
})

it.each([[0, 'Forever'], [1, '1 day'], [30, '30 days']])('says how long messages are kept: %s is %s', async (retentionDays, words) => {
  open({ ...atlas(), retentionDays }, undefined, false, true)
  expect((await screen.findByText('Message retention')).textContent).toBe(`Message retention ${words}`)
  fireEvent.click(screen.getByRole('button', { name: 'Manage Group' }))
  expect(await screen.findByText(`Now ${words}. 0 keeps messages forever.`)).toBeInTheDocument()
})

it.each([true, false])('names the owner of a bot here who can read the channel without being chosen (not chosen: %s)', async apartFrom => {
  const group = atlas()
  const bot = group.bots[0]!
  const owner = group.members.find(m => m.memberId === bot.ownerMemberId)!
  open(group, { ...design(group), memberIds: group.members.filter(m => m !== owner || !apartFrom).map(m => m.memberId), botIds: [bot.botId] })
  expect(await screen.findByText(`Only these people and bots have access.${apartFrom ? ` ${owner.name} can read it too, as the owner of a bot here.` : ''}`)).toBeInTheDocument()
})

it('names bots only where there are some', async () => {
  const group = atlas()
  open(group, { ...design(group), botIds: [] })
  expect(await screen.findByText('Only these people have access.')).toBeInTheDocument()
  expect(screen.queryByRole('region', { name: 'Bots' })).toBeNull()
  cleanup()
  const people = { ...atlas(), bots: [] }
  open(people)
  expect(await screen.findByText('Everyone in this Group joins #general.')).toBeInTheDocument()
  expect(screen.queryByRole('region', { name: 'Bots' })).toBeNull()
})

it('keeps Channel info to its settings and members, with Manage access among the actions', async () => {
  const group = atlas()
  open(group, design(group))
  const access = await screen.findByRole('button', { name: 'Manage access' })
  expect(access.closest('.mg-actions')).not.toBeNull()
  expect(access.closest('.mg-hero')!.querySelector('.mg-symbol svg')).not.toBeNull()
  expect(screen.getByRole('switch', { name: 'Mute notifications' })).toBeEnabled()
  expect(screen.getByRole('switch', { name: 'Only admins can post' })).toBeEnabled()
  expect(screen.getByRole('heading', { name: /^People · \d+$/ })).toBeInTheDocument()
  expect(screen.queryByRole('textbox')).toBeNull()
})

function sheet(group: ReturnType<typeof atlas>, channel?: ChannelInfo) {
  if (channel && !channel.isGeneral) group.channels.push(channel)
  const request = vi.fn().mockResolvedValueOnce(group)
  if (channel) request.mockResolvedValueOnce(channel)
  const view = (writable: boolean) => (
    <GroupSheet summary={group} target={{ groupId: group.groupId, channelId: channel?.channelId }} create={vi.fn()}
      directory={{ sessionVersion: 1, version: 1, readVersion: 0, groups: [group], status: 'ready', refresh: vi.fn(), revalidate: vi.fn(), current: () => true, canWrite: () => writable,
        session: { profileId: 'p', sessionId: 's', writable, chat: false, manage: true, request: apart(request) } }}
      show={vi.fn()} reload={vi.fn()} />
  )
  const { rerender } = render(view(true))
  return (writable: boolean) => rerender(view(writable))
}

it('turns Group info actions and switches off while the profile cannot write, and back on after', async () => {
  const group = atlas()
  const set = sheet(group)
  expect(await screen.findByRole('button', { name: 'Manage Group' })).toBeEnabled()
  set(false)
  expect(screen.getByRole('button', { name: 'Manage Group' })).toBeDisabled()
  expect(screen.getByRole('switch', { name: 'Members can invite people' })).toBeDisabled()
  expect(screen.getByText('Reconnect to make changes.')).toBeInTheDocument()
  set(true)
  expect(screen.getByRole('button', { name: 'Manage Group' })).toBeEnabled()
  expect(screen.getByRole('switch', { name: 'Members can invite people' })).toBeEnabled()
  expect(screen.queryByText('Reconnect to make changes.')).toBeNull()
})

it('turns Channel info actions and switches off while the profile cannot write, and back on after', async () => {
  const group = atlas()
  const set = sheet(group, design(group))
  expect(await screen.findByRole('button', { name: 'Manage access' })).toBeEnabled()
  set(false)
  expect(screen.getByRole('button', { name: 'Manage access' })).toBeDisabled()
  expect(screen.getByRole('switch', { name: 'Mute notifications' })).toBeDisabled()
  expect(screen.getByRole('switch', { name: 'Only admins can post' })).toBeDisabled()
  set(true)
  expect(screen.getByRole('button', { name: 'Manage access' })).toBeEnabled()
  expect(screen.getByRole('switch', { name: 'Mute notifications' })).toBeEnabled()
})

it('keeps Leave or Delete with the Group actions at the top, asking once before it runs', async () => {
  const group = atlas()
  sheet(group)
  const remove = await screen.findByRole('button', { name: 'Delete Group' })
  const hero = remove.closest('.mg-hero')!
  expect(hero).toContainElement(screen.getByRole('button', { name: 'Manage Group' }))
  fireEvent.click(remove)
  expect(hero).toHaveTextContent(`Delete ${group.name} for everyone?`)
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(screen.getByRole('button', { name: 'Delete Group' })).toBeInTheDocument()
})

it('keeps Channel info open when the Group reads as changed again and again behind it', async () => {
  const group = atlas()
  const channel = design(group)
  group.channels.push(channel)
  const request = vi.fn(async (method: string) => {
    if (method === 'groups.open') return { groupId: 'atlas', channelId: 'd', head: '0', messages: [] }
    return method === 'groups.info' ? group : channel
  })
  const reload = vi.fn()
  const reread = vi.fn()
  const directory = (summary: typeof group) => ({
    sessionVersion: 1, version: 1, readVersion: 0, groups: [summary], status: 'ready' as const, refresh: vi.fn(), reread,
    revalidate: vi.fn(), current: () => true, canWrite: () => true,
    session: { profileId: 'p', sessionId: 's', writable: true, chat: true, request: request as unknown as Request },
  })
  const target = { groupId: 'atlas', channelId: 'd' }
  const view = (summary: typeof group) => <GroupSheet summary={summary} target={target} create={vi.fn()}
    directory={directory(summary)} show={vi.fn()} reload={reload} />
  const { rerender } = render(view(group))
  await screen.findByRole('switch', { name: 'Only admins can post' })
  // The list moved on, and the Group moved on again before its details were read: twice for the same list.
  const listed = { ...group, revision: '9007199254740994' }
  group.revision = channel.revision = '9007199254740995'
  rerender(view(listed))
  await waitFor(() => expect(reread).toHaveBeenCalledOnce())
  rerender(view({ ...listed }))
  await act(async () => {})
  expect(reread).toHaveBeenCalledOnce()
  expect(reload).not.toHaveBeenCalled()
  expect(screen.getByRole('switch', { name: 'Only admins can post' })).toBeDisabled()
})
