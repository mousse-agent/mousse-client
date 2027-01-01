import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { bindGroupsScope, cachedDetails, chatKey, detailsKey, groupsCache, GROUPS_LIST_KEY, savedChat, type GroupsCacheScope } from '../../src/connection/groupsCache'
import { memoryThreadCacheBackend } from '../../src/connection/threadCache'
import { forgetUnconfirmedSends } from '../../src/ui/groups/ChannelChat'
import { ChannelScreen } from '../../src/ui/groups/ChannelScreen'
import { linkOf } from '../../src/ui/groups/groupUploads'
import type { ChannelInfo, Changed, GroupInfo, GroupSummary, Message, Session } from '../../src/ui/groups/contract'
import type { Directory } from '../../src/ui/groups/useGroups'
import { copyOf, cutOff, savedMessages, whole, wholePage } from './whole'

afterEach(() => {
  cleanup()
  forgetUnconfirmedSends()
})

const summary: GroupSummary = {
  groupId: 'g1', name: 'Group g1', revision: '1', myMemberId: 'me', role: 'member', membersCanAddChannels: true, membersCanInvite: true,
  channels: [{ channelId: 'general', name: 'general', isGeneral: true, unread: 0 }],
}
const info: GroupInfo = { ...summary, retentionDays: 30, members: [{ memberId: 'me', name: 'Me', role: 'member' }], bots: [] }
const channel: ChannelInfo = {
  ...summary.channels[0]!, groupId: 'g1', revision: '1', memberIds: ['me'], botIds: [], canManage: false, adminsOnly: false, muted: false,
}
const message = (n: number): Message => ({ messageId: `id${n}`, sequence: String(n), memberId: 'me', text: `m${n}` })
const details = detailsKey('g1', 'general'), chat = chatKey('g1', 'general')

type Pending = { resolve(value: unknown): void; reject(reason: unknown): void }
/** A computer whose every answer the test gives by hand, and a cache scope bound to its request function. */
function computer() {
  const asked = new Map<string, Pending[]>()
  const request = vi.fn((method: string) => new Promise((resolve, reject) => {
    asked.set(method, [...(asked.get(method) ?? []), { resolve, reject }])
  })) as unknown as Session['request']
  const scope: GroupsCacheScope = groupsCache(memoryThreadCacheBackend()).scope('acct', `node${Math.random()}`)
  bindGroupsScope(request, scope)
  const answer = (method: string, at = 0) => asked.get(method)?.[at]
  return { request, scope, answer, asked }
}

function screenFor(request: Session['request'], group = summary) {
  const reload = vi.fn()
  const directory: Directory = {
    session: { profileId: 'me', sessionId: 's', writable: true, request },
    sessionVersion: 1, version: 1, groups: [group], status: 'ready',
    current: () => true, canWrite: () => true, refresh: () => {}, revalidate: async () => undefined,
  }
  const view = render(<ChannelScreen directory={directory} summary={group} target={{ groupId: 'g1', channelId: 'general' }} show={() => {}} reload={reload} />)
  return { ...view, reload }
}

function seed(scope: GroupsCacheScope, messages = [message(1), message(2)]) {
  scope.write(details, { kind: 'details', group: info, channel, savedAt: 1 })
  scope.write(chat, savedChat(copyOf(messages), 1))
}

const typed = () => fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'hello' } })
const send = () => screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement
/** Whether what is written goes now. Else Send takes it, and it waits. */
function goes() {
  expect(send().disabled).toBe(false)
  return linkOf('g1/general')!.ready
}

it('shows saved history while the details never come, and takes words without sending them', () => {
  const { request, scope } = computer()
  seed(scope)
  screenFor(request)
  expect(screen.getByText('m1')).toBeTruthy()
  expect(screen.getByText('m2')).toBeTruthy()
  expect(screen.queryByText('Loading…')).toBeNull()
  typed()
  expect(goes()).toBe(false)
})

it('shows messages saved without a time, and gives them theirs with the first page, as the same messages', async () => {
  const { request, scope, answer } = computer()
  seed(scope, [message(1), message(2), message(3)])
  screenFor(request)
  const [second, third] = [screen.getByText('m2'), screen.getByText('m3')]
  expect(screen.getByText('m1')).toBeTruthy()
  expect(document.querySelector('time')).toBeNull()
  const committed = Date.now() - 60_000
  const page = [2, 3].map(n => ({ ...message(n), created: committed - 5_000, committed }))
  await act(async () => answer('groups.open')!.resolve(wholePage({ groupId: 'g1', channelId: 'general', messages: page })))
  expect(screen.getAllByText('m2')).toEqual([second])
  expect(screen.getAllByText('m3')).toEqual([third])
  expect(document.querySelector('time')).toHaveAttribute('datetime', new Date(committed).toISOString())
  expect(savedMessages(scope.peek(chat))).toEqual([message(1), ...page].map(whole))
})

it('reads saved details back from disk after a restart', async () => {
  const backend = memoryThreadCacheBackend()
  const first = groupsCache(backend).scope('acct', 'node')
  const committed = Date.now() - 3_600_000
  seed(first, [{ ...message(1), committed }, { ...message(2), committed }])
  await new Promise(resolve => setTimeout(resolve, 0))
  const { request } = computer()
  bindGroupsScope(request, groupsCache(backend).scope('acct', 'node'))
  screenFor(request)
  await waitFor(() => expect(screen.getByText('m2')).toBeTruthy())
  // Its messages still have their time.
  expect(document.querySelector('time')).toHaveAttribute('datetime', new Date(committed).toISOString())
  typed()
  expect(goes()).toBe(false)
})

