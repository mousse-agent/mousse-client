import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Changed, GroupsSource, Request } from '../../src/ui/groups/contract'
import { GroupsTree } from '../../src/ui/groups/GroupsTree'
import { UNNAMED, useGroups } from '../../src/ui/groups/useGroups'
import { atlas } from './atlas'

let visibility: DocumentVisibilityState
beforeEach(() => {
  vi.useFakeTimers()
  visibility = 'visible'
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
})
afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks(); vi.useRealTimers() })

// A Group of the account this phone has not opened: it shows in plain words, whatever its listed name.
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
    /** Plus can be reached again. */
    connected: () => act(async () => changed({ groupId: '', reason: 'connected' } as Changed)),
    reset: () => act(async () => reset()),
  }
}
const after = (seconds: number) => act(async () => { await vi.advanceTimersByTimeAsync(seconds * 1000) })
const row = (name: string) => screen.queryByRole('region', { name })

it('owes a quiet reload that failed until Plus can be reached again, and asks on no timer', async () => {
  const { list, discovered, connected } = await mount(works, fails, finds)
  await discovered()
  expect(row('Atlas')).toBeVisible()
  await after(3600)
  expect(list).toHaveBeenCalledTimes(2)
  expect(row(UNNAMED)).toBeNull()
  await connected()
  expect(row(UNNAMED)).toBeVisible()
  // Paid: the next connection asks for nothing.
  await connected()
  await after(3600)
  expect(list).toHaveBeenCalledTimes(3)
})

it('pays with the next change just as well', async () => {
  const { list, discovered, connected } = await mount(works, fails, finds)
  await discovered()
  await discovered()
  expect(row(UNNAMED)).toBeVisible()
  await connected()
  expect(list).toHaveBeenCalledTimes(3)
})

it('still owes a reload that failed right after one that worked', async () => {
  let answer!: (page: unknown) => void
  const slow = () => new Promise(resolve => { answer = resolve })
  const { discovered, connected } = await mount(works, slow, fails, finds)
  await discovered()
  await discovered()
  await act(async () => answer(await works()))
  expect(row(UNNAMED)).toBeNull()
  await connected()
  expect(row(UNNAMED)).toBeVisible()
})

it('keeps owing while it fails, once for each connection', async () => {
  const { list, discovered, connected } = await mount(works, fails)
  await discovered()
  await connected()
  await connected()
  expect(list).toHaveBeenCalledTimes(4)
  await after(3600)
  expect(list).toHaveBeenCalledTimes(4)
})

it('asks for nothing in the background, and reads again on the way back', async () => {
  const { list, discovered } = await mount(works, fails, finds)
  await discovered()
  visibility = 'hidden'
  await after(3600)
  expect(list).toHaveBeenCalledTimes(2)
  visibility = 'visible'
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  expect(row(UNNAMED)).toBeVisible()
})

it('owes nothing to another account, nor once the list is closed', async () => {
  const { list, discovered, connected, reset, unmount } = await mount(works, fails, works, fails)
  await discovered()
  await reset()
  expect(list).toHaveBeenCalledTimes(3)
  await connected()
  expect(list).toHaveBeenCalledTimes(3)
  await discovered()
  unmount()
  await connected()
  expect(list).toHaveBeenCalledTimes(4)
})

it('owes nothing to another account that is reached before its first list is in', async () => {
  let answer!: (page: unknown) => void
  const slow = () => new Promise(resolve => { answer = resolve })
  const { list, discovered, connected, reset } = await mount(works, fails, slow)
  await discovered()
  await reset()
  await connected()
  await act(async () => answer(await works()))
  expect(row('Atlas')).toBeVisible()
  expect(list).toHaveBeenCalledTimes(3)
})

it('runs one quiet reload at a time, and one more for all that came during it', async () => {
  const answers: ((page: unknown) => void)[] = []
  const slow = () => new Promise(resolve => { answers.push(resolve) })
  const { list, discovered, reset } = await mount(works, slow)
  for (let i = 0; i < 5; i++) await discovered()
  expect(list).toHaveBeenCalledTimes(2)
  await act(async () => answers.shift()!(await finds()))
  // What the first one found is shown, and the rest is read once.
  expect(row(UNNAMED)).toBeVisible()
  expect(list).toHaveBeenCalledTimes(3)
  await act(async () => answers.shift()!(await works()))
  expect(row(UNNAMED)).toBeNull()
  await after(3600)
  expect(list).toHaveBeenCalledTimes(3)

  // One that hangs does not hold up the next session.
  await discovered()
  await reset()
  expect(list).toHaveBeenCalledTimes(5)
  await act(async () => answers.pop()!(await works()))
  await discovered()
  expect(list).toHaveBeenCalledTimes(6)
})
