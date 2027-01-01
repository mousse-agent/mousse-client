import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { forgetUnconfirmedSends } from '../../src/ui/groups/ChannelChat'
import { ChannelScreen } from '../../src/ui/groups/ChannelScreen'
import { GroupSheet } from '../../src/ui/groups/GroupSheet'
import type { ChannelInfo, GroupAudience, GroupInfo, GroupReader, GroupSummary, Session } from '../../src/ui/groups/contract'
import { everyoneWords, isAudience, readersWords } from '../../src/ui/groups/audience'
import type { Directory } from '../../src/ui/groups/useGroups'
import { wholePage } from './whole'

afterEach(() => {
  cleanup()
  forgetUnconfirmedSends()
})

const summary: GroupSummary = {
  groupId: 'g1', name: 'Atlas', revision: '1', myMemberId: 'me', role: 'member', membersCanAddChannels: true, membersCanInvite: true,
  channels: [{ channelId: 'd', name: 'Design', isGeneral: false, unread: 0 }],
}
const info: GroupInfo = { ...summary, retentionDays: 30, members: [{ memberId: 'me', name: 'Me', role: 'member' }, { memberId: 'sam', name: 'Sam', role: 'member' }], bots: [] }
const channel: ChannelInfo = { ...summary.channels[0]!, groupId: 'g1', revision: '1', memberIds: ['me', 'sam'], botIds: [], canManage: false, adminsOnly: false, muted: false }
const me: GroupReader = { memberId: 'me', name: 'Me', why: 'you' }
const sam: GroupReader = { memberId: 'sam', name: 'Sam', why: 'member' }
const kim: GroupReader = { memberId: 'kim', name: 'Kim', why: 'bot_owner', botId: 'scout' }
const audience = (readers = [me, sam], more: Partial<GroupAudience> = {}): GroupAudience => ({ version: 1, everyone: false, laterReadEarlier: true, readers, bots: [], ...more })

type Pending = { resolve(value: unknown): void; reject(reason: unknown): void }
/** The audience is answered by hand; everything else at once. In the channel's info, unless `chat`. */
function setup(methods: string[] | { code: string } = ['groups.audience'], watched = true, chat = false) {
  const asked: Pending[] = []
  const request = vi.fn((method: string) => {
    if (method === 'groups.audience') return new Promise((resolve, reject) => { asked.push({ resolve, reject }) })
    if (method === 'groups.features') return Array.isArray(methods) ? Promise.resolve({ methods }) : Promise.reject(methods)
    if (method === 'groups.info') return Promise.resolve(info)
    if (method === 'groups.channels.info') return Promise.resolve(channel)
    if (method === 'groups.channels.mute') return Promise.resolve({ groupId: 'g1', channelId: 'd', revision: '2' })
    return Promise.resolve(wholePage({ groupId: 'g1', channelId: 'd', messages: [] }))
  }) as unknown as Session['request']
  const directory = (more: object = {}): Directory => ({
    session: { profileId: 'me', sessionId: 's', writable: true, request, ...(watched ? { watch: async () => undefined } : {}) }, sessionVersion: 1, signInCheck: 1, version: 1,
    groups: [summary], status: 'ready', current: () => true, canWrite: () => true, refresh: () => {}, revalidate: async () => undefined, ...more,
  } as Directory)
  const target = { groupId: 'g1', channelId: 'd' }
  const element = (more?: object) => chat
    ? <ChannelScreen directory={directory(more)} summary={summary} target={target} show={() => {}} reload={() => {}} />
    : <GroupSheet directory={directory(more)} summary={summary} target={target} create={vi.fn()} show={() => {}} reload={() => {}} />
  const view = render(element())
  return { asked, request, update: (more: object) => act(async () => { view.rerender(element(more)) }) }
}
const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
const unknown = 'Can’t check who can read this right now.'

