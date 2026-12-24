import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Changed, GroupsSource, Request } from '../../src/ui/groups/contract'
import { GroupsTree } from '../../src/ui/groups/GroupsTree'
import { useGroups } from '../../src/ui/groups/useGroups'
import { atlas } from './atlas'

let visibility: DocumentVisibilityState
beforeEach(() => {
  vi.useFakeTimers()
  visibility = 'visible'
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
})
afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks(); vi.useRealTimers() })

const found = { groupId: 'found', name: 'Found', discovered: true, channels: [] }
const works = async () => ({ groups: [atlas()] })
const finds = async () => ({ groups: [atlas(), found] })
const fails = () => Promise.reject({ code: 'offline' })

/** `lists` answer in turn; the last one goes on. */
async function mount(...lists: (() => Promise<unknown>)[]) {
  let changed!: (event: Changed) => void
  let reset!: () => void
  const list = vi.fn(() => (lists.length > 1 ? lists.shift()! : lists[0])())
  let opened = 0
  const source: GroupsSource = {
    session: async () => ({
      profileId: 'p', sessionId: `s${++opened}`, writable: false, chat: true,
      request: ((method: string) => method === 'groups.list' ? list() : fails()) as unknown as Request,
    }),
    listen: async (notify, switched) => {
      changed = notify
      reset = switched
      return () => {}
    },
  }
  function Chats() {
    const directory = useGroups(true, source)
    return directory ? <GroupsTree directory={directory} /> : null
  }
  const { unmount } = render(<Chats />)
  await act(async () => { await vi.advanceTimersByTimeAsync(0) })
  return {
    list, unmount,
    discovered: () => act(async () => changed({ groupId: '', reason: 'discovery' } as Changed)),
    reset: () => act(async () => reset()),
  }
}
const after = (seconds: number) => act(async () => { await vi.advanceTimersByTimeAsync(seconds * 1000) })
const row = (name: string) => screen.queryByRole('region', { name })

it('shows a Group made elsewhere once the quiet reload for it works, with no new event', async () => {
  const { discovered } = await mount(works, fails, finds)
  await discovered()
  expect(row('Atlas')).toBeVisible()
  expect(row('Found')).toBeNull()
  await after(10)
  expect(row('Found')).toBeVisible()
})

it('tries again when the newest reload fails, though an older one works after it', async () => {
  let answer!: (page: unknown) => void
  const slow = () => new Promise(resolve => { answer = resolve })
  const { discovered } = await mount(works, slow, fails, finds)
  await discovered()
  await discovered()
  await act(async () => answer(await works()))
  expect(row('Found')).toBeNull()
  await after(10)
  expect(row('Found')).toBeVisible()
})

it('tries less and less often while it keeps failing, and stops once it works', async () => {
  let up = false
  const { list, discovered } = await mount(works, () => up ? finds() : fails())
  await discovered()
  expect(list).toHaveBeenCalledTimes(2)
  await after(10 + 20 + 40 + 80 + 160)
  expect(list).toHaveBeenCalledTimes(7)
  await after(299)
  expect(list).toHaveBeenCalledTimes(7)
  up = true
  await after(1)
  expect(row('Found')).toBeVisible()
  await after(3600)
  expect(list).toHaveBeenCalledTimes(8)
})

it('does not try in the background, and reads again on the way back', async () => {
  const { list, discovered } = await mount(works, fails, finds)
  await discovered()
  visibility = 'hidden'
  await after(3600)
  expect(list).toHaveBeenCalledTimes(2)
  visibility = 'visible'
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  expect(row('Found')).toBeVisible()
})

it('drops the retry with the account it was for, and when the list closes', async () => {
  const { list, discovered, reset, unmount } = await mount(works, fails, works, fails)
  await discovered()
  await reset()
  expect(list).toHaveBeenCalledTimes(3)
  await after(3600)
  expect(list).toHaveBeenCalledTimes(3)
  await discovered()
  unmount()
  await after(3600)
  expect(list).toHaveBeenCalledTimes(4)
})
