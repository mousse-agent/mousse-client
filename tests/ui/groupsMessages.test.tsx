import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useLayoutEffect } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Changed, GroupInfo, GroupsSource, Request } from '../../src/ui/groups/contract'
import { forgetUnconfirmedSends } from '../../src/ui/groups/ChannelChat'
import { GroupsTree } from '../../src/ui/groups/GroupsTree'
import { useGroups } from '../../src/ui/groups/useGroups'
import { atlas } from './atlas'
import { cameLive, cutOff, wholePage } from './whole'

afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks(); forgetUnconfirmedSends() })

type Answer = () => Promise<unknown>
const held = () => {
  let answer!: (value: unknown) => void
  let refuse!: (reason: unknown) => void
  const promise = new Promise((resolve, reject) => { answer = resolve; refuse = reject })
  return { asked: () => promise, answer: (value: unknown) => act(async () => answer(value)), refuse: (code: string) => act(async () => refuse({ code })) }
}

/** Atlas with #general and #plans, and Beacon. `next` answers the next call of a method; after that the usual answer. */
async function mount(tapAtOnce = false) {
  let changed!: (event: Changed) => void
  let reset!: () => void
  let sessions = 0
  const group = (): GroupInfo => {
    const info = atlas()
    info.channels = [{ ...info.channels[0], unread: 0 }, { channelId: 'p', name: 'plans', isGeneral: false, unread: 0 }]
    return info
  }
  const state = { groups: [group(), { ...group(), groupId: 'beacon', name: 'Beacon' }], messages: ['one'] }
  const asked: string[] = []
  const next: Record<string, Answer[]> = {}
  const page = (texts = state.messages) => wholePage({ groupId: 'atlas', channelId: 'g', head: String(texts.length), messages: texts.map((text, i) => ({ messageId: text, memberId: 'jo', text, sequence: `${i + 1}` })) })
  const request = ((method: string, input: { groupId: string; channelId: string; sequence?: string }) => {
    asked.push(method === 'groups.info' ? `info ${input.groupId}` : method.replace('groups.', ''))
    const answer = next[method]?.shift()
    if (answer) return answer()
    const found = state.groups.find(g => g.groupId === input.groupId)
    if (method === 'groups.list') return Promise.resolve({ groups: structuredClone(state.groups) })
    if (!found) return Promise.reject({ code: 'access_denied' })
    if (method === 'groups.info') return Promise.resolve(structuredClone(found))
    if (method === 'groups.open') return Promise.resolve(page())
    if (method === 'groups.messages.read') {
      // Every device of this person is told, also this one.
      changed({ groupId: input.groupId, channelId: input.channelId, reason: 'read', maxRead: input.sequence, place: 'r' })
      return Promise.resolve({ groupId: input.groupId, channelId: input.channelId, maxRead: input.sequence, unread: 0 })
    }
    const channel = found.channels.find(c => c.channelId === input.channelId)!
    return Promise.resolve({ ...channel, groupId: found.groupId, revision: found.revision, memberIds: found.members.map(m => m.memberId), botIds: [], canManage: true, adminsOnly: false, muted: false })
  }) as unknown as Request
  const source: GroupsSource = {
    session: async () => ({ profileId: 'p', sessionId: `s${++sessions}`, writable: true, chat: true, request }),
    listen: async (notify, signedIn) => { changed = notify; reset = signedIn; return () => {} },
  }
  function Chats() {
    const directory = useGroups(true, source)
    // Before the effects of the first list ran.
    useLayoutEffect(() => { if (tapAtOnce && directory?.status === 'ready') document.querySelector<HTMLElement>('[aria-label="Open #general"]')!.click() }, [directory?.status])
    return directory ? <GroupsTree directory={directory} /> : null
  }
  render(<Chats />)
  // The first one of the file loads the screens, which takes long on a busy machine.
  await screen.findByRole('region', { name: 'Atlas' }, { timeout: 4000 })
  const tell = (event: object) => act(async () => changed({ groupId: 'atlas', ...event } as Changed))
  const came = (channelId = 'g', groupId = 'atlas') => cameLive({ groupId, channelId }, ...page().messages)
  return {
    state, next, tell, page,
    switched: () => act(async () => reset()),
    since: () => asked.splice(0),
    /** What the channel has now comes live. */
    message: (channelId = 'g', groupId = 'atlas') => tell(came(channelId, groupId)),
    came,
    /** The live updates of #general begin anew, and it is read again. */
    cut: () => tell(cutOff('atlas', 'g')),
    async openGeneral() {
      fireEvent.click(screen.getAllByLabelText('Open #general')[0])
      await screen.findByText('one', {}, { timeout: 4000 })
      await tell({ reason: 'coverage', channels: [{ channelId: 'g', place: 'p', head: '1' }] })
      asked.length = 0
      return screen.getByRole('textbox')
    },
  }
}

