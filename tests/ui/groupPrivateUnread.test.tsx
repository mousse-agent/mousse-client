import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { forgetUnconfirmedSends } from '../../src/ui/groups/ChannelChat'
import type { Changed, GroupPermissionMethod, GroupsSource, Input, Method, Session } from '../../src/ui/groups/contract'
import { GroupsTree } from '../../src/ui/groups/GroupsTree'
import { checkedAnswer } from '../../src/ui/groups/permissionAnswers'
import { useGroups } from '../../src/ui/groups/useGroups'
import { atlasChat } from './atlasChat'
import { atlasPrivate } from './atlasPrivate'
import { cameLive } from './whole'

let visibility: DocumentVisibilityState = 'visible'
beforeEach(() => {
  visibility = 'visible'
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
})
afterEach(() => { cleanup(); localStorage.clear(); forgetUnconfirmedSends(); vi.restoreAllMocks() })

const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 30)) })

/** Atlas with one unread private message in #design. `lists`: what the next whole-Group lists answer instead. */
function setup({ methods }: { methods?: GroupPermissionMethod[] } = {}) {
  const sample = atlasPrivate(atlasChat({ readers: 'told' }))
  const { session } = sample
  const lists: { answer?: () => Promise<unknown>; groups?: () => Promise<void> } = {}
  /** Whether the client says it can list them now: this build has the calls, and the Group's live watch is up. */
  const live = { up: true }
  session.listsPrivate = groupId => groupId === 'atlas' && live.up
  const plain = session.request
  session.request = (async (method: Method, input: Input<Method>) => {
    if (method === 'groups.features' && methods) { sample.calls.push({ method, input }); return { methods } }
    if (method === 'groups.list') await lists.groups?.()
    if (method !== 'groups.private.list' || 'channelId' in input || !lists.answer) return plain(method, input as never)
    sample.calls.push({ method, input })
    return lists.answer()
  }) as typeof plain
  const signedIn: { session?: Session } = { session }
  let changed!: (event: Changed) => void, reset!: () => void
  const source: GroupsSource = { session: async () => signedIn.session, listen: async (notify, switched) => { changed = notify; reset = switched; return () => {} } }
  function App() {
    const directory = useGroups(true, source)
    return directory ? <GroupsTree directory={directory} /> : null
  }
  render(<App />)
  return {
    ...sample, lists, live,
    /** The reads of the whole Group. */
    whole: () => sample.calls.filter(call => call.method === 'groups.private.list' && !('channelId' in (call.input as object))),
    tell: async (event: Partial<Changed> = { reason: 'permissions', what: 'private' }) => { act(() => changed({ groupId: 'atlas', ...event })); await settle() },
    signOut: async () => { signedIn.session = undefined; act(() => reset()); await settle() },
  }
}
const design = () => screen.findByRole('button', { name: 'Open #design' }, { timeout: 4000 })
/** The marks a screen reader hears of a button, after its name. */
const described = (button: HTMLElement) => [...document.getElementById(button.getAttribute('aria-describedby')!)?.querySelectorAll('[aria-label]') ?? []].map(mark => mark.getAttribute('aria-label'))
const badge = () => screen.queryByLabelText(/unread private/)
const shown = (words = '1 unread private') => screen.findByLabelText(words, {}, { timeout: 4000 })