describe('who can read a channel', () => {
  it('is said in the channel’s info, not over its chat, which does not ask', async () => {
    const { request } = setup(undefined, true, true)
    await screen.findByRole('textbox', { name: 'Message' })
    await flush()
    expect(vi.mocked(request).mock.calls.some(([method]) => method === 'groups.features')).toBe(true)
    expect(screen.queryByText(/Can read|who can read this/)).toBeNull()
    expect(vi.mocked(request).mock.calls.some(([method]) => method === 'groups.audience')).toBe(false)
  })

  it('names the readers, and why, and says that people added later read it too', async () => {
    const { asked } = setup()
    await flush()
    expect(screen.getByText('Checking who can read this…')).toBeTruthy()
    await act(async () => asked[0]!.resolve(audience([me, sam, kim], { bots: [{ botId: 'scout', name: 'Scout' }] })))
    const line = screen.getByRole('button', { name: /Can read/ })
    expect(line.textContent).toBe('Can read: you, Kim (Scout’s owner), Scout and Sam, and people added later')
    fireEvent.click(line)
    expect(screen.getByRole('dialog', { name: 'Who can read' })).toBeTruthy()
    expect(screen.getByText('Scout’s owner')).toBeTruthy()
    expect(screen.getByText(/People added later can read what is here now/)).toBeTruthy()
  })

  it('names nobody after a failure, a refusal or an answer it cannot trust', async () => {
    for (const end of [{ reject: { code: 'timeout' } }, { reject: { code: 'access_denied' } }, { resolve: audience([me], { unconfirmed: true }) },
      { resolve: audience([]) }, { resolve: { ...audience(), version: undefined } }, { resolve: audience([me, { ...sam, name: '' }]) }]) {
      const { asked } = setup()
      await flush()
      await act(async () => ('reject' in end ? asked[0]!.reject(end.reject) : asked[0]!.resolve(end.resolve)))
      expect(screen.getByText(unknown)).toBeTruthy()
      expect(screen.queryByRole('button', { name: /Can read/ })).toBeNull()
      cleanup()
    }
  })

  it('drops the readers with a newer list, and a late answer never brings them back', async () => {
    const { asked, update } = setup()
    await flush()
    await act(async () => asked[0]!.resolve(audience()))
    expect(screen.getByText(/you and Sam/)).toBeTruthy()
    await update({ version: 2 })
    expect(screen.queryByText(/you and Sam/)).toBeNull()
    await update({ version: 3 })
    await flush()
    await act(async () => asked.at(-1)!.resolve(audience([me, sam, { ...sam, memberId: 'jo', name: 'Jo' }])))
    for (const late of asked.slice(1, -1)) await act(async () => late.resolve(audience()))
    expect(screen.getByText(/you, Sam and Jo/)).toBeTruthy()
  })

  it('names a bot whose owner is in the channel too, and drops it with the next list once it left', async () => {
    const { asked, update } = setup()
    await flush()
    // The client gives Sam once, as a member, though Scout is Sam's.
    await act(async () => asked[0]!.resolve(audience([me, sam], { bots: [{ botId: 'scout', name: 'Scout' }] })))
    expect(screen.getByRole('button', { name: /Can read/ }).textContent).toBe('Can read: you, Scout and Sam, and people added later')
    await update({ version: 2 })
    expect(screen.queryByText(/Scout/)).toBeNull()
    await flush()
    await act(async () => asked.at(-1)!.resolve(audience([me, sam])))
    expect(screen.getByRole('button', { name: /Can read/ }).textContent).toBe('Can read: you and Sam, and people added later')
  })

  it('names the bots of a channel open to everyone', async () => {
    const { asked } = setup()
    await flush()
    await act(async () => asked[0]!.resolve(audience([me, sam], { everyone: true, bots: [{ botId: 'scout', name: 'Scout' }] })))
    expect(screen.getByRole('button', { name: /Can read/ }).textContent).toBe('Can read: everyone in Atlas and Scout, and people added later')
  })

  it('names nobody while a change is not read yet or the Group is out of reach, and reads again after', async () => {
    const { asked, update } = setup()
    await flush()
    await act(async () => asked[0]!.resolve(audience()))
    // Not asked yet, so nothing says that it can't be checked.
    await update({ permissionsPending: new Set(['g1']) })
    expect(screen.getByText('Checking who can read this…')).toBeTruthy()
    await update({ status: 'failed' })
    expect(screen.queryByText(/you and Sam/)).toBeNull()
    expect(screen.getByText(unknown)).toBeTruthy()
    await update({ version: 2 })
    await flush()
    await act(async () => asked.at(-1)!.resolve(audience([me])))
    expect(screen.getByRole('button', { name: /Can read/ }).textContent).toContain('Can read: you, and people added later')
  })

  it('says that it can’t check only once that failed or the phone is offline, not while it was not asked', async () => {
    const checking = 'Checking who can read this…'
    const { asked, update } = setup()
    // What works here is not known yet, then its own answer is on its way.
    expect(asked).toHaveLength(0)
    expect(await screen.findByText(checking)).toBeTruthy()
    await flush()
    expect(asked).toHaveLength(1)
    expect(screen.getByText(checking)).toBeTruthy()
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    fireEvent(window, new Event('offline'))
    expect(screen.getByText(unknown)).toBeTruthy()
    online.mockRestore()
    fireEvent(window, new Event('online'))
    expect(screen.getByText(checking)).toBeTruthy()
    await act(async () => asked[0]!.reject({ code: 'timeout' }))
    expect(screen.getByText(unknown)).toBeTruthy()
    await update({ version: 2 })
    expect(screen.getByText(checking)).toBeTruthy()
    await flush()
    await act(async () => asked.at(-1)!.resolve(audience()))
    expect(screen.getByRole('button', { name: /Can read/ }).textContent).toContain('you and Sam')
  })

  it('asks a client that names the readers itself also while nobody knows what works in the Group', async () => {
    const { asked, request, update } = setup({ code: 'timeout' })
    await flush()
    expect(asked).toHaveLength(0)
    await update({ session: { profileId: 'me', sessionId: 's', writable: true, request, namesReaders: true, watch: async () => undefined } })
    await flush()
    await act(async () => asked[0]!.resolve(audience()))
    expect(screen.getByText(/you and Sam/)).toBeTruthy()
  })

  it('names nobody once a change saved here makes the details on screen older, while the list is not read again', async () => {
    const { asked } = setup()
    await flush()
    await act(async () => asked[0]!.resolve(audience()))
    expect(screen.getByText(/you and Sam/)).toBeTruthy()
    // Saved as revision 2. The list is never read again here, as when that read hangs or fails.
    await act(async () => { fireEvent.click(screen.getByRole('switch', { name: 'Mute notifications' })) })
    await flush()
    expect(screen.queryByText(/you and Sam/)).toBeNull()
    expect(screen.queryByRole('button', { name: /Can read/ })).toBeNull()
    expect(asked).toHaveLength(1)
  })

  it('keeps the names while the live watch comes up, and does not ask for them again', async () => {
    const { asked, update } = setup()
    await flush()
    await act(async () => asked[0]!.resolve(audience()))
    await update({ watchesBegun: new Map([['atlas', 1]]) })
    await flush()
    expect(screen.getByText(/you and Sam/)).toBeTruthy()
    expect(asked).toHaveLength(1)
  })

  it('says when it checked where the Group does not tell of changes, and checks again on a tap', async () => {
    const { asked } = setup(undefined, false)
    await flush()
    await act(async () => asked[0]!.resolve(audience()))
    const line = screen.getByRole('button', { name: /^Could read at .+: you and Sam/ })
    fireEvent.click(line)
    expect(screen.getByText(/^Checked at .+ Later changes may not show here yet\.$/)).toBeTruthy()
    expect(asked).toHaveLength(2)
    await act(async () => asked[1]!.reject({ code: 'access_denied' }))
    expect(screen.getByText(unknown)).toBeTruthy()
    expect(screen.queryByText(/you and Sam/)).toBeNull()
  })

  it('shows nothing about readers where the Group cannot say it', async () => {
    for (const methods of [[], { code: 'unsupported' }]) {
      const { request } = setup(methods)
      await flush()
      expect(screen.queryByText(unknown)).toBeNull()
      expect(screen.queryByText(/Can read/)).toBeNull()
      expect(vi.mocked(request).mock.calls.some(([method]) => method === 'groups.audience')).toBe(false)
      cleanup()
    }
  })
})