it('shows a message of the open channel at once, also while the list is being read, and reads nothing for it', async () => {
  const { state, next, message, tell, since, openGeneral } = await mount()
  const text = await openGeneral()
  const list = held()
  next['groups.list'] = [list.asked]
  await tell({ reason: 'discovery', groupId: '' })
  state.messages = ['one', 'two']
  await message()
  expect(screen.getByText('two')).toBeVisible()
  expect(since()).toEqual(['list', 'messages.read'])
  expect(screen.getByRole('textbox')).toBe(text)
})

it('opens a channel that is tapped the moment the list is there', async () => {
  await mount(true)
  expect(await screen.findByText('one')).toBeVisible()
})

it('marks the open channel as read twice at the most for a burst, and reads neither it nor the list', async () => {
  const { state, next, message, since, openGeneral } = await mount()
  await openGeneral()
  const read = held()
  next['groups.messages.read'] = [read.asked]
  for (let i = 2; i < 12; i++) {
    state.messages.push(`m${i}`)
    await message()
  }
  expect(screen.getByText('m11')).toBeVisible()
  expect(since()).toEqual(['messages.read'])
  await read.answer({ groupId: 'atlas', channelId: 'g', maxRead: '2', unread: 9 })
  // Then the counts of the Group.
  expect(since()).toEqual(['messages.read', 'info atlas'])
})

it('shows nothing that was read before access was removed', async () => {
  const { state, next, cut, tell, openGeneral, page } = await mount()
  await openGeneral()
  const read = held()
  next['groups.open'] = [read.asked]
  await cut()
  state.groups = state.groups.slice(1)
  await tell({ reason: 'ended', error: 'access_denied' })
  await read.answer(page(['one', 'secret']))
  expect(screen.queryByText('one')).toBeNull()
  expect(screen.queryByText('secret')).toBeNull()
  expect(screen.queryByRole('region', { name: 'Atlas' })).toBeNull()
})

const offline = () => Promise.reject({ code: 'offline' })
const gone = /can’t be opened right now\. This device is no longer allowed in this Group\./

it('takes everything of the Group away once its watch ends refused, also when no list can be read', async () => {
  const { state, next, cut, tell, since, openGeneral, page } = await mount()
  await openGeneral()
  const read = held()
  next['groups.open'] = [read.asked]
  await cut()
  next['groups.list'] = [offline]
  state.groups = state.groups.slice(1)
  since()
  await tell({ reason: 'ended', error: 'access_denied' })
  expect(since()).toEqual(['list'])
  expect(screen.queryByText('one')).toBeNull()
  expect(screen.queryByRole('textbox')).toBeNull()
  expect(screen.getByText(gone)).toBeVisible()
  await read.answer(page(['one', 'secret']))
  expect(screen.queryByText('secret')).toBeNull()
  // A lost connection takes nothing away.
  expect(screen.getByRole('region', { name: 'Beacon' })).toBeInTheDocument()
})

it('keeps it away when a list from before the refusal ends after it, and brings it back with a newer one', async () => {
  const { state, next, tell, openGeneral } = await mount()
  await openGeneral()
  const old = held()
  next['groups.list'] = [old.asked, offline]
  await tell({ reason: 'discovery', groupId: '' })
  await tell({ reason: 'ended', error: 'access_denied' })
  await old.answer({ groups: structuredClone(state.groups) })
  expect(screen.queryByText('one')).toBeNull()
  expect(screen.getByText(gone)).toBeVisible()
  await tell({ reason: 'connected', groupId: '' })
  expect(await screen.findByText('one')).toBeVisible()
  expect(screen.queryByText(gone)).toBeNull()
})

