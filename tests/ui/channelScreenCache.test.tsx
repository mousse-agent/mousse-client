import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { bindGroupsScope, cachedDetails, chatKey, detailsKey, groupsCache, savedChat, type GroupsCacheScope } from '../../src/connection/groupsCache'
import { memoryThreadCacheBackend } from '../../src/connection/threadCache'
import { forgetUnconfirmedSends } from '../../src/ui/groups/ChannelChat'
import { ChannelScreen } from '../../src/ui/groups/ChannelScreen'
import type { ChannelInfo, GroupInfo, GroupSummary, Message, Session } from '../../src/ui/groups/contract'
import type { Directory } from '../../src/ui/groups/useGroups'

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
  scope.write(chat, savedChat(messages, 1))
}

const typed = () => fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'hello' } })
const send = () => screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement

it('shows saved history while the details never come, and does not let the person send', () => {
  const { request, scope } = computer()
  seed(scope)
  screenFor(request)
  expect(screen.getByText('m1')).toBeTruthy()
  expect(screen.getByText('m2')).toBeTruthy()
  expect(screen.queryByText('Loading…')).toBeNull()
  typed()
  expect(send().disabled).toBe(true)
})

it('reads saved details back from disk after a restart', async () => {
  const backend = memoryThreadCacheBackend()
  const first = groupsCache(backend).scope('acct', 'node')
  seed(first)
  await new Promise(resolve => setTimeout(resolve, 0))
  const { request } = computer()
  bindGroupsScope(request, groupsCache(backend).scope('acct', 'node'))
  screenFor(request)
  await waitFor(() => expect(screen.getByText('m2')).toBeTruthy())
  typed()
  expect(send().disabled).toBe(true)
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
  await waitFor(() => expect(send().disabled).toBe(false))
  expect(asked.get('groups.open')).toHaveLength(1)
  await act(async () => answer('groups.open')!.resolve({ groupId: 'g1', channelId: 'general', head: '3', messages: [message(2), message(3)] }))
  await waitFor(() => expect(screen.getByText('m3')).toBeTruthy())
  expect(screen.getAllByText('m2')).toHaveLength(1)
  expect(screen.queryByText('m1')).toBeNull()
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

it('keeps saved history on screen, read-only, when the details cannot be read offline', async () => {
  const { request, scope, answer } = computer()
  seed(scope)
  screenFor(request)
  await act(async () => answer('groups.info')!.reject({ code: 'offline' }))
  await waitFor(() => expect(screen.getByText('Could not load this channel.')).toBeTruthy())
  expect(screen.getByText('m1')).toBeTruthy()
  typed()
  expect(send().disabled).toBe(true)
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

it.each(['not_found', 'unknown_operation'])('takes away saved details and history for a refusal that says %s', async code => {
  const { request, scope, answer } = computer()
  seed(scope)
  screenFor(request)
  await act(async () => answer('groups.info')!.reject({ code }))
  await waitFor(() => expect(screen.queryByText('m1')).toBeNull())
  expect(scope.peek(details)).toBeUndefined()
  expect(scope.peek(chat)).toBeUndefined()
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

it('a screen keeps saved history when an older refusal leaves a newer saved copy', async () => {
  const { request, scope, answer } = computer()
  screenFor(request).unmount()
  // A later read saved the channel; it now opens from that copy.
  seed(scope)
  const under = scope.begin()
  scope.write(details, { kind: 'details', group: info, channel, savedAt: 2 }, undefined, under)
  scope.write(chat, savedChat([message(1), message(2)], 2), undefined, under)
  screenFor(request)
  expect(screen.getByText('m1')).toBeTruthy()
  await act(async () => answer('groups.info', 0)!.reject({ code: 'access_denied' }))
  expect(scope.peek(details)).toBeDefined()
  expect(screen.getByText('m1')).toBeTruthy()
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

it('an open chat stays, read-only with its draft, when reading it again fails for want of a connection', async () => {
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
  await act(async () => answer('groups.open')!.resolve({ groupId: 'g1', channelId: 'general', head: '1', messages: [message(1)] }))
  await waitFor(() => expect(screen.getByText('m1')).toBeTruthy())
  typed()
  // The list is read again (a new directory), and reading the channel again fails offline.
  view.rerender(<ChannelScreen directory={directory(() => true)} summary={summary} target={target} show={() => {}} reload={vi.fn()} />)
  await act(async () => answer('groups.info', 1)!.reject({ code: 'offline' }))
  await waitFor(() => expect(screen.getByText('Could not load this channel.')).toBeTruthy())
  expect(screen.getByText('m1')).toBeTruthy()
  expect((screen.getByLabelText('Message') as HTMLTextAreaElement).value).toBe('hello')
  expect(send().disabled).toBe(true)
})

it('an open chat stays read-only, with the reason, while its Group is out of reach for now', async () => {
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
  await act(async () => answer('groups.open')!.resolve({ groupId: 'g1', channelId: 'general', head: '1', messages: [message(1)] }))
  await waitFor(() => expect(screen.getByText('m1')).toBeTruthy())
  typed()
  // The list read again says the Group's server does not answer: it lists no channels and no place in it.
  const away: GroupSummary = { ...summary, unreachable: 'timeout', channels: [], myMemberId: '', revision: '0' }
  view.rerender(<ChannelScreen directory={{ ...directory, groups: [away] }} summary={away} target={target} show={() => {}} reload={vi.fn()} />)
  await waitFor(() => expect(screen.getByText(/can’t be opened right now/)).toBeTruthy())
  expect(screen.getByText('m1')).toBeTruthy()
  expect((screen.getByLabelText('Message') as HTMLTextAreaElement).value).toBe('hello')
  expect(send().disabled).toBe(true)
})

it('a Group out of reach opens its channel from what was saved, read-only; a refused one does not', async () => {
  const { request, scope } = computer()
  seed(scope)
  const away: GroupSummary = { ...summary, unreachable: 'timeout', channels: [], myMemberId: '', revision: '0' }
  const first = screenFor(request, away)
  expect(screen.getByText('m1')).toBeTruthy()
  expect(send().disabled).toBe(true)
  first.unmount()
  screenFor(request, { ...away, unreachable: 'access_denied' })
  expect(screen.queryByText('m1')).toBeNull()
})

async function draftAfterRefusal(code: string, late = false) {
  const { request, scope, answer } = computer()
  seed(scope)
  const first = screenFor(request)
  typed()
  if (late) await act(async () => answer('groups.info')!.reject({ code: 'offline' }))
  await act(async () => answer(late ? 'groups.channels.info' : 'groups.info')!.reject({ code }))
  first.unmount()
  // Opened again where the channel is still listed and its details come from what was saved.
  const again = computer()
  again.scope.write(details, { kind: 'details', group: info, channel, savedAt: 3 })
  screenFor(again.request)
  return (screen.getByLabelText('Message') as HTMLTextAreaElement).value
}

it.each(['access_denied', 'not_found', 'unknown_operation'])('a refusal (%s) of the channel forgets what was typed there', async code => {
  expect(await draftAfterRefusal(code)).toBe('')
})

it.each(['access_denied', 'not_found'])('a late refusal (%s) after an offline failure forgets what was typed there too', async code => {
  expect(await draftAfterRefusal(code, true)).toBe('')
})

it('an offline failure keeps what was typed', async () => {
  const { request, scope, answer } = computer()
  seed(scope)
  const first = screenFor(request)
  typed()
  await act(async () => answer('groups.info')!.reject({ code: 'offline' }))
  first.unmount()
  const again = computer()
  again.scope.write(details, { kind: 'details', group: info, channel, savedAt: 3 })
  screenFor(again.request)
  expect((screen.getByLabelText('Message') as HTMLTextAreaElement).value).toBe('hello')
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

it('a late refusal of an old info page read keeps what is typed in the channel opened again since', async () => {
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
  const chat = screenFor(request)
  await act(async () => {
    answer('groups.info', 1)!.resolve(info)
    answer('groups.channels.info', 1)!.resolve(channel)
  })
  await waitFor(() => expect(scope.peek(details)).toBeDefined())
  typed()
  await act(async () => answer('groups.info', 0)!.reject({ code: 'access_denied' }))
  chat.unmount()
  screenFor(request)
  expect((screen.getByLabelText('Message') as HTMLTextAreaElement).value).toBe('hello')
})

it('a late refusal of an old chat read keeps what is typed in the channel opened again since', async () => {
  const { request, scope, answer } = computer()
  screenFor(request).unmount()
  const chat = screenFor(request)
  await act(async () => {
    answer('groups.info', 1)!.resolve(info)
    answer('groups.channels.info', 1)!.resolve(channel)
  })
  await waitFor(() => expect(scope.peek(details)).toBeDefined())
  typed()
  await act(async () => answer('groups.info', 0)!.reject({ code: 'not_found' }))
  chat.unmount()
  screenFor(request)
  expect((screen.getByLabelText('Message') as HTMLTextAreaElement).value).toBe('hello')
})

it('a refused read of the messages that comes after the chat closed forgets what was typed there', async () => {
  const { request, scope, answer, asked } = computer()
  seed(scope)
  const { unmount } = screenFor(request)
  await waitFor(() => expect(asked.get('groups.open')?.length).toBeGreaterThan(0))
  typed()
  unmount()
  await act(async () => answer('groups.open')!.reject({ code: 'not_found' }))
  const again = computer()
  again.scope.write(details, { kind: 'details', group: info, channel, savedAt: 3 })
  screenFor(again.request)
  expect((screen.getByLabelText('Message') as HTMLTextAreaElement).value).toBe('')
})

it.each([['open', false], ['closed', true]] as const)('a stale refusal keeps what is typed under a newer read whose copy could not be saved (chat %s)', async (_, close) => {
  const { request, scope, answer } = computer()
  screenFor(request).unmount()
  const newer = screenFor(request)
  // The old Group read is refused first, which also stops the newer read from saving its copy.
  await act(async () => answer('groups.info', 0)!.reject({ code: 'access_denied' }))
  await act(async () => {
    answer('groups.info', 1)!.resolve(info)
    answer('groups.channels.info', 1)!.resolve(channel)
  })
  await waitFor(() => expect(screen.getByLabelText('Message')).toBeTruthy())
  expect(scope.peek(details)).toBeUndefined()
  typed()
  if (close) newer.unmount()
  // Then the old channel read is refused too.
  await act(async () => answer('groups.channels.info', 0)!.reject({ code: 'access_denied' }))
  if (!close) newer.unmount()
  const again = computer()
  again.scope.write(details, { kind: 'details', group: info, channel, savedAt: 3 })
  screenFor(again.request)
  expect((screen.getByLabelText('Message') as HTMLTextAreaElement).value).toBe('hello')
})

it('a refusal of the newest read still forgets what was typed', async () => {
  const { request, scope, answer } = computer()
  seed(scope)
  const first = screenFor(request)
  await act(async () => {
    answer('groups.info')!.resolve(info)
    answer('groups.channels.info')!.resolve(channel)
  })
  typed()
  first.unmount()
  // Opened again: this newer read is the one refused.
  const second = screenFor(request)
  await act(async () => answer('groups.info', 1)!.reject({ code: 'not_found' }))
  second.unmount()
  const again = computer()
  again.scope.write(details, { kind: 'details', group: info, channel, savedAt: 3 })
  screenFor(again.request)
  expect((screen.getByLabelText('Message') as HTMLTextAreaElement).value).toBe('')
})

/** A newer read of the channel answers, but an older refused read stopped it from saving its copy. */
async function newerReadUnsaved() {
  const c = computer()
  screenFor(c.request).unmount()
  const newer = screenFor(c.request)
  await act(async () => c.answer('groups.info', 0)!.reject({ code: 'access_denied' }))
  await act(async () => {
    c.answer('groups.info', 1)!.resolve(info)
    c.answer('groups.channels.info', 1)!.resolve(channel)
  })
  await waitFor(() => expect(send()).toBeTruthy())
  expect(c.scope.peek(details)).toBeUndefined()
  return { ...c, newer }
}
const sent = (request: Session['request']) =>
  (vi.mocked(request).mock.calls.find(([method]) => method === 'groups.send')![1]) as { clientMessageId: string }
const reopen = () => {
  const again = computer()
  again.scope.write(details, { kind: 'details', group: info, channel, savedAt: 3 })
  screenFor(again.request)
}

it('a send on its way under a newer read survives a stale refusal, and its receipt still lands', async () => {
  const { request, answer } = await newerReadUnsaved()
  typed()
  fireEvent.click(send())
  await waitFor(() => expect(answer('groups.send')).toBeDefined())
  await act(async () => answer('groups.channels.info', 0)!.reject({ code: 'access_denied' }))
  await act(async () => answer('groups.send')!.resolve({
    clientMessageId: sent(request).clientMessageId, groupId: 'g1', channelId: 'general', messageId: 'm9', sequence: '9',
  }))
  await waitFor(() => expect((screen.getByLabelText('Message') as HTMLTextAreaElement).value).toBe(''))
  expect(screen.queryByText('Not sent yet.')).toBeNull()
})

it('a send not confirmed under a newer read is still there to try again after a stale refusal', async () => {
  const { answer, newer } = await newerReadUnsaved()
  typed()
  fireEvent.click(send())
  await waitFor(() => expect(answer('groups.send')).toBeDefined())
  await act(async () => answer('groups.send')!.reject({ code: 'timeout' }))
  await waitFor(() => expect(screen.getByText('Not sent yet.')).toBeTruthy())
  newer.unmount()
  await act(async () => answer('groups.channels.info', 0)!.reject({ code: 'access_denied' }))
  reopen()
  expect(screen.getByText('Not sent yet.')).toBeTruthy()
  expect((screen.getByLabelText('Message') as HTMLTextAreaElement).value).toBe('hello')
})

it('a send not confirmed is forgotten when the newest read of its channel is refused', async () => {
  const { request, scope, answer } = computer()
  seed(scope)
  const first = screenFor(request)
  await act(async () => {
    answer('groups.info')!.resolve(info)
    answer('groups.channels.info')!.resolve(channel)
  })
  typed()
  fireEvent.click(send())
  await waitFor(() => expect(answer('groups.send')).toBeDefined())
  await act(async () => answer('groups.send')!.reject({ code: 'timeout' }))
  await waitFor(() => expect(screen.getByText('Not sent yet.')).toBeTruthy())
  first.unmount()
  const second = screenFor(request)
  await act(async () => answer('groups.info', 1)!.reject({ code: 'not_found' }))
  second.unmount()
  reopen()
  expect(screen.queryByText('Not sent yet.')).toBeNull()
  expect((screen.getByLabelText('Message') as HTMLTextAreaElement).value).toBe('')
})
