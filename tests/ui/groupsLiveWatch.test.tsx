import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Changed, GroupsSource, Request } from '../../src/ui/groups/contract'
import { GroupsTree } from '../../src/ui/groups/GroupsTree'
import { nativeGroups } from '../../src/ui/groups/native'
import { useGroups } from '../../src/ui/groups/useGroups'
import { atlas } from './atlas'

const engine = vi.hoisted(() => ({ hostedSession: vi.fn(), hostedWatch: vi.fn(), hostedUnwatch: vi.fn() }))
vi.mock('../../src/net/engine/plugin', () => ({ nativeMousseNet: () => engine }))
vi.mock('@capacitor/core', async original => ({
  ...await original<object>(),
  Capacitor: { isNativePlatform: () => true, isPluginAvailable: () => true, getPlatform: () => 'android' },
}))


afterEach(() => { cleanup(); localStorage.clear(); vi.clearAllMocks() })

const channel = (channelId: string) => ({ channelId, name: channelId, isGeneral: false, unread: 0 })

it('drops pending readers on a change and waits for a current list after a failed reload', async () => {
  const place = { groupId: 'atlas', channelId: 'g' }
  let notify!: (event: Changed) => void
  let reset!: () => void
  let finish!: (reply: unknown) => void
  const audience = vi.fn().mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const list = vi.fn().mockResolvedValueOnce({ groups: [{ ...atlas(), revision: '2' }] })
    .mockRejectedValueOnce({ code: 'offline' })
    .mockResolvedValueOnce({ groups: [{ ...atlas(), revision: '2' }] })
    .mockResolvedValue({ groups: [{ ...atlas(), revision: '3' }] })
  const source: GroupsSource = {
    session: async () => ({
      profileId: 'p', sessionId: 's', writable: false,
      request: ((method: string) => method === 'groups.list' ? list() : audience()) as Request,
    }),
    listen: async (change, switched) => { notify = change; reset = switched; return () => {} },
  }
  const { result } = renderHook(() => useGroups(true, source))
  await waitFor(() => expect(result.current?.status).toBe('ready'))
  const read = () => result.current!.session.request('groups.audience', place)
  const old = read()
  await act(async () => notify({ ...place, reason: 'revision', revision: '3' }))
  finish({ version: 2 })
  await expect(old).rejects.toMatchObject({ code: 'stale_revision' })
  expect(result.current!.permissionsPending?.has('atlas')).toBe(true)
  await act(async () => notify({ groupId: '', reason: 'connected' }))
  await expect(read()).rejects.toMatchObject({ code: 'stale_revision' })
  await act(async () => notify({ ...place, reason: 'permissions', what: 'audience' }))
  expect(result.current!.permissionsPending?.has('atlas')).toBe(false)
  audience.mockResolvedValueOnce({ version: 2 }).mockResolvedValueOnce({ version: 3 })
  await expect(read()).rejects.toMatchObject({ code: 'stale_revision' })
  await expect(read()).resolves.toMatchObject({ version: 3 })
  // A restored older directory with matching older readers cannot roll this sign-in back.
  list.mockResolvedValueOnce({ groups: [{ ...atlas(), revision: '2' }] })
  await act(async () => notify({ ...place, reason: 'resumed' }))
  expect(result.current!.permissionsPending?.has('atlas')).toBe(true)
  await act(async () => notify({ groupId: '', reason: 'connected' }))
  expect(result.current!.permissionsPending?.has('atlas')).toBe(false)
  audience.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const obsolete = read()
  await act(async () => reset())
  finish({ version: 3 })
  await expect(obsolete).rejects.toMatchObject({ code: 'stale_revision' })
})

async function mount() {
  let changed!: (event: Changed) => void
  let group = atlas()
  const watch = vi.fn(async (_groupId: string, _channelIds: string[]) => {})
  const unwatch = vi.fn(async (_groupId: string) => {})
  const list = vi.fn(async () => ({ groups: [group] }))
  const infos: (() => Promise<unknown>)[] = []
  const source: GroupsSource = {
    session: async () => ({
      profileId: 'p', sessionId: 's', writable: true, chat: true, watch, unwatch,
      request: ((method: string, input: { channelId?: string }) => {
        if (method === 'groups.list') return list()
        if (method === 'groups.info') return infos.length ? infos.shift()!() : Promise.resolve(group)
        if (method === 'groups.open') return Promise.resolve({ ...input, messages: [] })
        const { revision, members, bots, channels } = group
        return Promise.resolve({ ...channels.find(c => c.channelId === input.channelId), groupId: 'atlas', revision, memberIds: members.map(m => m.memberId), botIds: bots.map(b => b.botId), canManage: true, adminsOnly: false, muted: false })
      }) as unknown as Request,
    }),
    listen: async notify => { changed = notify; return () => {} },
  }
  function Chats() {
    const directory = useGroups(true, source)
    return directory ? <GroupsTree directory={directory} /> : null
  }
  render(<Chats />)
  await screen.findByRole('region', { name: 'Atlas' })
  return {
    watch, unwatch, list, infos,
    has: (next: ReturnType<typeof atlas>) => { group = next },
    tell: (event: object) => act(async () => changed({ groupId: 'atlas', ...event } as Changed)),
  }
}