it('takes it away when a read of it is refused, whatever the word for that', async () => {
  for (const code of ['access_denied', 'not_found']) {
    const { next, cut, openGeneral } = await mount()
    await openGeneral()
    const refused = () => Promise.reject({ code })
    next['groups.open'] = [refused]
    next['groups.info'] = [refused]
    next['groups.list'] = [offline]
    await cut()
    expect(screen.queryByText('one')).toBeNull()
    expect(screen.getByText(gone)).toBeVisible()
    cleanup()
  }
})

it('takes nothing away when a read, the list or the watch says unknown_operation, and reads on', async () => {
  const { state, next, cut, tell, openGeneral } = await mount()
  fireEvent.change(await openGeneral(), { target: { value: 'my words' } })
  const unknown = () => Promise.reject({ code: 'unknown_operation' })
  const kept = () => {
    expect(screen.getByText('one')).toBeVisible()
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('my words')
    expect(screen.queryByText(gone)).toBeNull()
  }
  next['groups.open'] = [unknown]
  next['groups.info'] = [unknown]
  next['groups.list'] = [unknown]
  await cut()
  kept()
  next['groups.list'] = [unknown]
  await tell({ reason: 'ended', error: 'unknown_operation' })
  kept()
  // The Group itself listed with it, as one that cannot be read right now.
  next['groups.list'] = [() => Promise.resolve({ groups: [{ ...state.groups[0], unreachable: 'unknown_operation' }, state.groups[1]] })]
  await tell({ reason: 'discovery', groupId: '' })
  kept()
  state.messages = ['one', 'two']
  await tell({ reason: 'discovery', groupId: '' })
  await cut()
  expect(await screen.findByText('two')).toBeVisible()
  kept()
})

it('keeps what is shown when the watch ends for a lost connection', async () => {
  const { next, tell, openGeneral } = await mount()
  await openGeneral()
  next['groups.list'] = [offline]
  await tell({ reason: 'ended', error: 'unavailable' })
  expect(screen.getByText('one')).toBeVisible()
})

it('reads nothing while the person is in another app, so no message counts as read unseen', async () => {
  const { next, message, tell, since, openGeneral, page } = await mount()
  await openGeneral()
  const read = held()
  next['groups.open'] = [read.asked]
  await message()
  await message()
  since()
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  // The read under way ends, and the one that waited for it is not begun.
  await read.answer(page())
  await message()
  await message('p')
  await tell({ reason: 'read', channelId: 'g', maxRead: '3', place: 'r' })
  await tell({ reason: 'discovery', groupId: '' })
  await tell({ reason: 'coverage', channels: [] })
  expect(since()).toEqual([])
  // Access that ends is not waited with.
  next['groups.list'] = [offline]
  await tell({ reason: 'ended', error: 'access_denied' })
  expect(screen.queryByText('one')).toBeNull()
  // The return reads everything anew.
  visibility.mockReturnValue('visible')
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  expect(since()).toContain('list')
})

it('reads no message when a list that began before the person left ends while they are away', async () => {
  const { state, next, message, tell, since, openGeneral } = await mount()
  await openGeneral()
  const list = held()
  next['groups.list'] = [list.asked]
  await tell({ reason: 'discovery', groupId: '' })
  await message('g', 'beacon')
  since()
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  state.messages = ['one', 'two']
  await list.answer({ groups: structuredClone(state.groups) })
  expect(since().filter(call => call === 'open' || call.startsWith('info beacon'))).toEqual([])
  expect(screen.queryByText('two')).toBeNull()
  expect(screen.queryByText('Could not load messages.')).toBeNull()
  visibility.mockReturnValue('visible')
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  await openGeneral()
  expect(screen.getByText('two')).toBeVisible()
})

it('reads nothing in a sheet that is about to close, and what it shows once it is back', async () => {
  const { state, next, tell, since, openGeneral, came } = await mount()
  await openGeneral()
  since()
  const lists = [held(), held()]
  next['groups.list'] = lists.map(list => list.asked)
  state.messages = ['one', 'two']
  await act(async () => {
    void tell({ revision: '2' })
    void tell(came())
  })
  expect(since().filter(call => call === 'open' || call === 'messages.read')).toEqual([])
  for (const list of lists) await list.answer({ groups: structuredClone(state.groups) })
  expect(since()).toContain('open')
  expect(screen.getByText('two')).toBeVisible()
})

