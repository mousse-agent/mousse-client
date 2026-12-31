import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Changed, GroupsSource, Request } from '../../src/ui/groups/contract'
import { GroupsTree } from '../../src/ui/groups/GroupsTree'
import { nativeGroups } from '../../src/ui/groups/native'
import { useGroups } from '../../src/ui/groups/useGroups'
import { atlas } from './atlas'
import { wholePage } from './whole'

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
  const watch = vi.fn(async (_groupId: string, _channelIds: string[], _places?: Record<string, string>) => {})
  const unwatch = vi.fn(async (_groupId: string) => {})
  const list = vi.fn(async () => ({ groups: [group] }))
  const infos: (() => Promise<unknown>)[] = []
  const source: GroupsSource = {
    session: async () => ({
      profileId: 'p', sessionId: 's', writable: true, chat: true, watch, unwatch,
      request: ((method: string, input: { channelId?: string }) => {
        if (method === 'groups.list') return list()
        if (method === 'groups.info') return infos.length ? infos.shift()!() : Promise.resolve(group)
        if (method === 'groups.open') return Promise.resolve(wholePage({ groupId: 'atlas', channelId: input.channelId!, messages: [] }))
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
  const ids = many.channels.map(c => c.channelId).sort()
  // From where the open channel's page was read; the others from now on.
  const place = { g: '' }
  // The chat shows first, and says from where it goes on once it looked at what is saved.
  await waitFor(() => expect(watch).toHaveBeenCalled())
  expect(watch.mock.calls).toEqual([['atlas', ids, place]])

  for (const reason of ['messages', 'read', 'ended', 'resumed']) await tell({ reason, channelId: 'c0' })
  expect(watch).toHaveBeenCalledTimes(1)

  // One more channel, then one less.
  has({ ...many, channels: [...many.channels, channel('new')] })
  await tell({ reason: 'revision', revision: '1' })
  has(many)
  await tell({ reason: 'revision', revision: '1' })
  expect(watch.mock.calls.slice(1)).toEqual([['atlas', [...ids, 'new'], place], ['atlas', ids, place]])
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

it('hands the phone each watch only after the one before it', async () => {
  const calls: string[] = []
  let first!: () => void
  engine.hostedSession.mockResolvedValue({ profileId: 'p', sessionId: 's' })
  engine.hostedUnwatch.mockImplementation(() => { calls.push('unwatch'); return new Promise<void>((_, reject) => { first = () => reject({ code: 'closed' }) }) })
  engine.hostedWatch.mockImplementation(async () => { calls.push('watch') })
  const session = (await nativeGroups(true)!.session())!
  const stopped = session.unwatch!('atlas').catch(() => 'failed')
  const watched = session.watch!('atlas', ['g'], { g: 'there' })
  await act(async () => {})
  expect(calls).toEqual(['unwatch'])
  // One that fails holds up nothing.
  first()
  expect(await stopped).toBe('failed')
  await watched
  expect(calls).toEqual(['unwatch', 'watch'])
})

it('begins a watch anew when the page was loaded anew, as the phone says nothing again of one that goes on', async () => {
  const calls: string[] = []
  engine.hostedSession.mockResolvedValue({ profileId: 'p', sessionId: 'another' })
  engine.hostedUnwatch.mockImplementation(async () => { calls.push('unwatch') })
  engine.hostedWatch.mockImplementation(async ({ places }: { places: object }) => { calls.push(`watch ${JSON.stringify(places)}`) })
  const session = (await nativeGroups(true)!.session())!
  await session.watch!('atlas', ['g'], { g: 'there' })
  await session.watch!('atlas', ['g', 'plans'], { g: 'there' })
  await session.watch!('atlas', ['g'])
  expect(calls).toEqual(['unwatch', 'watch {"g":"there"}', 'watch {"g":"there"}', 'watch {}'])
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