it('watches every channel of the open Group once, however often it is read again', async () => {
  const { watch, unwatch, has, tell } = await mount()
  const many = atlas()
  many.channels.push(...Array.from({ length: 9 }, (_, i) => channel(`c${i}`)))
  has(many)
  await tell({ reason: 'revision', revision: '1' })
  fireEvent.click(await screen.findByLabelText('Open #general'))
  await screen.findByRole('textbox')
  // The one on screen first.
  const ids = ['g', ...many.channels.map(c => c.channelId).filter(id => id !== 'g').sort()]
  expect(watch.mock.calls).toEqual([['atlas', ids]])

  for (const reason of ['message', 'read', 'ended', 'resumed']) await tell({ reason })
  expect(watch).toHaveBeenCalledTimes(1)

  // One more channel, then one less.
  has({ ...many, channels: [...many.channels, channel('new')] })
  await tell({ reason: 'message' })
  has(many)
  await tell({ reason: 'message' })
  expect(watch.mock.calls.slice(1)).toEqual([['atlas', [...ids, 'new']], ['atlas', ids]])
  expect(unwatch).not.toHaveBeenCalled()

  fireEvent.click(screen.getByLabelText('Back'))
  expect(unwatch.mock.calls).toEqual([['atlas']])
})

it('starts to watch once the sheet is loaded, so that messages never hold up its loading', async () => {
  const { watch, infos } = await mount()
  let answer!: (group: unknown) => void
  infos.push(() => new Promise(resolve => { answer = resolve }))
  fireEvent.click(await screen.findByLabelText('Open #general'))
  await screen.findByText('Loading…')
  expect(watch).not.toHaveBeenCalled()
  await act(async () => answer(atlas()))
  expect(watch).toHaveBeenCalledTimes(1)
})

it('reads the list again, with the sheet open, when the live watch ends or goes on', async () => {
  const { list, tell } = await mount()
  fireEvent.click(await screen.findByLabelText('Open #general'))
  const text = await screen.findByRole('textbox')
  fireEvent.change(text, { target: { value: 'half a thought' } })
  for (const [reason, reads] of [['ended', 2], ['resumed', 3]] as const) {
    await tell({ reason })
    expect(list).toHaveBeenCalledTimes(reads)
    expect(screen.getByRole('textbox')).toBe(text)
  }
  expect(text).toHaveValue('half a thought')
})

it('asks for the channel on screen first, and says which ones an older server leaves out until it is updated', async () => {
  const { watch, list, has, tell } = await mount()
  const many = atlas()
  many.channels.push(...Array.from({ length: 9 }, (_, i) => channel(`c${i}`)))
  has(many)
  await tell({ reason: 'revision', revision: '1' })
  fireEvent.click(await screen.findByLabelText('Expand Atlas').catch(() => screen.getByRole('region', { name: 'Atlas' })))
  fireEvent.click(await screen.findByLabelText('Open #c8'))
  await screen.findByRole('textbox')
  expect(watch.mock.calls[0][1][0]).toBe('c8')
  expect([...watch.mock.calls[0][1]].sort()).toEqual(many.channels.map(c => c.channelId).sort())

  const reads = list.mock.calls.length
  const here = 'New messages do not show by themselves here. This Group’s server needs an update.'
  await tell({ reason: 'coverage', notLive: ['c8', 'g'] })
  const text = screen.getByRole('textbox')
  expect(screen.getByText(here)).toBeVisible()
  // Others are not this channel's business, and it stays with a list that is read again.
  await tell({ reason: 'coverage', notLive: ['c1', 'g'] })
  expect(screen.queryByText(here)).toBeNull()
  await tell({ reason: 'message' })
  fireEvent.click(screen.getByLabelText('Back'))
  // Group info says so for the Group, without a chat or a watch of its own.
  fireEvent.click(screen.getByLabelText('Group info for Atlas'))
  const some = 'New messages in 2 of the channels do not show by themselves. This Group’s server needs an update.'
  expect(await screen.findByText(some)).toBeVisible()
  expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull()
  // The server is updated.
  await tell({ reason: 'coverage', notLive: [] })
  expect(screen.queryByText(some)).toBeNull()
  // Only the counts of the Group were read.
  expect(list).toHaveBeenCalledTimes(reads)
  expect(text).not.toBeInTheDocument()
})

