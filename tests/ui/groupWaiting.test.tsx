import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { forgetUnconfirmedSends } from '../../src/ui/groups/ChannelChat'
import type { ApprovalCard, Changed, GroupsSource } from '../../src/ui/groups/contract'
import { GroupsTree } from '../../src/ui/groups/GroupsTree'
import { useGroups } from '../../src/ui/groups/useGroups'
import { WaitingWatch } from '../../src/ui/groups/Waiting'
import { forgetTold, mayBeAsked, OPEN_GROUPS_EVENT } from '../../src/ui/groups/waitingNotices'
import { HomeDock } from '../../src/ui/sidebar/HomeDock'
import { showToast } from '../../src/ui/toast/toastStore'
import { atlasChat } from './atlasChat'
import { atlasPermissions } from './atlasPermissions'
import { atlasPrivate } from './atlasPrivate'

const phone = vi.hoisted(() => ({ native: true, display: 'granted', shown: [] as { id: number; title: string; body: string }[] }))
vi.mock('@capacitor/local-notifications', () => ({ LocalNotifications: {
  requestPermissions: async () => ({ display: phone.display }),
  schedule: async ({ notifications }: { notifications: typeof phone.shown }) => { phone.shown.push(...notifications) },
  cancel: async () => { phone.shown = [] },
  addListener: async () => ({ remove: async () => {} }),
} }))
vi.mock('@capacitor/core', async original => {
  const real = await original<typeof import('@capacitor/core')>()
  return { ...real, Capacitor: { ...real.Capacitor, isNativePlatform: () => phone.native, isPluginAvailable: () => true, getPlatform: () => 'android' } }
})
vi.mock('../../src/ui/toast/toastStore', async original => ({ ...await original<typeof import('../../src/ui/toast/toastStore')>(), showToast: vi.fn() }))

let visibility: DocumentVisibilityState = 'visible'
beforeEach(() => {
  visibility = 'visible'
  Object.assign(phone, { native: true, display: 'granted', shown: [] })
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
})
afterEach(() => { cleanup(); localStorage.clear(); forgetTold(); forgetUnconfirmedSends(); vi.restoreAllMocks(); vi.mocked(showToast).mockClear() })

function setup({ tab = 'groups' as 'groups' | 'threads' } = {}) {
  const sample = atlasPermissions(atlasPrivate(atlasChat({ readers: 'told' })))
  let changed!: (event: Changed) => void
  const source: GroupsSource = { session: async () => sample.session, listen: async notify => { changed = notify; return () => {} } }
  function App() {
    const directory = useGroups(true, source)
    return <>{directory && (tab === 'groups' ? <GroupsTree directory={directory} /> : <WaitingWatch directory={directory} />)}<HomeDock tab={tab} onTab={() => {}} /></>
  }
  const view = render(<App />)
  const sent = (method: string) => sample.calls.filter(call => call.method === method)
  const next: ApprovalCard = { ...sample.card, botName: 'Notes' }
  return { ...sample, next, sent, view, tell: () => act(async () => { changed({ groupId: 'atlas', reason: 'permissions', what: 'approvals' }); await new Promise(resolve => setTimeout(resolve, 20)) }) }
}
const list = () => screen.findByRole('region', { name: 'Waiting for you' }, { timeout: 4000 })
const ready = () => screen.findByRole('button', { name: /^Group info for Atlas/ }, { timeout: 4000 })

it('lists what waits without what it is about, marks Groups, and opens it in its place', async () => {
  const { cards, next, tell } = setup()
  await ready()
  expect(screen.queryByRole('region', { name: 'Waiting for you' })).toBeNull()
  cards.push(next)
  await tell()
  const row = within(await list()).getByRole('button', { name: /Notes needs your OK/ })
  expect(row).toHaveTextContent('Notes needs your OK#design · Atlas')
  expect((await list()).textContent).not.toMatch(/clinic|Thursday|Lee/)
  expect(screen.getByRole('tab', { name: 'Groups, 1 waiting for you' })).toBeVisible()
  // The list is on screen: it says so by itself.
  expect(showToast).not.toHaveBeenCalled()
  fireEvent.click(row)
  const card = await screen.findByRole('region', { name: 'Notes needs your OK' })
  fireEvent.click(within(card).getByRole('button', { name: 'Reject' }))
  await waitFor(() => expect(cards[0]!.state).toBe('rejected'))
})

it('opens the private conversation a card waits in', async () => {
  const { cards, next, tell } = setup()
  await ready()
  cards.push({ ...next, conversationId: 'p1', messageId: 'p1-1' })
  await tell()
  const row = within(await list()).getByRole('button', { name: /Notes needs your OK/ })
  expect(row).toHaveTextContent('Private · Atlas')
  fireEvent.click(row)
  const page = await screen.findByRole('dialog', { name: 'Private conversation' }, { timeout: 4000 })
  expect(await within(page).findByRole('region', { name: 'Notes needs your OK' })).toBeVisible()
})

