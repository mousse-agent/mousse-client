import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Changed, GroupInfo, GroupsSource, Request } from '../../src/ui/groups/contract'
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

const SPACE = 'aa11bb22cc33dd44ee55ff6677889900'
// What native lists for a Group of the account that this phone has not opened yet: a name made of its ID.
const unseen = (groupId = 'disc') => ({
  groupId, spaceId: SPACE, name: `Group ${SPACE.slice(0, 6)}`, discovered: true, epoch: 1, owned: true,
  revision: '0', myMemberId: '', role: 'member', membersCanAddChannels: false, membersCanInvite: false, channels: [],
})
const beacon = (): GroupInfo => ({ ...atlas(), groupId: 'disc', name: 'Beacon' })

type Answer = () => Promise<unknown>
let signIn = 0
function mount({ infos, profiles = ['p'], sameSession = false }: { infos: Answer[]; profiles?: string[]; sameSession?: boolean }) {
  const run = ++signIn
  const named = new Set<string>()
  const info = vi.fn((groupId: string, profileId: string) => {
    const next = infos.length > 1 ? infos.shift()! : infos[0]
    return next().then(reply => { named.add(`${profileId}/${groupId}`); return reply })
  })
  let gate: Promise<void> | undefined
  const list = vi.fn((profileId: string) => {
    const page = { groups: [atlas(), named.has(`${profileId}/disc`) ? beacon() : unseen()] }
    const held = gate
    return held ? held.then(() => page) : Promise.resolve(page)
  })
  let changed!: (event: Changed) => void
  let reset!: () => void
  let opened = 0
  const source: GroupsSource = {
    session: async () => {
      const profileId = profiles[Math.min(opened, profiles.length - 1)]
      opened++
      return {
        // Native keeps one session ID for one sign-in.
        profileId, sessionId: sameSession ? `run${run}` : `run${run}-s${opened}`, writable: true, chat: true,
        request: ((method: string, input: { groupId: string }) => method === 'groups.list' ? list(profileId)
          : method === 'groups.info' ? info(input.groupId, profileId) : Promise.reject({ code: 'offline' })) as unknown as Request,
      }
    },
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
  let { unmount } = render(<Chats />)
  return {
    info, list,
    /** The next lists are read now and answer when `until` does. */
    holdLists(until?: Promise<void>) { gate = until },
    /** Groups closed and opened again, as when the person goes to another tab and back. */
    reopen() { unmount(); ({ unmount } = render(<Chats />)) },
    settle: () => act(async () => { await vi.advanceTimersByTimeAsync(0) }),
    discovered: () => act(async () => changed({ groupId: '', reason: 'discovery' })),
    reset: () => act(async () => reset()),
  }
}
const after = (seconds: number) => act(async () => { await vi.advanceTimersByTimeAsync(seconds * 1000) })
const row = (name: string) => screen.queryByRole('region', { name })
const ok = () => Promise.resolve(beacon())
const refuse = (code: string) => () => Promise.reject({ code })

it('loads the name of a Group synced from another device by itself, and never shows its ID', async () => {
  const { info, settle } = mount({ infos: [ok] })
  await settle()
  expect(info).toHaveBeenCalledWith('disc', 'p')
  await settle()
  expect(row('Beacon')).toBeVisible()
  expect(screen.queryByText(/aa11bb/)).toBeNull()
  expect(info).toHaveBeenCalledTimes(1)
})

it('names a Group it cannot open yet in plain words, not by its ID', async () => {
  let answer!: () => void
  const { settle } = mount({ infos: [() => new Promise((_, reject) => { answer = () => reject({ code: 'offline' }) })] })
  await settle()
  expect(row('Unnamed Group')).toBeVisible()
  expect(document.body.textContent).not.toMatch(/aa11bb/)
  expect(screen.getByRole('button', { name: /Group info for Unnamed Group/ })).toBeVisible()
  await act(async () => answer())
  expect(row('Unnamed Group')).toBeVisible()
  expect(document.body.textContent).not.toMatch(/aa11bb/)
})

it('does not ask again for a Group this device was refused', async () => {
  const { info, discovered, settle } = mount({ infos: [refuse('access_denied')] })
  await settle()
  await discovered()
  await discovered()
  await after(3600)
  expect(info).toHaveBeenCalledTimes(1)
  expect(row('Unnamed Group')).toBeVisible()
})

it('asks again after a failure only with a newer list, never on a timer', async () => {
  const { info, list, discovered, settle } = mount({ infos: [refuse('offline'), ok] })
  await settle()
  expect(info).toHaveBeenCalledTimes(1)
  await after(3600)
  expect(info).toHaveBeenCalledTimes(1)
  expect(list).toHaveBeenCalledTimes(1)
  await discovered()
  await settle()
  expect(info).toHaveBeenCalledTimes(2)
  expect(row('Beacon')).toBeVisible()
})

it('asks for nothing while the app is in the background', async () => {
  visibility = 'hidden'
  const { info, settle } = mount({ infos: [ok] })
  await settle()
  await after(60)
  expect(info).not.toHaveBeenCalled()
})

it('gives nothing of one account to the next: a late answer neither names nor reads for it', async () => {
  let answer!: () => void
  const { info, list, reset, settle } = mount({
    profiles: ['p', 'q'],
    infos: [() => new Promise(resolve => { answer = () => resolve(beacon()) }), refuse('access_denied')],
  })
  await settle()
  await reset()
  await settle()
  const reads = list.mock.calls.length
  await act(async () => answer())
  await settle()
  expect(list.mock.calls.length).toBe(reads)
  expect(info).toHaveBeenLastCalledWith('disc', 'q')
  expect(row('Beacon')).toBeNull()
  expect(row('Unnamed Group')).toBeVisible()
})

it('does not ask again for a refused Group when the person comes back to the app or to Groups', async () => {
  const { info, settle, reopen } = mount({ infos: [refuse('access_denied')], sameSession: true })
  await settle()
  expect(info).toHaveBeenCalledTimes(1)
  visibility = 'hidden'
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  visibility = 'visible'
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  await settle()
  reopen()
  await settle()
  await settle()
  expect(info).toHaveBeenCalledTimes(1)
  expect(row('Unnamed Group')).toBeVisible()
})

it('asks once for a Group whose answer is still on its way when Groups is opened again', async () => {
  let answer!: () => void
  const { info, list, settle, reopen } = mount({
    sameSession: true,
    infos: [() => new Promise((_, reject) => { answer = () => reject({ code: 'access_denied' }) }), ok],
  })
  await settle()
  expect(info).toHaveBeenCalledTimes(1)
  reopen()
  await settle()
  expect(info).toHaveBeenCalledTimes(1)
  await act(async () => answer())
  await settle()
  const reads = list.mock.calls.length
  reopen()
  await settle()
  await settle()
  expect(info).toHaveBeenCalledTimes(1)
  expect(list.mock.calls.length).toBeGreaterThan(reads)
  expect(row('Unnamed Group')).toBeVisible()
})

it('shows the name in Groups opened again when the answer that came was for the one before', async () => {
  let answer!: () => void
  const { info, settle, reopen } = mount({
    sameSession: true,
    infos: [() => new Promise(resolve => { answer = () => resolve(beacon()) })],
  })
  await settle()
  reopen()
  await settle()
  await act(async () => answer())
  await settle()
  await settle()
  expect(info).toHaveBeenCalledTimes(1)
  expect(row('Beacon')).toBeVisible()
})

it('reads the list again when the name came while Groups opened again with a list read before it', async () => {
  let answer!: () => void
  let release!: () => void
  const { info, list, settle, reopen, holdLists } = mount({
    sameSession: true,
    infos: [() => new Promise(resolve => { answer = () => resolve(beacon()) })],
  })
  await settle()
  holdLists(new Promise(resolve => { release = resolve }))
  reopen()
  await settle()
  await act(async () => answer())
  await settle()
  holdLists()
  const reads = list.mock.calls.length
  await act(async () => release())
  await settle()
  await settle()
  expect(list.mock.calls.length).toBeGreaterThan(reads)
  expect(row('Beacon')).toBeVisible()
  expect(info).toHaveBeenCalledTimes(1)
})