it('keeps the open channel through a new revision, and shows a message that comes right after it', async () => {
  const { state, next, tell, openGeneral, came } = await mount()
  await openGeneral()
  const list = held()
  next['groups.list'] = [list.asked]
  state.messages = ['one', 'two']
  await act(async () => {
    void tell({ reason: 'revision', revision: '2' })
    void tell(came())
  })
  expect(screen.getByText('two')).toBeVisible()
  await list.answer({ groups: structuredClone(state.groups) })
  expect(screen.getByText('two')).toBeVisible()
})

it('marks nothing as read in the old view for a message that comes just as the person returns', async () => {
  const { tell, since, openGeneral, came, state } = await mount()
  await openGeneral()
  since()
  state.messages.push('two')
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'))
    // Before React closed the sheet.
    void tell(came())
  })
  const asked = since()
  expect(asked).toContain('list')
  expect(asked).not.toContain('messages.read')
})

it('reads the list again when it failed while a message elsewhere waited for it', async () => {
  const { next, message, tell, since } = await mount()
  since()
  const list = held()
  next['groups.list'] = [list.asked]
  await tell({ reason: 'discovery', groupId: '' })
  await message('g', 'beacon')
  await list.refuse('offline')
  expect(since()).toEqual(['list', 'list'])
})

it('reads the counts when a watch begins, for what came between the list and it', async () => {
  const { state, tell, since, openGeneral } = await mount()
  await openGeneral()
  state.groups[0].channels[1].unread = 2
  await tell({ reason: 'coverage', channels: [] })
  expect(since()).toEqual(['info atlas'])
  fireEvent.click(screen.getByLabelText('Back'))
  expect(screen.getByLabelText('2 unread')).toBeVisible()
})

it('reads only the counts of the Group for a message elsewhere, and leaves the open sheet alone', async () => {
  const { state, next, message, since, openGeneral } = await mount()
  const text = await openGeneral()
  fireEvent.change(text, { target: { value: 'half a thought' } })
  state.groups[0].channels[1].unread = 1
  await message('p')
  expect(since()).toEqual(['info atlas'])
  // One at a time, and one more for each Group for all that came during it.
  const counts = held()
  next['groups.info'] = [counts.asked]
  for (let i = 0; i < 5; i++) { await message('p'); await message('g', 'beacon') }
  expect(since()).toEqual(['info atlas'])
  state.groups[0].channels[1].unread = 6
  state.groups[1].channels[0].unread = 5
  await counts.answer(structuredClone(state.groups[0]))
  expect(since().sort()).toEqual(['info atlas', 'info beacon'])
  expect(screen.getByRole('textbox')).toBe(text)
  expect(text).toHaveValue('half a thought')
  fireEvent.click(screen.getByLabelText('Back'))
  expect(screen.getByLabelText('6 unread')).toBeVisible()
  expect(screen.getByLabelText('5 unread')).toBeVisible()
})

it('counts the replies that are for this person with the messages, also those that come under the open channel', async () => {
  const { state, page, tell, came, since, openGeneral } = await mount()
  const marked = (name: string) => within(within(screen.getByRole('region', { name: 'Atlas' })).getByRole('button', { name })).queryByLabelText(/unread$/)?.textContent
  const [general, plans] = state.groups[0].channels
  Object.assign(plans, { unread: 1, unreadReplies: 2 })
  await tell(came('p'))
  expect(marked('Open #plans')).toBe('3')
  await openGeneral()
  since()
  // One for this person, which stays unread until they open it, and one for others.
  general.unreadReplies = 1
  const [message] = page().messages, replied = (unread?: number) => ({ ...came(), messages: [{ ...message!, clock: '9', replies: { count: 1, lastSequence: '9', lastAt: 9, writers: [], ...(unread ? { following: true, unread } : {}) } }] })
  await tell(replied())
  expect(since()).toEqual([])
  await tell(replied(1))
  expect(since()).toEqual(['info atlas'])
  fireEvent.click(screen.getByLabelText('Back'))
  expect(marked('Open #general')).toBe('1')
  // Read on another device.
  delete general.unreadReplies
  await tell({ reason: 'read', channelId: 'g', parentId: 'one', maxRead: '9', unread: 0, place: 'r' })
  expect(marked('Open #general')).toBeUndefined()
})