it('counts what came in a channel before it was live, once it is', async () => {
  const { list, has, tell } = await mount()
  const two = atlas()
  two.channels = [{ ...two.channels[0], unread: 0 }, channel('plans')]
  has(two)
  await tell({ reason: 'revision', revision: '1' })
  fireEvent.click(await screen.findByLabelText('Open #general'))
  await screen.findByRole('textbox')
  const reads = list.mock.calls.length
  await tell({ reason: 'coverage', notLive: ['plans'] })
  await tell({ reason: 'coverage', notLive: ['plans'] })
  expect(list).toHaveBeenCalledTimes(reads)
  has({ ...two, channels: [two.channels[0], { ...channel('plans'), unread: 4 }] })
  await tell({ reason: 'coverage', notLive: [] })
  expect(list).toHaveBeenCalledTimes(reads)
  fireEvent.click(screen.getByLabelText('Back'))
  expect(screen.getByLabelText('4 unread')).toBeVisible()
})

it('takes a word of reactions for the open channel alone: no list, message or readers are read for it', async () => {
  const { list, tell } = await mount()
  fireEvent.click(await screen.findByLabelText('Open #general'))
  const box = await screen.findByRole('textbox')
  const reads = list.mock.calls.length
  for (const event of [{ channelId: 'g', messageId: 'm1', version: '1' }, { channelId: 'other', messageId: 'm2', version: '1' }, {}]) await tell({ reason: 'reaction', ...event })
  expect(list).toHaveBeenCalledTimes(reads)
  expect(screen.getByRole('textbox')).toBe(box)
})

it('has reactions only with a build whose client reads and gives them', async () => {
  const built = async (permissionMethods?: string[]) => {
    engine.hostedSession.mockResolvedValue({ profileId: 'p', sessionId: 's', permissionMethods })
    return (await nativeGroups(true)!.session())!.reactions
  }
  expect(await built(['groups.features', 'groups.reactions', 'groups.react'])).toBe(true)
  expect(await built(['groups.features', 'groups.reactions'])).toBe(false)
  expect(await built()).toBe(false)
})

it('hands the phone each watch only after the one before it', async () => {
  const calls: string[] = []
  let first!: () => void
  engine.hostedSession.mockResolvedValue({ profileId: 'p', sessionId: 's' })
  engine.hostedUnwatch.mockImplementation(() => { calls.push('unwatch'); return new Promise<void>((_, reject) => { first = () => reject(new Error('closed')) }) })
  engine.hostedWatch.mockImplementation(async () => { calls.push('watch') })
  const session = (await nativeGroups(true)!.session())!
  const stopped = session.unwatch!('atlas').catch(() => 'failed')
  const watched = session.watch!('atlas', ['g'])
  await act(async () => {})
  expect(calls).toEqual(['unwatch'])
  // One that fails holds up nothing.
  first()
  expect(await stopped).toBe('failed')
  await watched
  expect(calls).toEqual(['unwatch', 'watch'])
})

it('reads nothing when a watch only starts again, as each time the app leaves the screen, and everything once it goes on', async () => {
  const { list, tell } = await mount()
  expect(list).toHaveBeenCalledTimes(1)
  // Told while the page still counts as seen.
  await tell({ reason: 'ended', error: 'restarting' })
  expect(list).toHaveBeenCalledTimes(1)
  await tell({ reason: 'resumed' })
  expect(list).toHaveBeenCalledTimes(2)
  // Or it could not start: that is read.
  await tell({ reason: 'ended', error: 'restarting' })
  await tell({ reason: 'ended', error: 'unavailable' })
  expect(list).toHaveBeenCalledTimes(3)
})