it('replaces saved details with the live ones without reading the messages twice', async () => {
  const { request, scope, answer, asked } = computer()
  seed(scope)
  screenFor(request)
  typed()
  await act(async () => {
    answer('groups.info')!.resolve(info)
    answer('groups.channels.info')!.resolve(channel)
  })
  await waitFor(() => expect(goes()).toBe(true))
  expect(asked.get('groups.open')).toHaveLength(1)
  await act(async () => answer('groups.open')!.resolve(wholePage({ groupId: 'g1', channelId: 'general', messages: [message(2), message(3)] })))
  await waitFor(() => expect(screen.getByText('m3')).toBeTruthy())
  expect(screen.getAllByText('m2')).toHaveLength(1)
  // The live page joins the saved messages before it.
  expect(screen.getByText('m1')).toBeTruthy()
  expect(asked.get('groups.open')).toHaveLength(1)
  expect(cachedDetails(scope.peek(details))?.channel).toEqual(channel)
})

it('saves the live details, so the next open shows the chat at once', async () => {
  const { request, scope, answer } = computer()
  const view = screenFor(request)
  expect(screen.getByText('Loading…')).toBeTruthy()
  await act(async () => {
    answer('groups.info')!.resolve(info)
    answer('groups.channels.info')!.resolve(channel)
  })
  await waitFor(() => expect(cachedDetails(scope.peek(details))).toEqual({ group: info, channel }))
  view.unmount()
  screenFor(request)
  expect(screen.queryByText('Loading…')).toBeNull()
  expect(screen.getByLabelText('Message')).toBeTruthy()
})

it('takes away saved details and history when access is refused', async () => {
  const { request, scope, answer } = computer()
  seed(scope)
  const { reload } = screenFor(request)
  expect(screen.getByText('m1')).toBeTruthy()
  await act(async () => answer('groups.info')!.reject({ code: 'access_denied' }))
  await waitFor(() => expect(screen.queryByText('m1')).toBeNull())
  expect(reload).toHaveBeenCalled()
  expect(scope.peek(details)).toBeUndefined()
  expect(scope.peek(chat)).toBeUndefined()
})

it('does not save details answered after a refusal', async () => {
  const { request, scope, answer } = computer()
  // Two screens of the channel: the details read of the first is still on the way when the second is refused.
  const first = screenFor(request)
  const second = screenFor(request)
  await act(async () => answer('groups.info', 1)!.reject({ code: 'access_denied' }))
  await act(async () => {
    answer('groups.info', 0)!.resolve(info)
    answer('groups.channels.info', 0)!.resolve(channel)
  })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  expect(scope.peek(details)).toBeUndefined()
  first.unmount()
  second.unmount()
})

it('keeps the error and no history when nothing is saved and the details fail', async () => {
  const { request, answer } = computer()
  screenFor(request)
  await act(async () => answer('groups.info')!.reject({ code: 'offline' }))
  await waitFor(() => expect(screen.getByText('Could not load this channel.')).toBeTruthy())
  expect(screen.queryByLabelText('Message')).toBeNull()
})

it('never shows saved details for a Group refused or only discovered', () => {
  for (const group of [{ ...summary, unreachable: 'access_denied' }, { ...summary, unreachable: 'not_found' }, { ...summary, discovered: true }]) {
    const { request, scope } = computer()
    seed(scope)
    const view = screenFor(request, group)
    expect(screen.queryByText('m1')).toBeNull()
    view.unmount()
  }
})

it('keeps saved history on screen, and sends nothing, when the details cannot be read offline', async () => {
  const { request, scope, answer } = computer()
  seed(scope)
  screenFor(request)
  await act(async () => answer('groups.info')!.reject({ code: 'offline' }))
  await waitFor(() => expect(screen.getByText(/^No connection to Group g1/)).toBeTruthy())
  expect(screen.getByText('m1')).toBeTruthy()
  typed()
  expect(goes()).toBe(false)
  expect(scope.peek(details)).toBeDefined()
})

it('a refused read of the messages also takes away the saved details', async () => {
  const { request, scope, answer } = computer()
  seed(scope)
  screenFor(request)
  await waitFor(() => expect(answer('groups.open')).toBeDefined())
  await act(async () => answer('groups.open')!.reject({ code: 'access_denied' }))
  await waitFor(() => expect(scope.peek(chat)).toBeUndefined())
  expect(scope.peek(details)).toBeUndefined()
})

it('takes away saved details and history when the channel is not found', async () => {
  const { request, scope, answer } = computer()
  seed(scope)
  screenFor(request)
  await act(async () => answer('groups.info')!.reject({ code: 'not_found' }))
  await waitFor(() => expect(screen.queryByText('m1')).toBeNull())
  expect(scope.peek(details)).toBeUndefined()
  expect(scope.peek(chat)).toBeUndefined()
})