it('takes the counts after the read of a message, and not the list', async () => {
  const { state, tell, message, since, openGeneral } = await mount()
  state.groups[0].channels[0].unread = 3
  await message()
  expect(screen.getByLabelText('3 unread')).toBeVisible()
  await openGeneral()
  state.groups[0].channels[0].unread = 0
  await tell({ reason: 'read', channelId: 'g', maxRead: '9', place: 'r' })
  expect(since()).toEqual(['info atlas'])
  expect(screen.queryByLabelText('3 unread')).toBeNull()
})

it('reads a list that failed before with the next message, and shows that message without waiting for it', async () => {
  const { state, next, message, tell, since, openGeneral } = await mount()
  await openGeneral()
  next['groups.list'] = [() => Promise.reject({ code: 'offline' })]
  state.groups.push({ ...state.groups[0], groupId: 'new', name: 'New' })
  await tell({ reason: 'discovery', groupId: '' })
  expect(since()).toEqual(['list'])
  const list = held()
  next['groups.list'] = [list.asked]
  state.messages = ['one', 'two']
  await message()
  expect(screen.getByText('two')).toBeVisible()
  expect(since()).toEqual(['messages.read', 'list'])
  await list.answer({ groups: structuredClone(state.groups) })
  expect(document.querySelector('[aria-label="New"]')).not.toBeNull()
  // Paid.
  since()
  state.messages.push('three')
  await message()
  expect(since()).toEqual(['messages.read', 'info atlas'])
})

it('asks nothing for a read that ends after another person signed in', async () => {
  const { next, cut, since, openGeneral, switched, page } = await mount()
  await openGeneral()
  const read = held()
  next['groups.open'] = [read.asked]
  await cut()
  await switched()
  since()
  await read.answer(page())
  expect(since()).toEqual([])
})

it('reads an owed list and the counts also while messages never stop', async () => {
  const { state, next, message, tell, since, openGeneral } = await mount()
  await openGeneral()
  next['groups.list'] = [() => Promise.reject({ code: 'offline' })]
  await tell({ reason: 'discovery', groupId: '' })
  since()
  state.groups[0].channels[1].unread = 7
  for (let i = 0; i < 5; i++) {
    state.messages.push(`m${i}`)
    await message()
  }
  expect(since()).toContain('list')
  fireEvent.click(screen.getByLabelText('Back'))
  expect(await screen.findByLabelText('7 unread')).toBeVisible()
})

it('does not go round when the counts cannot be read', async () => {
  const { next, message, since } = await mount()
  since()
  // One list, what it loads anew, and no more.
  next['groups.info'] = Array.from({ length: 20 }, () => () => Promise.reject({ code: 'unavailable' }))
  await message('g', 'beacon')
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
  expect(since().filter(call => call === 'list')).toHaveLength(1)
})

it('goes on with one read of the channel when a list comes during it', async () => {
  const { next, cut, tell, since, openGeneral, page } = await mount()
  await openGeneral()
  const read = held()
  next['groups.open'] = [read.asked]
  await cut()
  await tell({ reason: 'discovery', groupId: '' })
  since()
  await cut()
  await cut()
  expect(since()).not.toContain('open')
  await read.answer(page())
  expect(since().filter(call => call !== 'info atlas')).toEqual(['open'])
})

it.each([
  ['is refused', () => Promise.reject({ code: 'access_denied' })],
  ['is of a newer Group', async () => ({ ...atlas(), revision: '9007199254740999' })],
  ['is of another Group', async () => ({ ...atlas(), groupId: 'other' })],
] as [string, Answer][])('reads the list when the answer with the counts %s', async (_, answer) => {
  const { next, message, since } = await mount()
  since()
  next['groups.info'] = [answer]
  await message('p')
  expect(since()).toEqual(['info atlas', 'list'])
})

it('drops counts that a newer list in view overtook', async () => {
  const { state, next, message, tell } = await mount()
  const old = structuredClone(state.groups[0])
  old.channels[1].unread = 1
  const counts = held()
  next['groups.info'] = [counts.asked]
  await message('p')
  state.groups[0].channels[1].unread = 4
  await tell({ revision: '1' })
  expect(screen.getByLabelText('4 unread')).toBeVisible()
  await counts.answer(old)
  expect(screen.getByLabelText('4 unread')).toBeVisible()
})