it('says you for this person, also when the client names everybody alike', async () => {
  const { asked } = setup()
  await flush()
  await act(async () => asked[0]!.resolve(audience([{ ...me, why: 'member' }, sam])))
  const line = screen.getByRole('button', { name: /^Can read: you and Sam/ })
  fireEvent.click(line)
  expect(within(screen.getByRole('dialog', { name: 'Who can read' })).getByText(/^Me \(you\)/)).toBeTruthy()
})

it('counts readers it has no room for, and names first those who read it for another reason', () => {
  const many = audience([me, sam, ...['Ana', 'Leo', 'Priya'].map((name): GroupReader => ({ memberId: name, name, why: 'member' })), kim], { bots: [{ botId: 'scout', name: 'Scout' }] })
  expect(readersWords(many, 4)).toBe('you, Kim (Scout’s owner), Scout and 4 others')
  expect(readersWords(many)).toBe('you, Scout, Sam, Ana, Leo, Priya and Kim (Scout’s owner)')
  // Every reader is counted once, each bot too: three named and the rest make all of them.
  const bots = ['Scout', 'Notes', 'Pip'].map(name => ({ botId: name.toLowerCase(), name }))
  expect(readersWords({ ...many, bots }, 4)).toBe('you, Kim (Scout’s owner), Scout and 6 others')
  expect(many.readers.length + bots.length).toBe(3 + 6)
  expect(readersWords(audience([me, sam], { bots: bots.slice(0, 2) }), 4)).toBe('you, Scout, Notes and Sam')
  expect(everyoneWords('Atlas', { bots }, 4)).toBe('everyone in Atlas, Scout, Notes and Pip')
  expect(everyoneWords('Atlas', { bots: [...bots, { botId: 'x', name: 'X' }] }, 4)).toBe('everyone in Atlas and 4 bots')
  expect(everyoneWords('Atlas', { bots: [] }, 4)).toBe('everyone in Atlas')
  expect(isAudience({ ...many, readers: [{ ...sam, why: 'admin' }] })).toBe(false)
})