it('tells of it once on another tab, and again only of something new', async () => {
  const { cards, next, tell } = setup({ tab: 'threads' })
  await waitFor(() => expect(mayBeAsked()).toBe(true), { timeout: 4000 })
  cards.push(next)
  await tell()
  await waitFor(() => expect(showToast).toHaveBeenCalledTimes(1))
  expect(vi.mocked(showToast).mock.calls[0]![0]).toMatchObject({ message: 'A bot needs your OK' })
  await tell()
  expect(showToast).toHaveBeenCalledTimes(1)
  // Changed since: a new card, with a digest of its own.
  cards[0] = { ...next, digest: 'digest-2' }
  await tell()
  await waitFor(() => expect(showToast).toHaveBeenCalledTimes(2))
  const open = vi.fn()
  window.addEventListener(OPEN_GROUPS_EVENT, open, { once: true })
  vi.mocked(showToast).mock.calls[0]![0].action!.run()
  expect(open).toHaveBeenCalled()
})

it('notifies outside the app only once turned on, never says what it is about, and reads no messages', async () => {
  const { cards, next, tell, sent } = setup()
  await ready()
  cards.push(next)
  await tell()
  await list()
  visibility = 'hidden'
  cards.push({ ...next, approvalId: 'a2', digest: 'digest-2' })
  await tell()
  expect(phone.shown).toEqual([])
  visibility = 'visible'
  fireEvent.click(await screen.findByRole('switch', { name: 'Notify me on this phone' }))
  await waitFor(() => expect(screen.getByRole('switch', { name: 'Notify me on this phone' })).toBeChecked())
  visibility = 'hidden'
  const opened = sent('groups.open').length, listed = sent('groups.list').length
  cards.push({ ...next, approvalId: 'a3', digest: 'digest-3' })
  await tell()
  await waitFor(() => expect(phone.shown).toEqual([expect.objectContaining({ title: 'Mousse', body: 'A bot needs your OK' })]))
  expect([sent('groups.open').length, sent('groups.list').length]).toEqual([opened, listed])
  // Decided elsewhere: the notice goes.
  cards.length = 0
  await tell()
  await waitFor(() => expect(phone.shown).toEqual([]))
})

it('says so when the phone does not allow it, and stays off', async () => {
  phone.display = 'denied'
  const { cards, next, tell } = setup()
  await ready()
  cards.push(next)
  await tell()
  fireEvent.click(await screen.findByRole('switch', { name: 'Notify me on this phone' }))
  expect(await screen.findByText('Notifications for Mousse are off in this phone’s settings.')).toBeVisible()
  expect(screen.getByRole('switch', { name: 'Notify me on this phone' })).not.toBeChecked()
})

it('asks no Group whether it could ask, for a client that cannot, and each other Group once until it changes', async () => {
  const sample = setup()
  await ready()
  cleanup()
  const count = () => sample.sent('groups.features').length
  sample.session.asksOwner = false
  const source: GroupsSource = { session: async () => sample.session, listen: async () => () => {} }
  let refresh!: () => void
  function App() {
    const directory = useGroups(true, source)
    refresh = () => directory?.reread?.()
    return directory ? <GroupsTree directory={directory} /> : null
  }
  const before = count()
  const view = render(<App />)
  await ready()
  await act(async () => { refresh(); await new Promise(resolve => setTimeout(resolve, 30)) })
  expect(count()).toBe(before)
  view.unmount()
  // It can, but this Group does not.
  sample.session.asksOwner = true
  const { request } = sample.session
  sample.session.request = ((method, input) => (method === 'groups.features' ? (sample.calls.push({ method, input }), Promise.resolve({ methods: [] })) : request(method, input))) as typeof request
  render(<App />)
  await ready()
  await waitFor(() => expect(count()).toBe(before + 1))
  await act(async () => { refresh(); await new Promise(resolve => setTimeout(resolve, 30)) })
  expect(count()).toBe(before + 1)
  sample.group.revision = '8'
  await act(async () => { refresh(); await new Promise(resolve => setTimeout(resolve, 30)) })
  await waitFor(() => expect(count()).toBe(before + 2))
})

it('leaves out what is over, and keeps the list while it cannot be read again', async () => {
  const sample = setup()
  await ready()
  sample.cards.push(sample.next, { ...sample.next, approvalId: 'old', digest: 'old', expires: Date.now() - 1 }, { ...sample.next, approvalId: 'sent', digest: 'sent', state: 'sent' })
  await sample.tell()
  expect(within(await list()).getAllByRole('button', { name: /needs your OK/ })).toHaveLength(1)
  const { request } = sample.session
  sample.session.request = ((method, input) => (method === 'groups.approvals.list' ? Promise.reject({ code: 'timeout' }) : request(method, input))) as typeof request
  await sample.tell()
  expect(within(await list()).getAllByRole('button', { name: /needs your OK/ })).toHaveLength(1)
})