it('opens a channel as a chat of its own, with its info a separate page that returns to the chat and its draft', async () => {
  const { openGeneral } = await mount()
  const box = await openGeneral()
  expect(screen.getByRole('dialog', { name: /#general/ })).toBeInTheDocument()
  // No info in the chat: no switches, no rosters.
  expect(screen.queryByRole('switch', { name: 'Mute notifications' })).toBeNull()
  fireEvent.change(box, { target: { value: 'half a thought' } })
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Channel info for #general' }))
  await screen.findByRole('dialog', { name: 'Channel info' })
  expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull()
  expect(screen.queryByText('one')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Close' }))
  await screen.findByText('one')
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('half a thought')
})

it('opens Channel info from the list without the chat, and leaves the list on close', async () => {
  await mount()
  fireEvent.click(screen.getAllByLabelText('Channel info for #general')[0])
  await screen.findByRole('switch', { name: 'Mute notifications' })
  expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Close' }))
  await act(async () => {})
  expect(screen.queryByRole('dialog')).toBeNull()
})


it('reads the chat again with the newer list after a stale answer', async () => {
  const { next } = await mount()
  next['groups.info'] = [() => Promise.resolve({ ...atlas(), revision: '1' })]
  fireEvent.click(screen.getAllByLabelText('Open #general')[0])
  expect(await screen.findByText('one')).toBeInTheDocument()
  expect(screen.queryByText('This channel changed.')).toBeNull()
})

it('leaves the chat for the list when the channel is refused', async () => {
  const { next } = await mount()
  next['groups.info'] = [() => Promise.reject({ code: 'access_denied' })]
  fireEvent.click(screen.getAllByLabelText('Open #general')[0])
  expect(await screen.findByText('You no longer have access.')).toBeInTheDocument()
  expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull()
})

it('forgets a draft when the person signs in again or out', async () => {
  const { openGeneral, switched } = await mount()
  fireEvent.change(await openGeneral(), { target: { value: 'not for the next person' } })
  fireEvent.click(screen.getByRole('button', { name: 'Back' }))
  await switched()
  await screen.findByRole('region', { name: 'Atlas' }, { timeout: 4000 })
  expect(await openGeneral()).toHaveValue('')
})

it('keeps the draft of a channel whose chat is refused on opening, with the chat open to copy or remove it', async () => {
  for (const code of ['access_denied', 'not_found']) {
    const { openGeneral, next } = await mount()
    fireEvent.change(await openGeneral(), { target: { value: 'kept with access gone' } })
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    next['groups.channels.info'] = [() => Promise.reject({ code })]
    fireEvent.click(screen.getAllByLabelText('Open #general')[0])
    expect(await screen.findByRole('textbox', { name: 'What you wrote' })).toHaveValue('kept with access gone')
    expect(screen.queryByText('You no longer have access to this channel.')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull()
    expect(screen.queryByText('one')).toBeNull()
    // Allowed again on the next opening: posting is back, with the text.
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(await openGeneral()).toHaveValue('kept with access gone')
    cleanup()
    forgetUnconfirmedSends()
  }
})

it('keeps a draft in the message box when the opening of its chat says unknown_operation, also after Try again', async () => {
  const { openGeneral, next } = await mount()
  fireEvent.change(await openGeneral(), { target: { value: 'still mine' } })
  fireEvent.click(screen.getByRole('button', { name: 'Back' }))
  next['groups.channels.info'] = [() => Promise.reject({ code: 'unknown_operation' })]
  fireEvent.click(screen.getAllByLabelText('Open #general')[0])
  expect(await screen.findByText('Could not load this channel.')).toBeInTheDocument()
  expect(screen.queryByRole('textbox', { name: 'What you wrote' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  expect(await screen.findByText('one')).toBeInTheDocument()
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('still mine')
})

it('leaves for the list when a chat with nothing written is refused on opening', async () => {
  const { next } = await mount()
  next['groups.channels.info'] = [() => Promise.reject({ code: 'access_denied' })]
  fireEvent.click(screen.getAllByLabelText('Open #general')[0])
  expect(await screen.findByText('You no longer have access.')).toBeInTheDocument()
  expect(screen.queryByRole('dialog', { name: '#general' })).toBeNull()
})

it('keeps the draft when a channel is refused late, after its Group read failed offline', async () => {
  const { openGeneral, next } = await mount()
  fireEvent.change(await openGeneral(), { target: { value: 'late refusal' } })
  fireEvent.click(screen.getByRole('button', { name: 'Back' }))
  const channel = held()
  next['groups.info'] = [() => Promise.reject({ code: 'offline' })]
  next['groups.channels.info'] = [channel.asked]
  fireEvent.click(screen.getAllByLabelText('Open #general')[0])
  expect(await screen.findByText('Could not load this channel.')).toBeInTheDocument()
  await channel.refuse('access_denied')
  fireEvent.click(screen.getByRole('button', { name: 'Back' }))
  fireEvent.click(screen.getAllByLabelText('Open #general')[0])
  // Read again and allowed: the text is there, in the message box.
  expect(await screen.findByRole('textbox', { name: 'Message' })).toHaveValue('late refusal')
})

it('reads the list again once by itself when the channel keeps disagreeing with it, and leaves Try again', async () => {
  const { next, since } = await mount()
  next['groups.info'] = Array.from({ length: 10 }, () => () => Promise.resolve({ ...atlas(), revision: '1' }))
  since()
  fireEvent.click(screen.getAllByLabelText('Open #general')[0])
  // Long enough for a loop to show: each round is a list and two reads.
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 300)) })
  expect(since().filter(call => call === 'info atlas')).toHaveLength(2)
  expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
  expect(screen.getByText('This channel changed.')).toBeInTheDocument()
})

it('keeps the draft of a channel whose info is refused, and shows it in the chat to copy or remove', async () => {
  const { openGeneral, next } = await mount()
  fireEvent.change(await openGeneral(), { target: { value: 'kept with access gone' } })
  fireEvent.click(screen.getByRole('button', { name: 'Back' }))
  next['groups.channels.info'] = [() => Promise.reject({ code: 'access_denied' }), () => Promise.reject({ code: 'access_denied' })]
  fireEvent.click(screen.getAllByLabelText('Channel info for #general')[0])
  expect(await screen.findByRole('textbox', { name: 'What you wrote' })).toHaveValue('kept with access gone')
  fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '#general' })).toBeNull())
  expect(await openGeneral()).toHaveValue('')
})

