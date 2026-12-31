import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { forgetUnconfirmedSends } from '../../src/ui/groups/ChannelChat'
import { FILE_METHODS, type GroupInfo } from '../../src/ui/groups/contract'
import { GroupsTree } from '../../src/ui/groups/GroupsTree'
import { nativeGroups } from '../../src/ui/groups/native'
import { useGroups } from '../../src/ui/groups/useGroups'

// The app's own way to the phone's client, from the tap on a channel to all that shows in it: each thing is asked once,
// also when the live watch of the Group comes up behind it.
const PRIVATE = ['channels', 'list', 'start', 'open', 'history', 'send', 'people', 'preview', 'status'].map(one => `groups.private.${one}`)
const engine = vi.hoisted(() => ({
  sessionId: 's1', asked: [] as string[], hears: (_event: object) => {}, answer: (_method: string): unknown => undefined,
}))
vi.mock('../../src/net/engine/plugin', () => ({ nativeMousseNet: () => ({
  hostedSession: async () => ({ profileId: 'p', sessionId: engine.sessionId, pending: null, audienceV1: true, permissionMethods: ['groups.features', ...PRIVATE, 'groups.approvals.list', ...FILE_METHODS] }),
  hostedRequest: async ({ method }: { method: string }) => { engine.asked.push(method.replace('groups.', '')); return engine.answer(method) },
  hostedWatch: async () => ({}), hostedUnwatch: async () => {},
  addListener: async (name: string, heard: (event: object) => void) => { if (name === 'groups.changed') engine.hears = heard; return { remove: async () => {} } },
}) }))
vi.mock('@capacitor/core', async original => ({
  ...await original<object>(),
  Capacitor: { isNativePlatform: () => true, isPluginAvailable: () => true, getPlatform: () => 'android' },
}))

const place = { groupId: 'club', channelId: 'd' }
let group: GroupInfo
/** What the Group says works there: private conversations and approvals only while its live watch is up. */
let works: string[]
beforeEach(() => {
  group = {
    groupId: 'club', name: 'Club', revision: '8', myMemberId: 'jo', role: 'member', membersCanAddChannels: true, membersCanInvite: true, retentionDays: 30,
    members: [{ memberId: 'jo', name: 'Jo', role: 'member' }, { memberId: 'sam', name: 'Sam', role: 'owner' }], bots: [],
    channels: [{ channelId: 'g', name: 'general', isGeneral: true, unread: 0 }, { channelId: 'd', name: 'design', isGeneral: false, unread: 0 }],
  }
  works = [...FILE_METHODS]
  engine.asked = []
  engine.answer = method => ({
    'groups.list': { groups: [group] }, 'groups.info': group, 'groups.features': { methods: works },
    'groups.channels.info': { ...group.channels[1]!, groupId: 'club', revision: group.revision, memberIds: ['jo', 'sam'], botIds: [], canManage: false, adminsOnly: false, muted: false },
    'groups.open': { ...place, head: '1', messages: [{ messageId: 'm1', sequence: '1', memberId: 'sam', text: 'Hello Jo' }] },
    'groups.audience': { ...place, revision: group.revision, open: false, bots: [], readers: group.members.map(({ memberId, name }) => ({ memberId, name, because: ['member'] })) },
    'groups.private.channels': { groupId: 'club', memberId: 'jo', ownerId: 'sam', channelIds: ['d'] }, 'groups.private.list': { conversations: [] },
    'groups.approvals.list': { cards: [], agreements: [] },
  } as Record<string, unknown>)[method] ?? Promise.reject({ code: 'unsupported' })
})
afterEach(() => { cleanup(); localStorage.clear(); forgetUnconfirmedSends(); vi.restoreAllMocks(); engine.sessionId = 's1' })

const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 40)) })
const tell = async (event: object) => { act(() => engine.hears({ groupId: 'club', ...event })); await settle() }
const plus = () => screen.queryByRole('button', { name: 'Attach' })
function App() {
  const directory = useGroups(true, nativeGroups(true)!)
  return directory ? <GroupsTree directory={directory} /> : null
}
async function openDesign() {
  render(<App />)
  fireEvent.click(await screen.findByRole('button', { name: 'Open #design' }))
  await screen.findByText('Hello Jo')
  await settle()
}

it('reads a channel once, also when its live watch comes up after it, and then only what may be new', async () => {
  await openDesign()
  expect(plus()).toBeVisible()
  expect(engine.asked).toEqual(expect.arrayContaining(['list', 'info', 'channels.info', 'open', 'features']))
  expect(new Set(engine.asked).size).toBe(engine.asked.length)
  engine.asked = []
  works = [...FILE_METHODS, ...PRIVATE, 'groups.approvals.list']
  act(() => engine.hears({ groupId: 'club', reason: 'coverage', notLive: [] }))
  // Nothing on screen goes for it.
  expect(plus()).toBeVisible()
  await settle()
  expect(screen.getByRole('button', { name: 'Write privately' })).toBeVisible()
  // The counts, and what works there: one ask for all that show it.
  expect(engine.asked.filter(one => !one.startsWith('private.') && one !== 'approvals.list')).toEqual(['info', 'features'])
})

it('reads the Group again when it changed before the live watch came up', async () => {
  await openDesign()
  engine.asked = []
  group = { ...group, revision: '9', members: [...group.members, { memberId: 'lee', name: 'Lee', role: 'member' }] }
  await tell({ reason: 'coverage', notLive: [] })
  // The counts, which say that it changed. Then the list, and with it the channel.
  expect(engine.asked[0]).toBe('info')
  expect(engine.asked).toEqual(expect.arrayContaining(['list', 'open', 'channels.info']))
})

it('takes private writing away at once when the live watch ends, and asks again what works there', async () => {
  await openDesign()
  works = [...FILE_METHODS, ...PRIVATE]
  await tell({ reason: 'coverage', notLive: [] })
  expect(screen.getByRole('button', { name: 'Write privately' })).toBeVisible()
  works = [...FILE_METHODS]
  engine.asked = []
  act(() => engine.hears({ groupId: 'club', reason: 'ended', error: 'unavailable' }))
  expect(screen.queryByRole('button', { name: 'Write privately' })).toBeNull()
  await settle()
  expect(engine.asked).toEqual(expect.arrayContaining(['list', 'features']))
  expect(screen.queryByRole('button', { name: 'Write privately' })).toBeNull()
})

it('shows the plus at once in a channel opened again, only for the same sign-in, and lets go of it once the Group takes no files', async () => {
  await openDesign()
  expect(plus()).toBeVisible()
  const answer = engine.answer
  let say!: (methods: string[]) => void
  engine.answer = method => (method === 'groups.features' ? new Promise(resolve => { say = methods => resolve({ methods }) }) : answer(method))
  fireEvent.click(screen.getByLabelText('Back'))
  fireEvent.click(await screen.findByRole('button', { name: 'Open #design' }))
  await screen.findByText('Hello Jo')
  expect(plus()).toBeVisible()
  await settle()
  await act(async () => say([]))
  await waitFor(() => expect(plus()).toBeNull())
  cleanup()
  // Said to somebody else.
  engine.answer = answer
  await openDesign()
  expect(plus()).toBeVisible()
  cleanup()
  engine.sessionId = 's2'
  engine.answer = method => (method === 'groups.features' ? new Promise(() => {}) : answer(method))
  await openDesign()
  expect(plus()).toBeNull()
})

it('asks no Group for what waits for this person while its live watch is not up', async () => {
  render(<App />)
  await screen.findByRole('button', { name: 'Open #design' })
  await settle()
  expect(engine.asked).toEqual(['list'])
})
