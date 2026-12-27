import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { forgetUnconfirmedSends } from '../../src/ui/groups/ChannelChat'
import { ChannelScreen } from '../../src/ui/groups/ChannelScreen'
import type { ChannelInfo, GroupAudience, GroupInfo, GroupReader, GroupSummary, Session } from '../../src/ui/groups/contract'
import { isAudience, readersWords } from '../../src/ui/groups/audience'
import type { Directory } from '../../src/ui/groups/useGroups'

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
/** The audience is answered by hand; everything else at once. */
function setup(methods: string[] | { code: string } = ['groups.audience']) {
  const asked: Pending[] = []
  const request = vi.fn((method: string) => {
    if (method === 'groups.audience') return new Promise((resolve, reject) => { asked.push({ resolve, reject }) })
    if (method === 'groups.features') return Array.isArray(methods) ? Promise.resolve({ methods }) : Promise.reject(methods)
    if (method === 'groups.info') return Promise.resolve(info)
    if (method === 'groups.channels.info') return Promise.resolve(channel)
    return Promise.resolve({ groupId: 'g1', channelId: 'd', head: '0', messages: [] })
  }) as unknown as Session['request']
  const directory = (more: object = {}): Directory => ({
    session: { profileId: 'me', sessionId: 's', writable: true, request }, sessionVersion: 1, signInCheck: 1, version: 1,
    groups: [summary], status: 'ready', current: () => true, canWrite: () => true, refresh: () => {}, revalidate: async () => undefined, ...more,
  } as Directory)
  const element = (more?: object) => <ChannelScreen directory={directory(more)} summary={summary} target={{ groupId: 'g1', channelId: 'd' }} show={() => {}} reload={() => {}} />
  const view = render(element())
  return { asked, request, update: (more: object) => act(async () => { view.rerender(element(more)) }) }
}
const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
const unknown = 'Can’t check who can read this right now.'

describe('who can read a channel', () => {
  it('names the readers, and why, and says that people added later read it too', async () => {
    const { asked } = setup()
    await flush()
    expect(screen.getByText('Checking who can read this…')).toBeTruthy()
    await act(async () => asked[0]!.resolve(audience([me, sam, kim], { bots: [{ botId: 'scout', name: 'Scout' }] })))
    const line = screen.getByRole('button', { name: /Who can read/ })
    expect(line.textContent).toBe('Who can read: You, Kim (Scout’s owner) and Sam, and people added later')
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
      expect(screen.queryByRole('button', { name: /Who can read/ })).toBeNull()
      cleanup()
    }
  })

  it('drops the readers with a newer list, and a late answer never brings them back', async () => {
    const { asked, update } = setup()
    await flush()
    await act(async () => asked[0]!.resolve(audience()))
    expect(screen.getByText(/You and Sam/)).toBeTruthy()
    await update({ version: 2 })
    expect(screen.queryByText(/You and Sam/)).toBeNull()
    await update({ version: 3 })
    await flush()
    await act(async () => asked.at(-1)!.resolve(audience([me, sam, { ...sam, memberId: 'jo', name: 'Jo' }])))
    for (const late of asked.slice(1, -1)) await act(async () => late.resolve(audience()))
    expect(screen.getByText(/You, Sam and Jo/)).toBeTruthy()
  })

  it('names nobody while a change is not read yet or the Group is out of reach, and reads again after', async () => {
    const { asked, update } = setup()
    await flush()
    await act(async () => asked[0]!.resolve(audience()))
    await update({ permissionsPending: new Set(['g1']) })
    expect(screen.getByText(unknown)).toBeTruthy()
    await update({ status: 'failed' })
    expect(screen.queryByText(/You and Sam/)).toBeNull()
    await update({ version: 2 })
    await flush()
    await act(async () => asked.at(-1)!.resolve(audience([me])))
    expect(screen.getByRole('button', { name: /Who can read/ }).textContent).toContain('You, and people added later')
  })

  it('shows nothing about readers where the Group cannot say it', async () => {
    for (const methods of [[], { code: 'unsupported' }]) {
      const { request } = setup(methods)
      await flush()
      expect(screen.queryByText(unknown)).toBeNull()
      expect(screen.queryByText(/Who can read/)).toBeNull()
      expect(vi.mocked(request).mock.calls.some(([method]) => method === 'groups.audience')).toBe(false)
      cleanup()
    }
  })
})

it('counts readers it has no room for, and names first those who read it for another reason', () => {
  const many = audience([me, sam, ...['Ana', 'Leo', 'Priya'].map((name): GroupReader => ({ memberId: name, name, why: 'member' })), kim], { bots: [{ botId: 'scout', name: 'Scout' }] })
  expect(readersWords(many, 4)).toBe('You, Kim (Scout’s owner), Sam and 3 others')
  expect(readersWords(many)).toBe('You, Scout, Sam, Ana, Leo, Priya and Kim (Scout’s owner)')
  expect(isAudience({ ...many, readers: [{ ...sam, why: 'admin' }] })).toBe(false)
})