it('keeps the chat and its draft when a settings change elsewhere moves the Group on', async () => {
  const { openGeneral, state, tell } = await mount()
  const box = await openGeneral()
  fireEvent.change(box, { target: { value: 'still here' } })
  for (const group of state.groups) group.revision = String(BigInt(group.revision) + 1n)
  await tell({ reason: 'revision', revision: state.groups[0].revision })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 100)) })
  expect(screen.getByRole('textbox', { name: 'Message' })).toBe(box)
  expect(box).toHaveValue('still here')
  expect(screen.getByText('one')).toBeInTheDocument()
})

it('offers a way back when the list read after a stale first answer fails', async () => {
  const { next } = await mount()
  next['groups.info'] = [() => Promise.resolve({ ...atlas(), revision: '1' })]
  next['groups.list'] = [() => Promise.reject({ code: 'offline' })]
  fireEvent.click(screen.getAllByLabelText('Open #general')[0])
  const retry = await screen.findByRole('button', { name: /Try (again|loading Groups again)/ })
  fireEvent.click(retry)
  await screen.findAllByLabelText('Open #general')
  fireEvent.click(screen.getAllByLabelText('Open #general')[0])
  expect(await screen.findByText('one')).toBeInTheDocument()
})

it('takes posting away when the chat’s own read is refused, also when details read before that end after it', async () => {
  const { openGeneral, next, state, tell, cut } = await mount()
  await openGeneral()
  const info = held()
  next['groups.info'] = [info.asked]
  for (const group of state.groups) group.revision = String(BigInt(group.revision) + 1n)
  await tell({ reason: 'revision', revision: state.groups[0].revision })
  next['groups.open'] = [() => Promise.reject({ code: 'access_denied' })]
  await cut()
  expect(await screen.findByText('Could not load messages.')).toBeInTheDocument()
  await info.answer(structuredClone(state.groups[0]))
  await act(async () => {})
  expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Send' })).toBeNull()
  expect(screen.getByText('You can’t post here any more.')).toBeInTheDocument()
})