describe('unread private messages in the Groups tree', () => {
  it('stand beside the channel’s own count, by one read of the whole Group', async () => {
    const { group, whole, tell } = setup()
    group.channels.find(one => one.channelId === 'd')!.unread = 2
    await design()
    await shown()
    await tell(cameLive({ groupId: 'atlas', channelId: 'g' }))
    const row = await design()
    expect(within(row).getByLabelText('2 unread')).toHaveTextContent('2')
    expect(within(row).getByLabelText('1 unread private')).toHaveTextContent('1')
    expect(described(row)).toEqual(['1 unread private', '2 unread'])
    // Nothing at all on a channel without any.
    const general = screen.getByRole('button', { name: 'Open #general' })
    expect(described(general)).toEqual([])
    expect(within(general).queryByLabelText(/unread/)).toBeNull()
    // A new message in a channel is no change of these.
    expect(whole().map(call => call.input)).toEqual([{ groupId: 'atlas' }])
  })

  it('count for the whole Group while it is folded, over its channels', async () => {
    const { add, conversations } = setup()
    add('p2', undefined, [], ['sam'], [{ memberId: 'sam', text: 'Shall we?' }, { memberId: 'sam', text: 'Today?' }], 2)
    conversations.get('p2')!.conversation.channelId = 'g'
    await shown()
    await shown('2 unread private')
    fireEvent.click(screen.getByRole('button', { name: 'Collapse Atlas' }))
    await shown('3 unread private')
    expect(described(screen.getByRole('button', { name: 'Group info for Atlas' }))).toEqual(['3 unread private'])
  })

  it('are read once more with each change, and only then', async () => {
    const { whole, tell, conversations } = setup()
    await shown()
    await settle()
    expect(whole()).toHaveLength(1)
    conversations.get('p1')!.conversation.unread = 2
    await tell()
    await shown('2 unread private')
    expect(whole()).toHaveLength(2)
  })

  it('go once they were read in the chat, which asks for them anew when it closes', async () => {
    const { whole } = setup()
    await shown()
    fireEvent.click(await design())
    fireEvent.click(await screen.findByRole('button', { name: /private repl.*1 unread/ }, { timeout: 4000 }))
    const page = await screen.findByRole('dialog', { name: 'Private conversation' }, { timeout: 4000 })
    await within(page).findByText(/48 euros/)
    expect(whole()).toHaveLength(1)
    fireEvent.click(within(page).getByRole('button', { name: 'Back' }))
    fireEvent.click(within(await screen.findByRole('dialog', { name: '#design' })).getByRole('button', { name: 'Back' }))
    // Not for a moment the count from before.
    expect(badge()).toBeNull()
    await waitFor(() => expect(whole()).toHaveLength(2))
    await settle()
    expect(badge()).toBeNull()
  })

  it.each([[[]], [['groups.audience', 'groups.private.open']]] as [GroupPermissionMethod[]][])('are neither asked for nor shown where only %j is offered', async methods => {
    const { whole } = setup({ methods })
    await design()
    await settle()
    expect(whole()).toEqual([])
    expect(badge()).toBeNull()
  })

  it('go with the Group’s live watch, and come back with it', async () => {
    const { live, whole, tell } = setup()
    await shown()
    live.up = false
    await tell()
    expect(badge()).toBeNull()
    expect(whole()).toHaveLength(1)
    live.up = true
    await tell()
    await shown()
    expect(whole()).toHaveLength(2)
  })

  it('ask a Group nothing at all, not even what it offers, for a client that cannot list them', async () => {
    const { session, calls, tell } = setup()
    delete session.listsPrivate
    await design()
    await tell()
    expect(calls.filter(call => call.method === 'groups.features' || call.method === 'groups.private.list')).toEqual([])
    expect(badge()).toBeNull()
  })

  it('go at once with a change, before anything newer is read, and stay away when that read fails', async () => {
    const { lists, tell } = setup()
    await shown()
    let read!: () => void
    lists.groups = () => new Promise(resolve => { read = resolve })
    lists.answer = () => Promise.reject({ code: 'timeout' })
    await tell({ reason: 'permissions', what: 'audience' })
    expect(badge()).toBeNull()
    lists.groups = undefined
    await act(async () => read())
    await settle()
    expect(badge()).toBeNull()
    // Answered again, they are back.
    lists.answer = undefined
    await tell()
    await shown()
  })

  it.each(['access_denied', 'cannot_check', 'not_available'])('show nothing on %s', async code => {
    const { lists, tell } = setup()
    await shown()
    lists.answer = () => Promise.reject({ code })
    await tell()
    expect(badge()).toBeNull()
    expect((await design()).textContent).toBe('design')
  })

  it('take no late answer over a newer one', async () => {
    const { lists, tell, request } = setup()
    const old = await request('groups.private.list', { groupId: 'atlas' })
    const late: ((value: unknown) => void)[] = []
    lists.answer = () => new Promise(resolve => { late.push(resolve) })
    await waitFor(() => expect(late).toHaveLength(1), { timeout: 4000 })
    await tell()
    await waitFor(() => expect(late).toHaveLength(2))
    await act(async () => late[1]!({ conversations: [] }))
    await act(async () => late[0]!(old))
    expect(badge()).toBeNull()
  })

  it('say nothing of a channel taken away, of another Group, or of one whose readers are not confirmed', async () => {
    const { lists, tell, request, group } = setup()
    await shown()
    const { conversations: [one] } = await request('groups.private.list', { groupId: 'atlas' })
    lists.answer = async () => ({ conversations: [{ ...one!, audience: { ...one!.audience, unconfirmed: true } }, { ...one!, conversationId: 'p8', groupId: 'other' }] })
    await tell()
    expect(badge()).toBeNull()
    lists.answer = undefined
    await tell()
    await shown()
    group.channels = group.channels.filter(channel => channel.channelId !== 'd')
    await tell({ reason: 'revision', channelsRemoved: ['d'] })
    fireEvent.click(await screen.findByRole('button', { name: 'Collapse Atlas' }))
    expect(badge()).toBeNull()
  })

  it('are gone with the sign-in, also for an answer still on its way', async () => {
    const { lists, tell, request, signOut } = setup()
    await shown()
    const old = await request('groups.private.list', { groupId: 'atlas' })
    let answer!: (value: unknown) => void
    lists.answer = () => new Promise(resolve => { answer = resolve })
    await tell()
    await signOut()
    await act(async () => answer(old))
    expect(badge()).toBeNull()
  })

  it('are not asked for while the app is not on screen, and once on the return to it', async () => {
    const { whole, tell } = setup()
    await shown()
    visibility = 'hidden'
    await tell()
    await tell()
    expect(whole()).toHaveLength(1)
    visibility = 'visible'
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    await shown()
    await settle()
    expect(whole()).toHaveLength(2)
  })
})

it('takes a list of a whole Group with several channels, and none of another Group, of another channel than asked, or with a conversation twice', async () => {
  const { request, add, conversations } = atlasPrivate(atlasChat({ readers: 'told' }))
  add('p2', undefined, [], ['sam'], [{ memberId: 'jo', text: 'Shall we?' }])
  conversations.get('p2')!.conversation.channelId = 'g'
  const all = { groupId: 'atlas' }, design = { ...all, channelId: 'd' }
  const answer = await request('groups.private.list', all)
  expect(answer.conversations.map(one => one.channelId)).toEqual(['d', 'g'])
  expect(checkedAnswer('groups.private.list', all, answer)).toEqual(answer)
  expect(() => checkedAnswer('groups.private.list', design, answer)).toThrow()
  expect(() => checkedAnswer('groups.private.list', design, { conversations: answer.conversations.slice(0, 1) })).not.toThrow()
  const [one, two] = answer.conversations
  for (const bad of [[one, { ...two, groupId: 'other' }], [one, one], [one, { ...two, conversationId: 'p1' }], [{ ...one, channelId: undefined }]])
    expect(() => checkedAnswer('groups.private.list', all, { conversations: bad })).toThrow()
})
