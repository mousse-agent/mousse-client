import { act, cleanup, renderHook } from '@testing-library/react'
import { flushSync } from 'react-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ComputerView } from '../../src/connection/computerStore'
import { FollowedLists } from '../../src/connection/lists'
import type { ComputerLists, MousseConnection } from '../../src/connection/types'
import type { AccountDevice } from '../../src/net/engine/contract'
import { applyLists, type ListsState } from '../../src/net/liveLists'
import { useGroupsMarks } from '../../src/ui/groups/useGroupsMarks'

const { look } = vi.hoisted(() => ({ look: vi.fn() }))
vi.mock('../../src/ui/groups/native', () => ({ lookForGroups: look }))
beforeEach(() => look.mockClear())
afterEach(cleanup)

const device = (identity: string, kind: AccountDevice['kind'] = 'computer') => ({ identity, endpoint: 'e', kind, platform: 'macOS arm64' }) as AccountDevice
const view = (nodeId: string, groups?: string, change: Partial<ComputerView> = {}): ComputerView => ({
  nodeId, link: 'open', listsState: 'live',
  lists: { projects: [], threads: [], chats: [], bots: [], status: {}, receivedAt: 1, ...(groups ? { groups } : {}) } as ComputerLists,
  ...change,
})

async function mount(devices: () => Promise<AccountDevice[]>, first: ComputerView[], signedIn: string = 'home') {
  const link = signedIn || undefined
  let changed = () => {}
  const connection = { accounts: { devices, onChange: (listener: () => void) => { changed = listener; return () => { changed = () => {} } } } } as unknown as MousseConnection
  type Props = { views: ComputerView[]; link: string | undefined }
  const start = (initialProps: Props) => renderHook(({ views, link }: Props) =>
    useGroupsMarks(connection, new Map(views.map((entry) => [entry.nodeId, entry])), link), { initialProps })
  let hook!: ReturnType<typeof start>
  await act(async () => { hook = start({ views: first, link }) })
  return {
    show: (views: ComputerView[], link: string | null = 'home') => act(async () => hook.rerender({ views, link: link ?? undefined })),
    devicesChanged: () => act(async () => changed()),
    /** Both at once: lists that come in are drawn at once, before the change of the device list is. */
    devicesChangedAndShow: (views: ComputerView[]) => act(async () => {
      changed()
      flushSync(() => hook.rerender({ views, link: 'home' }))
    }),
    again: async (views: ComputerView[]) => {
      hook.unmount()
      await act(async () => { hook = start({ views, link: 'home' }) })
    },
  }
}

it('looks once for each new mark, also one that moved while the phone was away', async () => {
  const { show, again } = await mount(async () => [device('aa')], [view('aa', 'one')])
  expect(look).toHaveBeenCalledTimes(1)
  await show([view('aa', 'one')])
  await again([view('aa', 'one')])
  expect(look).toHaveBeenCalledTimes(1)
  await show([view('aa', 'one', { link: 'closed' })])
  await show([view('aa', 'two')])
  expect(look).toHaveBeenCalledTimes(2)
})

it('is told nothing by saved lists, a link that is down, or a computer that sends no mark', async () => {
  const { show } = await mount(async () => [device('aa'), device('bb')], [view('aa', 'one', { listsState: 'loading' }), view('bb')])
  await show([view('aa', 'two', { link: 'connecting' }), view('bb')])
  expect(look).not.toHaveBeenCalled()
  await show([view('aa', 'two'), view('bb')])
  expect(look).toHaveBeenCalledTimes(1)
})

it('hears only computers of its own Mousse ID, and one found to be so later', async () => {
  let devices = [device('aa'), device('bb', 'client')]
  const { show, devicesChanged } = await mount(async () => devices, [view('BB', 'one'), view('cc', 'one')])
  expect(look).not.toHaveBeenCalled()
  devices = [device('aa'), device('cc')]
  await devicesChanged()
  expect(look).toHaveBeenCalledTimes(1)
  // No longer on it.
  devices = [device('aa')]
  await devicesChanged()
  await show([view('cc', 'two')])
  expect(look).toHaveBeenCalledTimes(1)
})

