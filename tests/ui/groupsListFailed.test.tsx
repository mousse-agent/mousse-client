import { forgetUnconfirmedSends } from '../../src/ui/groups/ChannelChat'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Changed, GroupsSource, Request } from '../../src/ui/groups/contract'
import { GroupsTree } from '../../src/ui/groups/GroupsTree'
import { useGroups } from '../../src/ui/groups/useGroups'
import { atlas } from './atlas'

afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks(); forgetUnconfirmedSends() })

const retry = 'Try loading Groups again'
const beacon = { groupId: 'beacon', name: 'Beacon', unreachable: 'no_capacity', channels: [] }

type List = () => Promise<unknown>

/** `sessions` and `lists` answer in turn; the last one goes on. */
function mount({ sessions = [async () => {}], lists }: { sessions?: List[]; lists: List[] }) {
  let changed!: (event: Changed) => void
  let reset!: () => void
  const next = (answers: List[]) => (answers.length > 1 ? answers.shift()! : answers[0])()
  let opened = 0
  const session = vi.fn(async () => {
    await next(sessions)
    const sessionId = `s${++opened}`
    const request = ((method: string, input: { groupId?: string }) => {
      asked.push([sessionId, method])
      if (method === 'groups.list') return next(lists)
      if (method === 'groups.info' && input.groupId === 'atlas') return infos.length ? infos.shift()!() : Promise.resolve(atlas())
      if (method === 'groups.rename') return saves.shift()!()
      if (method === 'groups.channels.info') {
        const { revision, members, bots, channels } = atlas()
        return Promise.resolve({ ...channels[0], groupId: 'atlas', revision, memberIds: members.map(m => m.memberId), botIds: bots.map(b => b.botId), canManage: true, adminsOnly: false, muted: false })
      }
      if (method === 'groups.open') return (opens.shift() ?? (() => Promise.resolve({ ...input, messages: [] })))()
      return Promise.reject({ code: 'unavailable' })
    }) as unknown as Request
    return { profileId: 'p', sessionId, writable: true, chat: true, request }
  })
  const asked: [string, string][] = []
  /** Answers for the next `groups.info`, before the usual one. */
  const infos: List[] = []
  const saves: List[] = []
  /** Answers for the next `groups.open`, before an empty one. */
  const opens: List[] = []
  const source: GroupsSource = {
    session,
    listen: async (notify, switched) => {
      changed = notify
      reset = switched
      return () => {}
    },
  }
  function Chats() {
    const directory = useGroups(true, source)
    return directory ? <GroupsTree directory={directory} /> : <p>No Groups here</p>
  }
  render(<Chats />)
  return {
    session, asked, infos, saves, opens,
    changed: () => act(async () => changed({ groupId: 'atlas', state: 'changed' })),
    message: () => act(async () => changed({ groupId: 'atlas', channelId: 'g', reason: 'message', head: '9' } as Changed)),
    discovered: () => act(async () => changed({ groupId: '', reason: 'discovery' })),
    reset: () => act(async () => reset()),
  }
}

const fails = (code: string) => () => Promise.reject({ code })
const works = async () => ({ groups: [atlas()] })

it('starts over with a new session when the person tries again', async () => {
  const { asked } = mount({ lists: [fails('closed'), works] })
  fireEvent.click(await screen.findByRole('button', { name: retry }))
  await screen.findByRole('region', { name: 'Atlas' })
  expect(asked).toEqual([['s1', 'groups.list'], ['s2', 'groups.list']])
})

// The phone looks for Groups on the account right after the session opens, and says so when it finds some.
it('still tries again after a quiet reload failed too', async () => {
  const { discovered } = mount({ lists: [fails('offline'), fails('offline'), works] })
  await screen.findByRole('button', { name: retry })
  await discovered()
  fireEvent.click(screen.getByRole('button', { name: retry }))
  await screen.findByRole('region', { name: 'Atlas' })
})