// It names an operation ID the Group does not know, and says nothing about access.
it.each(['groups.info', 'groups.channels.info', 'groups.open'])('keeps saved details, history and what is typed when %s says unknown_operation', async method => {
  const { request, scope, answer } = computer()
  seed(scope)
  const { reload } = screenFor(request)
  typed()
  await waitFor(() => expect(answer(method)).toBeDefined())
  await act(async () => answer(method)!.reject({ code: 'unknown_operation' }))
  expect(await screen.findByText(method === 'groups.open' ? 'Could not load messages.' : 'Could not load this channel.')).toBeTruthy()
  expect(screen.getByText('m1')).toBeTruthy()
  expect((screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement).value).toBe('hello')
  expect(scope.peek(details)).toBeDefined()
  expect(scope.peek(chat)).toBeDefined()
  expect(reload).not.toHaveBeenCalled()
})

it('takes away what was saved when the refusal comes after the channel was closed', async () => {
  const { request, scope, answer } = computer()
  seed(scope)
  const { unmount } = screenFor(request)
  unmount()
  await act(async () => answer('groups.info')!.reject({ code: 'access_denied' }))
  await waitFor(() => expect(scope.peek(details)).toBeUndefined())
  expect(scope.peek(chat)).toBeUndefined()
})

it('a refusal of the channel wins over an offline failure of the Group that came first', async () => {
  const { request, scope, answer } = computer()
  seed(scope)
  screenFor(request)
  await act(async () => answer('groups.info')!.reject({ code: 'offline' }))
  await act(async () => answer('groups.channels.info')!.reject({ code: 'access_denied' }))
  await waitFor(() => expect(screen.queryByText('m1')).toBeNull())
  expect(scope.peek(details)).toBeUndefined()
  expect(scope.peek(chat)).toBeUndefined()
})

it('the info page of a refused channel takes away what was saved of it', async () => {
  const { GroupSheet } = await import('../../src/ui/groups/GroupSheet')
  const { request, scope, answer } = computer()
  seed(scope)
  const directory: Directory = {
    session: { profileId: 'me', sessionId: 's', writable: true, request },
    sessionVersion: 1, version: 1, groups: [summary], status: 'ready',
    current: () => true, canWrite: () => true, refresh: () => {}, revalidate: async () => undefined,
  }
  render(<GroupSheet directory={directory} summary={summary} target={{ groupId: 'g1', channelId: 'general' }} show={() => {}} reload={vi.fn()} create={vi.fn()} />)
  await waitFor(() => expect(answer('groups.info')).toBeDefined())
  await act(async () => answer('groups.info')!.reject({ code: 'access_denied' }))
  await waitFor(() => expect(scope.peek(details)).toBeUndefined())
  expect(scope.peek(chat)).toBeUndefined()
})

it('answers that show the person is no longer in the channel take what was saved away, also after it closed', async () => {
  const { request, scope, answer } = computer()
  seed(scope)
  const { unmount } = screenFor(request)
  unmount()
  await act(async () => {
    answer('groups.info')!.resolve({ ...info, myMemberId: 'someone-else' })
    answer('groups.channels.info')!.resolve(channel)
  })
  await waitFor(() => expect(scope.peek(details)).toBeUndefined())
  expect(scope.peek(chat)).toBeUndefined()
})

it('a channel opened again lets go of saved history when the earlier read is refused', async () => {
  const { request, scope, answer } = computer()
  seed(scope)
  screenFor(request).unmount()
  screenFor(request)
  expect(screen.getByText('m1')).toBeTruthy()
  await act(async () => answer('groups.info', 0)!.reject({ code: 'access_denied' }))
  await waitFor(() => expect(screen.queryByText('m1')).toBeNull())
  expect(scope.peek(details)).toBeUndefined()
})

it('a chat closed before its read is refused still takes what was saved away', async () => {
  const { request, scope, answer, asked } = computer()
  seed(scope)
  const { unmount } = screenFor(request)
  await waitFor(() => expect(asked.get('groups.open')?.length).toBeGreaterThan(0))
  unmount()
  await act(async () => answer('groups.open')!.reject({ code: 'access_denied' }))
  await waitFor(() => expect(scope.peek(details)).toBeUndefined())
  expect(scope.peek(chat)).toBeUndefined()
})

it('the info page takes what was saved away for a refusal after an offline failure', async () => {
  const { GroupSheet } = await import('../../src/ui/groups/GroupSheet')
  const { request, scope, answer } = computer()
  seed(scope)
  const directory: Directory = {
    session: { profileId: 'me', sessionId: 's', writable: true, request },
    sessionVersion: 1, version: 1, groups: [summary], status: 'ready',
    current: () => true, canWrite: () => true, refresh: () => {}, revalidate: async () => undefined,
  }
  const { unmount } = render(<GroupSheet directory={directory} summary={summary} target={{ groupId: 'g1', channelId: 'general' }} show={() => {}} reload={vi.fn()} create={vi.fn()} />)
  await waitFor(() => expect(answer('groups.channels.info')).toBeDefined())
  await act(async () => answer('groups.info')!.reject({ code: 'offline' }))
  unmount()
  await act(async () => answer('groups.channels.info')!.reject({ code: 'not_found' }))
  await waitFor(() => expect(scope.peek(details)).toBeUndefined())
  expect(scope.peek(chat)).toBeUndefined()
})