describe('a removal of this person or this device, heard by the Group page itself', () => {
  const refusal = 'This device is no longer allowed in this Group.'
  const page = async () => {
    const opened = await mount()
    fireEvent.click(await screen.findByLabelText('Group info for Atlas'))
    await waitFor(() => expect(opened.watch).toHaveBeenCalledWith('atlas', ['g']))
    return opened
  }
  const removed = () => ({ ...atlas(), unreachable: 'access_denied', channels: [], members: [], bots: [] })

  it('starts to watch once the page is loaded, so that the watch never holds up its loading', async () => {
    const { watch, infos } = await mount()
    let answer!: (group: unknown) => void
    infos.push(() => new Promise(resolve => { answer = resolve }))
    fireEvent.click(await screen.findByLabelText('Group info for Atlas'))
    await screen.findByText('Loading…')
    expect(watch).not.toHaveBeenCalled()
    await act(async () => answer(atlas()))
    expect(watch).toHaveBeenCalledWith('atlas', ['g'])
  })

  it('starts no watch while its read fails, and starts one once Try again loads it', async () => {
    const { watch, infos } = await mount()
    infos.push(() => Promise.reject({ code: 'offline' }))
    fireEvent.click(await screen.findByLabelText('Group info for Atlas'))
    const again = await screen.findByRole('button', { name: 'Try again' })
    expect(watch).not.toHaveBeenCalled()
    fireEvent.click(again)
    await waitFor(() => expect(watch).toHaveBeenCalledWith('atlas', ['g']))
    expect(watch).toHaveBeenCalledTimes(1)
  })

  it('lets go of a Group that is gone by the time its page first reads it, with no watch to say so', async () => {
    const { watch, list, infos } = await mount()
    infos.push(() => Promise.reject({ code: 'not_found' }))
    list.mockResolvedValue({ groups: [] })
    const reads = list.mock.calls.length
    fireEvent.click(await screen.findByLabelText('Group info for Atlas'))
    expect(await screen.findByText('You no longer have access.')).toBeVisible()
    expect(list.mock.calls.length).toBeGreaterThan(reads)
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Atlas' })).toBeNull())
    expect(screen.queryByText('Could not load these details.')).toBeNull()
    expect(watch).not.toHaveBeenCalled()
  })

  it('watches the Group while its page is open, as its chat does, and stops when it closes', async () => {
    const { watch, unwatch } = await page()
    expect(watch).toHaveBeenCalledTimes(1)
    cleanup()
    expect(unwatch).toHaveBeenCalledWith('atlas')
  })

  it('lets go of the Group at once when the watch says access ended, also against a list read before', async () => {
    const { list, has, tell } = await page()
    expect(screen.getAllByText(/\bJo\b/).length).toBeGreaterThan(0)
    // A list that began before the removal, and answers after it.
    let late!: (answer: { groups: ReturnType<typeof atlas>[] }) => void
    list.mockImplementationOnce(() => new Promise(resolve => { late = resolve }))
    await tell({ reason: 'revision', revision: '9007199254740994' })
    has(removed())
    await tell({ reason: 'ended', error: 'access_denied' })
    expect(await screen.findByText(refusal, { exact: false })).toBeVisible()
    expect(screen.queryByText(/\bJo\b/)).toBeNull()
    await act(async () => late({ groups: [atlas()] }))
    expect(screen.queryByText(/\bJo\b/)).toBeNull()
    expect(screen.getByText(refusal, { exact: false })).toBeVisible()
  })

  it('takes a passing loss of the connection for no removal', async () => {
    const { tell } = await page()
    for (const error of ['unavailable', 'offline', 'restarting']) await tell({ reason: 'ended', error })
    expect(screen.getAllByText(/\bJo\b/).length).toBeGreaterThan(0)
    expect(screen.queryByText(refusal, { exact: false })).toBeNull()
  })

  it('shows the Group again once this person was added back', async () => {
    const { has, tell } = await page()
    has(removed())
    await tell({ reason: 'ended', error: 'access_denied' })
    await screen.findByText(refusal, { exact: false })
    has(atlas())
    await tell({ reason: 'resumed' })
    await waitFor(() => expect(screen.getAllByText(/\bJo\b/).length).toBeGreaterThan(0))
    expect(screen.queryByText(refusal, { exact: false })).toBeNull()
  })
})

it('draws again once it is known what the devices of an owner take, and reads nothing for it', async () => {
  let notify!: (event: Changed) => void, botText = false
  const request = vi.fn().mockResolvedValue({ groups: [atlas()] })
  const source: GroupsSource = {
    session: async () => ({ profileId: 'p', sessionId: 's', writable: true, request: request as Request, uncapped: () => ({ approvals: false, botText }) }),
    listen: async change => { notify = change; return () => {} },
  }
  const { result } = renderHook(() => {
    const directory = useGroups(true, source)
    return { status: directory?.status, botText: directory?.session.uncapped?.('atlas').botText }
  })
  await waitFor(() => expect(result.current).toEqual({ status: 'ready', botText: false }))
  const asked = request.mock.calls.length
  botText = true
  await act(async () => notify({ groupId: 'atlas', reason: 'uncapped' }))
  expect(result.current.botText).toBe(true)
  expect(request).toHaveBeenCalledTimes(asked)
})