it('does not keep loading when a quiet reload overtakes the first one and fails', async () => {
  let fail!: () => void
  const slow = () => new Promise((_, reject) => { fail = () => reject({ code: 'offline' }) })
  const { discovered } = mount({ lists: [slow, fails('offline')] })
  await screen.findByText('Loading Groups…')
  await discovered()
  await act(async () => fail())
  expect(screen.getByRole('button', { name: retry })).toBeEnabled()
})

it('keeps the shown list usable when a quiet reload fails', async () => {
  const { discovered } = mount({ lists: [works, fails('offline')] })
  await screen.findByRole('region', { name: 'Atlas' })
  await discovered()
  fireEvent.click(screen.getByRole('button', { name: 'Group info for Atlas' }))
  expect(await screen.findByText(/2 people/)).toBeVisible()
})

it.each([
  ['offline', /Check your internet connection/],
  ['signed_out', /Sign in again/],
  ['storage_unavailable', /could not read/],
  ['unsupported', /\(unsupported\)/],
])('says why the list failed: %s', async (code, reason) => {
  const log = vi.spyOn(console, 'warn').mockImplementation(() => {})
  mount({ lists: [fails(code)] })
  expect(await screen.findByText(reason)).toBeVisible()
  expect(screen.getByRole('button', { name: retry })).toBeEnabled()
  expect(log).toHaveBeenCalledWith(`[groups] list failed: ${code}`)
})

it('says why no session opened, and opens one on the next try', async () => {
  mount({ sessions: [fails('storage_unavailable'), async () => {}], lists: [works] })
  expect(await screen.findByText(/could not read/)).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: retry }))
  await screen.findByRole('region', { name: 'Atlas' })
})

it('hides Groups once the phone is signed out', async () => {
  const { reset } = mount({ sessions: [async () => {}, fails('closed')], lists: [works] })
  await screen.findByRole('region', { name: 'Atlas' })
  await reset()
  expect(screen.getByText('No Groups here')).toBeVisible()
})

it('says the phone is signed out when trying again finds no sign-in', async () => {
  mount({ sessions: [async () => {}, fails('closed')], lists: [fails('offline')] })
  fireEvent.click(await screen.findByRole('button', { name: retry }))
  expect(await screen.findByText(/no longer signed in/)).toBeVisible()
})

it('marks a Group it cannot reach, keeps the others, and says why when opened', async () => {
  const { asked } = mount({ lists: [
    async () => ({ groups: [beacon], next: 'beacon' }), works,
    async () => ({ groups: [{ ...atlas(), groupId: 'beacon', name: 'Beacon' }] }),
  ] })
  await screen.findByRole('region', { name: 'Atlas' })
  expect(screen.getByLabelText('Open #general')).toBeVisible()
  const row = screen.getByRole('button', { name: 'Group info for Beacon, not reachable right now: Not ready' })
  expect(row).toHaveTextContent('Not ready')
  expect(screen.queryByLabelText(/(Collapse|Expand) Beacon/)).toBeNull()
  fireEvent.click(row)
  expect(await screen.findByText(/not ready right now/)).toBeVisible()
  expect(asked.map(([, method]) => method)).toEqual(['groups.list', 'groups.list'])

  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  await waitFor(() => expect(screen.queryByText(/not ready right now/)).toBeNull())
  expect(await screen.findByLabelText('Collapse Beacon')).toBeInTheDocument()
})

it('marks a Group with details it cannot read instead of failing the list', async () => {
  mount({ lists: [async () => ({ groups: [atlas(), { ...atlas(), groupId: 'beacon', name: 'Beacon', role: 'guest' }] })] })
  await screen.findByRole('region', { name: 'Atlas' })
  expect(screen.getByRole('button', { name: /Beacon, not reachable/ })).toBeVisible()
})