it('a late refusal of an old info page read keeps details and history saved from a later answer', async () => {
  const { GroupSheet } = await import('../../src/ui/groups/GroupSheet')
  const { request, scope, answer } = computer()
  const directory: Directory = {
    session: { profileId: 'me', sessionId: 's', writable: true, request },
    sessionVersion: 1, version: 1, groups: [summary], status: 'ready',
    current: () => true, canWrite: () => true, refresh: () => {}, revalidate: async () => undefined,
  }
  const sheet = render(<GroupSheet directory={directory} summary={summary} target={{ groupId: 'g1', channelId: 'general' }} show={() => {}} reload={vi.fn()} create={vi.fn()} />)
  await waitFor(() => expect(answer('groups.info')).toBeDefined())
  sheet.unmount()
  // The chat opens later and saves what the computer answered.
  screenFor(request)
  await act(async () => {
    answer('groups.info', 1)!.resolve(info)
    answer('groups.channels.info', 1)!.resolve(channel)
  })
  await waitFor(() => expect(scope.peek(details)).toBeDefined())
  await act(async () => answer('groups.info', 0)!.reject({ code: 'access_denied' }))
  expect(scope.peek(details)).toBeDefined()
})

it('an older refusal keeps a newer saved copy, but hides history until a newer read allows the channel again', async () => {
  const { request, scope, answer, asked } = computer()
  screenFor(request).unmount()
  // A later read saved the channel; it now opens from that copy.
  seed(scope)
  const under = scope.begin()
  scope.write(details, { kind: 'details', group: info, channel, savedAt: 2 }, undefined, under)
  scope.write(chat, savedChat(copyOf([message(1), message(2)]), 2), undefined, under)
  screenFor(request)
  expect(screen.getByText('m1')).toBeTruthy()
  await act(async () => answer('groups.info', 0)!.reject({ code: 'access_denied' }))
  // The saved copy is newer than the refusal and stays. But a newer read that has only begun proves nothing: nothing
  // restricted shows until one answers.
  expect(scope.peek(details)).toBeDefined()
  expect(screen.queryByText('m1')).toBeNull()
  await act(async () => {
    answer('groups.info', 1)!.resolve(info)
    answer('groups.channels.info', 1)!.resolve(channel)
  })
  // A read begun before the refusal shows nothing; the one read anew once the channel is allowed again does.
  await act(async () => answer('groups.open', 0)!.resolve(wholePage({ groupId: 'g1', channelId: 'general', messages: [message(1), message(2)] })))
  expect(screen.queryByText('m1')).toBeNull()
  await waitFor(() => expect(asked.get('groups.open')!.length).toBeGreaterThan(1))
  await act(async () => asked.get('groups.open')!.at(-1)!.resolve(wholePage({ groupId: 'g1', channelId: 'general', messages: [message(1), message(2)] })))
  expect(await screen.findByText('m1')).toBeTruthy()
})