it('opens a channel as a full-screen page, not a sheet, and Back leaves it', async () => {
  const { openGeneral } = await mount()
  const box = await openGeneral()
  const page = screen.getByRole('dialog', { name: '#general' })
  expect(page).toHaveClass('mg-page')
  expect(page.closest('.m-sheet, .m-sheet__panel')).toBeNull()
  expect(document.querySelector('.m-sheet__grabber')).toBeNull()
  expect(page).toContainElement(box)
  expect(within(page).getByText('Atlas')).toBeInTheDocument()
  fireEvent.click(within(page).getByRole('button', { name: 'Back' }))
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '#general' })).toBeNull())
  expect(screen.getAllByLabelText('Open #general')[0]).toBeInTheDocument()
})

it('keeps focus inside the chat page, and gives it back to the channel on Back', async () => {
  const { openGeneral } = await mount()
  const row = screen.getAllByLabelText('Open #general')[0]
  row.focus()
  await openGeneral()
  const page = screen.getByRole('dialog', { name: '#general' })
  // What is under the page can be neither reached nor read.
  expect(document.getElementById('root') ?? document.body.firstElementChild).toHaveAttribute('inert')
  fireEvent.click(within(page).getByRole('button', { name: 'Back' }))
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '#general' })).toBeNull())
  expect(document.querySelector('[inert]')).toBeNull()
  expect(row).toHaveFocus()
})

it('keeps the draft when the answers themselves show the person is no longer in the Group', async () => {
  const { openGeneral, next, state } = await mount()
  fireEvent.change(await openGeneral(), { target: { value: 'still mine' } })
  fireEvent.click(screen.getByRole('button', { name: 'Back' }))
  next['groups.info'] = [() => Promise.resolve({ ...structuredClone(state.groups[0]), myMemberId: 'someone-else' })]
  fireEvent.click(screen.getAllByLabelText('Open #general')[0])
  expect(await screen.findByRole('textbox', { name: 'What you wrote' })).toHaveValue('still mine')
  expect(screen.queryByRole('button', { name: 'Send' })).toBeNull()
})

it('keeps what the person wrote when the Group is deleted elsewhere with its chat open, to copy or remove', async () => {
  const { openGeneral, state, tell } = await mount()
  fireEvent.change(await openGeneral(), { target: { value: 'written before it went' } })
  state.groups = state.groups.slice(1)
  await tell({ reason: 'ended', error: 'access_denied' })
  expect(await screen.findByRole('textbox', { name: 'What you wrote' })).toHaveValue('written before it went')
  expect(screen.getByText(/You can’t post here any more/)).toBeInTheDocument()
  // One calm line: no second notice about the Group, and no Try again over it.
  expect(screen.queryByText(/can’t be opened right now/)).toBeNull()
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
  expect(screen.queryByText('one')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Send' })).toBeNull()
  expect(screen.queryByRole('region', { name: 'Atlas' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '#general' })).toBeNull())
})

it('keeps what the person wrote when a list read after reconnecting no longer has the Group', async () => {
  const { openGeneral, state, tell } = await mount()
  fireEvent.change(await openGeneral(), { target: { value: 'written offline' } })
  state.groups = state.groups.slice(1)
  await tell({ reason: 'changed' })
  expect(await screen.findByRole('textbox', { name: 'What you wrote' })).toHaveValue('written offline')
  expect(screen.queryByText('one')).toBeNull()
})

it('keeps Try again for a failure after access came back, while the text is still kept', async () => {
  const { openGeneral, next, state, tell } = await mount()
  fireEvent.change(await openGeneral(), { target: { value: 'kept, then back' } })
  fireEvent.click(screen.getByRole('button', { name: 'Back' }))
  next['groups.channels.info'] = [() => Promise.reject({ code: 'access_denied' })]
  fireEvent.click(screen.getAllByLabelText('Open #general')[0])
  expect(await screen.findByRole('textbox', { name: 'What you wrote' })).toHaveValue('kept, then back')
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
  // Access comes back with a newer revision, but the read of it fails offline: that is no refusal.
  next['groups.info'] = [() => Promise.reject({ code: 'offline' })]
  for (const group of state.groups) group.revision = String(BigInt(group.revision) + 1n)
  await tell({ reason: 'revision', revision: state.groups[0].revision })
  expect(await screen.findByText('Could not load this channel.')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
})