it('says why in an open channel whose Group can no longer be reached, and comes back to it', async () => {
  const { changed, opens } = mount({ lists: [works, async () => ({ groups: [{ ...beacon, groupId: 'atlas', name: 'Atlas' }] }), works] })
  fireEvent.click(await screen.findByLabelText('Open #general'))
  await screen.findByRole('textbox', { name: 'Message' })
  // Out of reach, its server does not answer reads either (one that did would show it is back).
  opens.push(() => Promise.reject({ code: 'no_capacity' }))
  await changed()
  expect(await screen.findByText(/Atlas can’t be opened right now/)).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  await waitFor(() => expect(screen.queryByText(/can’t be opened/)).toBeNull())
  expect(await screen.findByRole('textbox', { name: 'Message' })).toBeVisible()
})

it.each(['no_capacity', 'access_denied'])('shows nothing of an open Group found out of reach (%s) until it is read again', async unreachable => {
  let info!: (group: unknown) => void
  const gone = async () => ({ groups: [{ ...beacon, groupId: 'atlas', name: 'Atlas', unreachable }] })
  const { discovered, asked, infos } = mount({ lists: [works, gone, works] })
  fireEvent.click(await screen.findByRole('button', { name: 'Group info for Atlas' }))
  expect(await screen.findByText(/2 people/)).toBeVisible()
  await discovered()
  expect(await screen.findByText(/Atlas can’t be opened right now/)).toBeVisible()
  expect(screen.queryByText(/2 people/)).toBeNull()
  expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled()
  const before = asked.length
  infos.push(() => new Promise(resolve => { info = resolve }))
  await discovered()
  // Back in the list, but not read yet: nothing from before.
  expect(asked.slice(before).map(([, method]) => method)).toEqual(['groups.list', 'groups.info'])
  expect(screen.queryByText(/can’t be opened/)).toBeNull()
  expect(screen.queryByText(/2 people/)).toBeNull()
  await act(async () => info(atlas()))
  expect(screen.getByText(/2 people/)).toBeVisible()
})