it('hears nobody signed out, or while the device list cannot be read', async () => {
  let devices = async () => [device('aa')]
  const { show, devicesChanged } = await mount(() => devices(), [view('aa', 'one')], '')
  expect(look).not.toHaveBeenCalled()
  await show([view('aa', 'one')])
  expect(look).toHaveBeenCalledTimes(1)
  devices = () => Promise.reject(new Error())
  await devicesChanged()
  await show([view('aa', 'two')])
  expect(look).toHaveBeenCalledTimes(1)
  await show([view('aa', 'three')], null)
  expect(look).toHaveBeenCalledTimes(1)
})

it('drops a device list that comes after a newer one', async () => {
  let answer!: (devices: AccountDevice[]) => void
  const lists = [() => new Promise<AccountDevice[]>((resolve) => { answer = resolve }), async () => [device('bb')]]
  const { devicesChanged, show } = await mount(() => lists.shift()!(), [view('aa', 'one')])
  await devicesChanged()
  await act(async () => answer([device('aa')]))
  await show([view('aa', 'two')])
  expect(look).not.toHaveBeenCalled()
})

it('reads the mark from the lists as the desktop sends it', () => {
  const full: ListsState = { projects: [], threads: [], bots: [], groups: 'one' }
  const lists = new FollowedLists()
  lists.apply({ seq: 1, full } as never)
  expect(lists.current?.groups).toBe('one')
  lists.apply({ seq: 2, changes: [{ type: 'lists.groups', data: 'two' }] } as never)
  expect(lists.current?.groups).toBe('two')
  // The phone left the Mousse ID there.
  lists.apply({ seq: 3, changes: [{ type: 'lists.groups', data: null }] } as never)
  expect(lists.current).not.toHaveProperty('groups')
  expect(applyLists(full, [{ type: 'lists.later', data: 1 }])).toEqual(full)
  lists.apply({ seq: 4, full: { ...full, groups: 7 } } as never)
  expect(lists.current).not.toHaveProperty('groups')
})

it('hears nobody while the device list is read again, and then what moved meanwhile', async () => {
  const answers: ((devices: AccountDevice[]) => void)[] = []
  const { devicesChanged, show } = await mount(() => new Promise((resolve) => { answers.push(resolve) }), [view('aa', 'one'), view('bb', 'one')])
  await act(async () => answers[0]([device('aa'), device('bb')]))
  expect(look).toHaveBeenCalledTimes(1)
  await devicesChanged()
  await show([view('aa', 'two'), view('bb', 'one')])
  expect(look).toHaveBeenCalledTimes(1)
  // It was removed.
  await act(async () => answers[1]([device('bb')]))
  expect(look).toHaveBeenCalledTimes(1)
  await devicesChanged()
  await show([view('aa', 'two'), view('bb', 'two')])
  await act(async () => answers[2]([device('BB')]))
  expect(look).toHaveBeenCalledTimes(2)
  await show([view('aa', 'two'), view('BB', 'two')])
  expect(look).toHaveBeenCalledTimes(2)
})

it('hears the computers of the account signed in to now, not of the one before', async () => {
  let answer!: (devices: AccountDevice[]) => void
  const lists = [async () => [device('aa')], () => new Promise<AccountDevice[]>((resolve) => { answer = resolve })]
  const { show } = await mount(() => lists.shift()!(), [view('aa', 'one')])
  expect(look).toHaveBeenCalledTimes(1)
  await show([view('aa', 'two')], 'work')
  await show([view('aa', 'three')], 'work')
  expect(look).toHaveBeenCalledTimes(1)
  await act(async () => answer([device('cc')]))
  await show([view('aa', 'four'), view('cc', 'one')], 'work')
  expect(look).toHaveBeenCalledTimes(2)
})

it('hears no mark that comes in together with a change of the device list', async () => {
  const answers = [async () => [device('aa')], async () => []]
  const { devicesChangedAndShow } = await mount(() => answers.shift()!(), [view('aa', 'one')])
  expect(look).toHaveBeenCalledTimes(1)
  await devicesChangedAndShow([view('aa', 'two')])
  expect(look).toHaveBeenCalledTimes(1)
})