it('an earlier send refused while a newer read fails offline keeps history hidden and the text kept', async () => {
  const { request, answer } = computer()
  const { unmount } = screenFor(request)
  await act(async () => {
    answer('groups.info')!.resolve(info)
    answer('groups.channels.info')!.resolve(channel)
  })
  await act(async () => answer('groups.open')!.resolve(wholePage({ groupId: 'g1', channelId: 'general', messages: [message(1)] })))
  fireEvent.change(await screen.findByRole('textbox', { name: 'Message' }), { target: { value: 'mine' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  unmount()
  screenFor(request)
  await act(async () => answer('groups.send')!.reject({ code: 'access_denied' }))
  // The newer screen's reads fail offline: that proves nothing, and the refusal holds.
  await act(async () => {
    answer('groups.info', 1)!.reject({ code: 'offline' })
    answer('groups.channels.info', 1)?.reject({ code: 'offline' })
  })
  expect(screen.queryByText('m1')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Send' })).toBeNull()
  expect(await screen.findByRole('textbox', { name: 'What you wrote' })).toHaveValue('mine')
})

it('a channel opened again lets go of saved messages an earlier refused read took away, though newer details stay', async () => {
  const { request, scope, answer, asked } = computer()
  seed(scope)
  const first = screenFor(request)
  await waitFor(() => expect(asked.get('groups.open')?.length).toBe(1))
  first.unmount()
  screenFor(request)
  // The new screen's details come and are saved; its read of the messages is still on the way.
  await act(async () => {
    answer('groups.info', 1)!.resolve(info)
    answer('groups.channels.info', 1)!.resolve(channel)
  })
  await waitFor(() => expect(scope.peek(details)).toBeDefined())
  expect(screen.getByText('m1')).toBeTruthy()
  await act(async () => answer('groups.open', 0)!.reject({ code: 'access_denied' }))
  await waitFor(() => expect(screen.queryByText('m1')).toBeNull())
  expect(scope.peek(chat)).toBeUndefined()
})

it('an open chat stays, with its draft and sending nothing, when reading it again fails for want of a connection', async () => {
  const { request, answer } = computer()
  const directory = (current: () => boolean): Directory => ({
    session: { profileId: 'me', sessionId: 's', writable: true, request },
    sessionVersion: 1, version: 1, groups: [summary], status: 'ready',
    current, canWrite: () => true, refresh: () => {}, revalidate: async () => undefined,
  })
  const target = { groupId: 'g1', channelId: 'general' }
  const view = render(<ChannelScreen directory={directory(() => true)} summary={summary} target={target} show={() => {}} reload={vi.fn()} />)
  await act(async () => {
    answer('groups.info')!.resolve(info)
    answer('groups.channels.info')!.resolve(channel)
  })
  await waitFor(() => expect(answer('groups.open')).toBeDefined())
  await act(async () => answer('groups.open')!.resolve(wholePage({ groupId: 'g1', channelId: 'general', messages: [message(1)] })))
  await waitFor(() => expect(screen.getByText('m1')).toBeTruthy())
  typed()
  // The list is read again (a new directory), and reading the channel again fails offline.
  view.rerender(<ChannelScreen directory={directory(() => true)} summary={summary} target={target} show={() => {}} reload={vi.fn()} />)
  await act(async () => answer('groups.info', 1)!.reject({ code: 'offline' }))
  await waitFor(() => expect(screen.getByText(/^No connection to Group g1/)).toBeTruthy())
  expect(screen.getByText('m1')).toBeTruthy()
  expect((screen.getByLabelText('Message') as HTMLTextAreaElement).value).toBe('hello')
  expect(goes()).toBe(false)
})

it('an open chat stays, says why and sends nothing, while its Group is out of reach for now', async () => {
  const { request, answer } = computer()
  const target = { groupId: 'g1', channelId: 'general' }
  const directory: Directory = {
    session: { profileId: 'me', sessionId: 's', writable: true, request },
    sessionVersion: 1, version: 1, groups: [summary], status: 'ready',
    current: () => true, canWrite: () => true, refresh: () => {}, revalidate: async () => undefined,
  }
  const view = render(<ChannelScreen directory={directory} summary={summary} target={target} show={() => {}} reload={vi.fn()} />)
  await act(async () => {
    answer('groups.info')!.resolve(info)
    answer('groups.channels.info')!.resolve(channel)
  })
  await act(async () => answer('groups.open')!.resolve(wholePage({ groupId: 'g1', channelId: 'general', messages: [message(1)] })))
  await waitFor(() => expect(screen.getByText('m1')).toBeTruthy())
  typed()
  // The list read again says the Group's server does not answer: it lists no channels and no place in it.
  const away: GroupSummary = { ...summary, unreachable: 'timeout', channels: [], myMemberId: '', revision: '0' }
  view.rerender(<ChannelScreen directory={{ ...directory, groups: [away] }} summary={away} target={target} show={() => {}} reload={vi.fn()} />)
  await waitFor(() => expect(screen.getByText(/^No connection to Group g1/)).toBeTruthy())
  expect(screen.getByText('m1')).toBeTruthy()
  expect((screen.getByLabelText('Message') as HTMLTextAreaElement).value).toBe('hello')
  expect(goes()).toBe(false)
})

it('a Group out of reach opens its channel from what was saved, and sends nothing; a refused one does not', async () => {
  const { request, scope } = computer()
  seed(scope)
  scope.write(GROUPS_LIST_KEY, { kind: 'list', groups: [summary], savedAt: 1 })
  const away: GroupSummary = { ...summary, unreachable: 'timeout', channels: [], myMemberId: '', revision: '0' }
  const first = screenFor(request, away)
  expect(screen.getByText('m1')).toBeTruthy()
  typed()
  expect(goes()).toBe(false)
  first.unmount()
  screenFor(request, { ...away, unreachable: 'access_denied' })
  expect(screen.queryByText('m1')).toBeNull()
})

it('a channel shown from what was saved while its Group is out of reach goes when it is taken away', async () => {
  const { forgetSavedChannel } = await import('../../src/connection/groupsCache')
  const { request, scope } = computer()
  seed(scope)
  const away: GroupSummary = { ...summary, unreachable: 'timeout', channels: [], myMemberId: '', revision: '0' }
  screenFor(request, away)
  expect(screen.getByText('m1')).toBeTruthy()
  await act(async () => forgetSavedChannel(scope, 'g1', 'general'))
  await waitFor(() => expect(screen.queryByText('m1')).toBeNull())
})

/** A chat open with live details and messages, whose Group the list then says is out of reach, with a draft typed. */
async function chatThenAway() {
  const c = computer()
  let heard: ((event: Changed) => void) | undefined
  const reload = vi.fn()
  const directory = (group: GroupSummary): Directory => ({
    session: { profileId: 'me', sessionId: 's', writable: true, request: c.request },
    sessionVersion: 1, version: 1, groups: [group], status: 'ready',
    current: () => true, canWrite: () => true, refresh: () => {}, revalidate: async () => undefined,
    hear: (_g, _c, h) => { heard = h; return () => {} },
  })
  const target = { groupId: 'g1', channelId: 'general' }
  const view = render(<ChannelScreen directory={directory(summary)} summary={summary} target={target} show={() => {}} reload={reload} />)
  await act(async () => {
    c.answer('groups.info')!.resolve(info)
    c.answer('groups.channels.info')!.resolve(channel)
  })
  await act(async () => c.answer('groups.open')!.resolve(wholePage({ groupId: 'g1', channelId: 'general', messages: [message(1)] })))
  await waitFor(() => expect(screen.getByText('m1')).toBeTruthy())
  typed()
  const away: GroupSummary = { ...summary, unreachable: 'timeout', channels: [], myMemberId: '', revision: '0' }
  view.rerender(<ChannelScreen directory={directory(away)} summary={away} target={target} show={() => {}} reload={reload} />)
  await waitFor(() => expect(screen.getByText(/^No connection to Group g1/)).toBeTruthy())
  expect(goes()).toBe(false)
  const rerender = (group: GroupSummary) => view.rerender(<ChannelScreen directory={directory(group)} summary={group} target={target} show={() => {}} reload={reload} />)
  return { ...c, hear: () => heard!(cutOff('g1', 'general')), reload, rerender }
}

it('recovers by itself when a live read answers while the list still says the Group is out of reach', async () => {
  const { answer, asked, hear } = await chatThenAway()
  await act(async () => { hear() })
  await act(async () => answer('groups.open', 1)!.resolve(wholePage({ groupId: 'g1', channelId: 'general', messages: [message(1), message(2)] })))
  // The channel is read again, as the list last placed this sign-in, and its answer is checked before Send comes back.
  await waitFor(() => expect(asked.get('groups.info')?.length).toBe(2))
  expect(goes()).toBe(false)
  await act(async () => {
    answer('groups.info', 1)!.resolve(info)
    answer('groups.channels.info', 1)!.resolve(channel)
  })
  await waitFor(() => expect(screen.queryByText(/^No connection to Group g1/)).toBeNull())
  expect(goes()).toBe(true)
  expect((screen.getByLabelText('Message') as HTMLTextAreaElement).value).toBe('hello')
  expect(screen.getByText('m2')).toBeTruthy()
})

it('recovers by itself when the Group’s live watch goes on, with no new message', async () => {
  const { toldGroupAnswered } = await import('../../src/connection/groupsCache')
  const { answer } = await chatThenAway()
  await act(async () => { toldGroupAnswered('g1') })
  await act(async () => {
    answer('groups.info', 1)!.resolve(info)
    answer('groups.channels.info', 1)!.resolve(channel)
  })
  await waitFor(() => expect(screen.queryByText(/^No connection to Group g1/)).toBeNull())
  expect(goes()).toBe(true)
})

it('a refusal when checking again after the Group answered takes the chat away and keeps nothing saved', async () => {
  const { toldGroupAnswered } = await import('../../src/connection/groupsCache')
  const { answer, scope } = await chatThenAway()
  await act(async () => { toldGroupAnswered('g1') })
  await act(async () => answer('groups.info', 1)!.reject({ code: 'access_denied' }))
  await waitFor(() => expect(screen.queryByText('m1')).toBeNull())
  expect(scope.peek(details)).toBeUndefined()
  expect(scope.peek(chat)).toBeUndefined()
})

it('an offline answer when checking again sends nothing, and the next answer of the Group tries again', async () => {
  const { toldGroupAnswered } = await import('../../src/connection/groupsCache')
  const { answer } = await chatThenAway()
  await act(async () => { toldGroupAnswered('g1') })
  await act(async () => answer('groups.info', 1)!.reject({ code: 'offline' }))
  expect(goes()).toBe(false)
  expect(screen.getByText(/^No connection to Group g1/)).toBeTruthy()
  await act(async () => { toldGroupAnswered('g1') })
  await act(async () => {
    answer('groups.info', 2)!.resolve(info)
    answer('groups.channels.info', 2)!.resolve(channel)
  })
  await waitFor(() => expect(goes()).toBe(true))
})

it('a Group that changed while out of reach sends nothing and has its list read quietly', async () => {
  const { toldGroupAnswered } = await import('../../src/connection/groupsCache')
  const { answer, reload } = await chatThenAway()
  await act(async () => { toldGroupAnswered('g1') })
  await act(async () => {
    answer('groups.info', 1)!.resolve({ ...info, revision: '2' })
    answer('groups.channels.info', 1)!.resolve({ ...channel, revision: '2' })
  })
  await waitFor(() => expect(reload).toHaveBeenCalledWith({ groupId: 'g1', channelId: 'general' }, undefined, true))
  expect(goes()).toBe(false)
})

it('checks a changed Group again only once for the same list, without a loop of reads', async () => {
  const { toldGroupAnswered } = await import('../../src/connection/groupsCache')
  const { answer, asked, reload } = await chatThenAway()
  const changed = () => act(async () => {
    const at = (asked.get('groups.info')?.length ?? 1) - 1
    answer('groups.info', at)!.resolve({ ...info, revision: '2' })
    answer('groups.channels.info', at)!.resolve({ ...channel, revision: '2' })
  })
  await act(async () => { toldGroupAnswered('g1') })
  await changed()
  await waitFor(() => expect(reload).toHaveBeenCalledTimes(1))
  const infos = asked.get('groups.info')!.length
  // More answers of the Group while the list says the same: no new check, no new list read.
  await act(async () => { toldGroupAnswered('g1'); toldGroupAnswered('g1') })
  expect(asked.get('groups.info')!.length).toBe(infos)
  expect(reload).toHaveBeenCalledTimes(1)
})

it('a channel taken away after it came back while out of reach goes', async () => {
  const { toldGroupAnswered, forgetSavedChannel } = await import('../../src/connection/groupsCache')
  const { answer, scope } = await chatThenAway()
  await act(async () => { toldGroupAnswered('g1') })
  await act(async () => {
    answer('groups.info', 1)!.resolve(info)
    answer('groups.channels.info', 1)!.resolve(channel)
  })
  await waitFor(() => expect(goes()).toBe(true))
  await act(async () => forgetSavedChannel(scope, 'g1', 'general'))
  await waitFor(() => expect(screen.queryByLabelText('Message')).toBeNull())
})

it('a check that began before the channel was taken away brings nothing back when it answers', async () => {
  const { toldGroupAnswered, forgetSavedChannel } = await import('../../src/connection/groupsCache')
  const { answer, scope, asked } = await chatThenAway()
  await act(async () => { toldGroupAnswered('g1') })
  expect(asked.get('groups.info')).toHaveLength(2)
  expect(asked.get('groups.channels.info')).toHaveLength(2)
  await act(async () => forgetSavedChannel(scope, 'g1', 'general'))
  await waitFor(() => expect(screen.queryByLabelText('Message')).toBeNull())
  await act(async () => {
    answer('groups.info', 1)!.resolve(info)
    answer('groups.channels.info', 1)!.resolve(channel)
  })
  expect(screen.queryByLabelText('Message')).toBeNull()
})

it('after the list said the Group was back, a later time out of reach is checked anew, even if the list says the same', async () => {
  const { toldGroupAnswered } = await import('../../src/connection/groupsCache')
  const { answer, asked, rerender } = await chatThenAway()
  await act(async () => { toldGroupAnswered('g1') })
  await act(async () => {
    answer('groups.info', 1)!.resolve({ ...info, revision: '2' })
    answer('groups.channels.info', 1)!.resolve({ ...channel, revision: '2' })
  })
  // The list catches up (reachable), then the Group is out of reach again, listed exactly as before.
  rerender(summary)
  await act(async () => {
    const at = asked.get('groups.info')!.length - 1
    answer('groups.info', at)!.resolve(info)
    answer('groups.channels.info', at)!.resolve(channel)
  })
  rerender({ ...summary, unreachable: 'timeout', channels: [], myMemberId: '', revision: '0' })
  const before = asked.get('groups.info')!.length
  await act(async () => { toldGroupAnswered('g1') })
  expect(asked.get('groups.info')!.length).toBe(before + 1)
})

it('a refusal when checking again after the Group answered keeps the person’s text, with Copy and Remove', async () => {
  const { toldGroupAnswered } = await import('../../src/connection/groupsCache')
  const { answer } = await chatThenAway()
  await act(async () => { toldGroupAnswered('g1') })
  await act(async () => answer('groups.info', 1)!.reject({ code: 'access_denied' }))
  expect(await screen.findByRole('textbox', { name: 'What you wrote' })).toHaveValue('hello')
  expect(screen.queryByText('m1')).toBeNull()
  expect(screen.getByRole('button', { name: 'Copy' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Remove' })).toBeTruthy()
})

it('Remove after a refusal keeps the channel refused: opened again, it shows no saved history', async () => {
  const { request, scope, answer } = computer()
  screenFor(request).unmount()
  seed(scope)
  const under = scope.begin()
  scope.write(details, { kind: 'details', group: info, channel, savedAt: 2 }, undefined, under)
  scope.write(chat, savedChat(copyOf([message(1), message(2)]), 2), undefined, under)
  const second = screenFor(request)
  expect(screen.getByText('m1')).toBeTruthy()
  typed()
  await act(async () => answer('groups.info', 0)!.reject({ code: 'access_denied' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Remove' }))
  second.unmount()
  screenFor(request)
  expect(screen.queryByText('m1')).toBeNull()
})

it('a chat opened again before the channel is allowed again shows no saved history', async () => {
  const { request, scope, answer } = computer()
  screenFor(request).unmount()
  // A later read saved the channel, so its copy outlives the older refusal below.
  seed(scope)
  const under = scope.begin()
  scope.write(details, { kind: 'details', group: info, channel, savedAt: 2 }, undefined, under)
  scope.write(chat, savedChat(copyOf([message(1), message(2)]), 2), undefined, under)
  const second = screenFor(request)
  expect(screen.getByText('m1')).toBeTruthy()
  await act(async () => answer('groups.info', 0)!.reject({ code: 'access_denied' }))
  expect(scope.peek(details)).toBeDefined()
  second.unmount()
  // Opened again before any newer read answers: the saved copy is still there, but none of its history shows.
  screenFor(request)
  expect(screen.queryByText('m1')).toBeNull()
})

it.each([['member', true], ['admin', false]] as const)('in a channel only admins post in, a %s cannot post: %s', async (role, off) => {
  const { request, answer } = computer()
  const group = { ...summary, role }
  screenFor(request, group)
  await act(async () => {
    answer('groups.info')!.resolve({ ...info, role, members: [{ memberId: 'me', name: 'Me', role }] })
    answer('groups.channels.info')!.resolve({ ...channel, adminsOnly: true })
  })
  await waitFor(() => expect(screen.queryByText('Loading…')).toBeNull())
  if (off) {
    expect(screen.getByText('Only admins can post in this channel.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull()
  } else {
    typed()
    expect(send().disabled).toBe(false)
  }
})

it('posting turned to admins only while the chat is open stops a member posting, and a late answer from before does not bring it back', async () => {
  const { request, answer } = computer()
  const target = { groupId: 'g1', channelId: 'general' }
  const directory = (group: GroupSummary): Directory => ({
    session: { profileId: 'me', sessionId: 's', writable: true, request },
    sessionVersion: 1, version: 1, groups: [group], status: 'ready',
    current: () => true, canWrite: () => true, refresh: () => {}, revalidate: async () => undefined,
  })
  const view = render(<ChannelScreen directory={directory(summary)} summary={summary} target={target} show={() => {}} reload={vi.fn()} />)
  // The list is read again with the new revision before the first read of the channel answers.
  const changed = { ...summary, revision: '2' }
  view.rerender(<ChannelScreen directory={directory(changed)} summary={changed} target={target} show={() => {}} reload={vi.fn()} />)
  await act(async () => {
    answer('groups.info', 1)!.resolve({ ...info, revision: '2' })
    answer('groups.channels.info', 1)!.resolve({ ...channel, revision: '2', adminsOnly: true })
  })
  await waitFor(() => expect(screen.getByText('Only admins can post in this channel.')).toBeTruthy())
  expect(screen.queryByRole('button', { name: 'Send' })).toBeNull()
  // The first read answers late, from before the change: it shows nothing.
  await act(async () => {
    answer('groups.info', 0)!.resolve(info)
    answer('groups.channels.info', 0)!.resolve({ ...channel, adminsOnly: false })
  })
  expect(screen.getByText('Only admins can post in this channel.')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Send' })).toBeNull()
})

it('in a channel only admins post in, an admin can send a message', async () => {
  const { request, answer } = computer()
  screenFor(request, { ...summary, role: 'admin' })
  await act(async () => {
    answer('groups.info')!.resolve({ ...info, role: 'admin', members: [{ memberId: 'me', name: 'Me', role: 'admin' }] })
    answer('groups.channels.info')!.resolve({ ...channel, adminsOnly: true })
  })
  await waitFor(() => expect(screen.getByLabelText('Message')).toBeTruthy())
  typed()
  fireEvent.click(send())
  await waitFor(() => expect(answer('groups.send')).toBeDefined())
  const input = vi.mocked(request).mock.calls.find(([method]) => method === 'groups.send')![1] as { clientMessageId: string; text: string; channelId: string }
  expect(input).toMatchObject({ text: 'hello', channelId: 'general' })
  await act(async () => answer('groups.send')!.resolve({
    clientMessageId: input.clientMessageId, groupId: 'g1', channelId: 'general', messageId: 'm9', sequence: '9',
  }))
  await waitFor(() => expect((screen.getByLabelText('Message') as HTMLTextAreaElement).value).toBe(''))
})

it('a member posting in an open chat loses Send when posting turns admins only, a late answer does not bring it back, and the text stays', async () => {
  const { request, answer } = computer()
  const target = { groupId: 'g1', channelId: 'general' }
  const directory = (group: GroupSummary): Directory => ({
    session: { profileId: 'me', sessionId: 's', writable: true, request },
    sessionVersion: 1, version: 1, groups: [group], status: 'ready',
    current: () => true, canWrite: () => true, refresh: () => {}, revalidate: async () => undefined,
  })
  const at = (group: GroupSummary) => <ChannelScreen directory={directory(group)} summary={group} target={target} show={() => {}} reload={vi.fn()} />
  const view = render(at(summary))
  await act(async () => {
    answer('groups.info', 0)!.resolve(info)
    answer('groups.channels.info', 0)!.resolve(channel)
  })
  await waitFor(() => expect(send()).toBeTruthy())
  typed()
  expect(send().disabled).toBe(false)
  // The list is read again twice; the newer read says posting is for admins only, and answers first.
  view.rerender(at({ ...summary, revision: '2' }))
  view.rerender(at({ ...summary, revision: '3' }))
  await act(async () => {
    answer('groups.info', 2)!.resolve({ ...info, revision: '3' })
    answer('groups.channels.info', 2)!.resolve({ ...channel, revision: '3', adminsOnly: true })
  })
  await waitFor(() => expect(screen.getByText('Only admins can post in this channel.')).toBeTruthy())
  expect(screen.queryByRole('button', { name: 'Send' })).toBeNull()
  // The older read, from before the change, answers late: Send does not come back.
  await act(async () => {
    answer('groups.info', 1)!.resolve({ ...info, revision: '2' })
    answer('groups.channels.info', 1)!.resolve({ ...channel, revision: '2', adminsOnly: false })
  })
  expect(screen.getByText('Only admins can post in this channel.')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Send' })).toBeNull()
  // Posting opens again: what the member typed is still there.
  view.rerender(at({ ...summary, revision: '4' }))
  await act(async () => {
    answer('groups.info', 3)!.resolve({ ...info, revision: '4' })
    answer('groups.channels.info', 3)!.resolve({ ...channel, revision: '4', adminsOnly: false })
  })
  await waitFor(() => expect(screen.getByLabelText('Message')).toBeTruthy())
  expect((screen.getByLabelText('Message') as HTMLTextAreaElement).value).toBe('hello')
})