it('can be closed again after a change that a quiet reload overtook', async () => {
  const { discovered, saves } = mount({ lists: [works] })
  let fail!: () => void
  saves.push(() => new Promise((_, reject) => { fail = () => reject({ code: 'offline' }) }))
  fireEvent.click(await screen.findByRole('button', { name: 'Group info for Atlas' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Manage Group' }))
  fireEvent.change(screen.getByLabelText('Group name'), { target: { value: 'Atlas two' } })
  fireEvent.click(screen.getByRole('button', { name: 'Rename Group' }))
  await discovered()
  await act(async () => fail())
  fireEvent.click(screen.getByRole('button', { name: 'Close' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})

it('keeps the open sheet, and what is typed in it, while a list that changed is read', async () => {
  let answer!: (page: unknown) => void
  const { discovered } = mount({ lists: [works, () => new Promise(resolve => { answer = resolve })] })
  fireEvent.click(await screen.findByLabelText('Open #general'))
  const text = await screen.findByRole('textbox')
  fireEvent.change(text, { target: { value: 'half a thought' } })
  await discovered()
  expect(screen.getByRole('textbox')).toBe(text)
  await act(async () => answer(await works()))
  expect(screen.getByRole('textbox')).toBe(text)
  expect(text).toHaveValue('half a thought')
})

it('keeps the newest messages when an older read of them ends last, or fails', async () => {
  const { message, discovered, opens } = mount({ lists: [works] })
  fireEvent.click(await screen.findByLabelText('Open #general'))
  await screen.findByRole('textbox')
  const page = (...texts: string[]) => ({ groupId: 'atlas', channelId: 'g', messages: texts.map((text, i) => ({ messageId: `m${i}`, memberId: 'jo', text, sequence: `${i + 1}` })) })
  const ends: { resolve(page: unknown): void; reject(reason: unknown): void }[] = []
  for (let i = 0; i < 6; i++) opens.push(() => new Promise((resolve, reject) => { ends.push({ resolve, reject }) }))
  // The read of a message, and the one that a new list starts.
  await message()
  await discovered()
  const [first, second] = ends.splice(0)
  await act(async () => second.resolve(page('one', 'two')))
  await act(async () => first.resolve(page('one')))
  expect(screen.getByText('two')).toBeVisible()
  await message()
  await discovered()
  const [third, fourth] = ends.splice(0)
  await act(async () => fourth.resolve(page('one', 'two', 'three')))
  await act(async () => third.reject({ code: 'offline' }))
  expect(screen.getByText('three')).toBeVisible()
  expect(screen.queryByText('Could not load messages.')).toBeNull()
  // The newest failed: an older answer is shown, and does not hide that.
  await message()
  await discovered()
  const [fifth, sixth] = ends.splice(0)
  await act(async () => sixth.reject({ code: 'offline' }))
  await act(async () => fifth.resolve(page('one', 'two', 'three', 'four')))
  expect(screen.getByText('four')).toBeVisible()
  expect(screen.getByText('Could not load messages.')).toBeVisible()
})

it('takes the messages away once access is refused, and no older answer brings them back', async () => {
  const { message, discovered, opens } = mount({ lists: [works] })
  const page = (text: string) => ({ groupId: 'atlas', channelId: 'g', messages: [{ messageId: text, memberId: 'jo', text, sequence: '1' }] })
  opens.push(async () => page('one'))
  fireEvent.click(await screen.findByLabelText('Open #general'))
  await screen.findByText('one')
  const ends: { resolve(page: unknown): void; reject(reason: unknown): void }[] = []
  for (let i = 0; i < 3; i++) opens.push(() => new Promise((resolve, reject) => { ends.push({ resolve, reject }) }))
  await message()
  await discovered()
  await act(async () => ends[1].reject({ code: 'access_denied' }))
  expect(screen.queryByText('one')).toBeNull()
  expect(screen.getByText('Could not load messages.')).toBeVisible()
  await act(async () => ends[0].resolve(page('two')))
  expect(screen.queryByText('two')).toBeNull()
  // Allowed again: only a later read shows them.
  await message()
  await act(async () => ends[2].resolve(page('three')))
  expect(screen.getByText('three')).toBeVisible()
  expect(screen.queryByText('Could not load messages.')).toBeNull()
})

it('shows each answer while messages keep coming faster than they are read', async () => {
  const { message, opens } = mount({ lists: [works] })
  fireEvent.click(await screen.findByLabelText('Open #general'))
  await screen.findByRole('textbox')
  const ends: ((page: unknown) => void)[] = []
  for (let i = 0; i < 4; i++) opens.push(() => new Promise(resolve => { ends.push(resolve) }))
  await message()
  for (const text of ['one', 'two', 'three']) {
    // The next read begins before this one ends.
    await message()
    await act(async () => ends.shift()!({ groupId: 'atlas', channelId: 'g', messages: [{ messageId: text, memberId: 'jo', text, sequence: '1' }] }))
    expect(screen.getByText(text)).toBeVisible()
  }
})

it('does not treat a Group out of reach for now as a refusal: the draft comes back in the message box', async () => {
  const { discovered } = mount({ lists: [works, async () => ({ groups: [{ ...beacon, groupId: 'atlas', name: 'Atlas' }] }), works] })
  fireEvent.click(await screen.findByLabelText('Open #general'))
  fireEvent.change(await screen.findByRole('textbox', { name: 'Message' }), { target: { value: 'waiting for the server' } })
  await discovered()
  expect(screen.queryByText(/You can’t post here any more/)).toBeNull()
  // Out of reach for now is no refusal: nothing is kept apart, and the chat stays as it was, read-only.
  expect(screen.queryByRole('textbox', { name: 'What you wrote' })).toBeNull()
  await discovered()
  expect(await screen.findByRole('textbox', { name: 'Message' })).toHaveValue('waiting for the server')
})
