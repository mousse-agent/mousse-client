import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { forgetUnconfirmedSends } from '../../src/ui/groups/ChannelChat'
import { ChannelScreen } from '../../src/ui/groups/ChannelScreen'
import type { ApprovalCard, GroupPermissionMethod, GroupsSource, GroupSummary, Method } from '../../src/ui/groups/contract'
import { GroupsTree } from '../../src/ui/groups/GroupsTree'
import { nativeGroups } from '../../src/ui/groups/native'
import { checkedAnswer } from '../../src/ui/groups/permissionAnswers'
import { RolesAndBots } from '../../src/ui/groups/RolesAndBots'
import { useGroups, type Directory } from '../../src/ui/groups/useGroups'
import { atlasChat } from './atlasChat'
import { asked, atlasPrivate } from './atlasPrivate'
import { atlasPermissions } from './atlasPermissions'

vi.mock('../../src/ui/groups/native', () => ({ nativeGroups: vi.fn() }))

// Each of these is a case an independent review found: what it says happened before the fix.
beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }) })
afterEach(() => { cleanup(); forgetUnconfirmedSends(); vi.useRealTimers(); vi.restoreAllMocks() })

const wait = (ms = 800) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
function held<T>() { let done!: (value: T) => void; let fail!: (reason: unknown) => void; const promise = new Promise<T>((resolve, reject) => { done = resolve; fail = reject }); return { promise, done, fail } }

function setup(without: GroupPermissionMethod[] = []) {
  const sample = atlasPermissions(atlasPrivate(atlasChat({ readers: 'told' })))
  const { group, session, calls } = sample
  const plain = session.request
  /** Answers one method by hand from now on. */
  const by = new Map<Method, (input: any) => unknown>()
  session.request = (async (method: Method, input: any) => {
    if (method === 'groups.features') { const { methods } = await plain(method, input) as { methods: GroupPermissionMethod[] }; return { methods: methods.filter(one => !without.includes(one)) } }
    const own = by.get(method)
    if (own) { calls.push({ method, input }); return own(input) }
    return plain(method as never, input as never)
  }) as typeof plain
  let version = 1
  const directory = (more: object = {}): Directory => ({
    session, sessionVersion: 1, signInCheck: 1, version, groups: [group as GroupSummary], status: 'ready',
    current: () => true, canWrite: () => true, refresh: () => {}, revalidate: async () => undefined, ...more,
  } as Directory)
  const channel = () => <ChannelScreen directory={directory()} summary={group} target={{ groupId: 'atlas', channelId: 'd' }} show={() => {}} reload={() => {}} />
  const info = () => <RolesAndBots directory={directory()} group={group} />
  const sent = (method: string) => calls.filter(call => call.method === method).map(call => call.input as Record<string, any>)
  const show = (element: () => React.ReactElement) => {
    const view = render(element())
    return { ...view, again: () => act(async () => { version++; view.rerender(element()) }) }
  }
  return { ...sample, plain, by, channel, info, sent, show }
}
const box = () => screen.getAllByRole('textbox', { name: 'Message' }).at(-1)!
const write = (text: string) => fireEvent.change(box(), { target: { value: text } })
const send = () => fireEvent.click(screen.getAllByRole('button', { name: 'Send' }).at(-1)!)
async function lockForScout() {
  fireEvent.click(await screen.findByRole('button', { name: 'Write privately' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Choose' }))
  fireEvent.click(screen.getByRole('switch', { name: /^Scout/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Done' }))
  await screen.findByText(/^Only you/)
}

describe('a private send and the box it came from', () => {
  it('1: keeps what is written after a send without an answer, whatever becomes of the draft that was sent', async () => {
    const { show, channel, state, drafts } = setup()
    const view = show(channel)
    await lockForScout()
    write('A')
    await wait()
    state.fail = 'timeout'
    send()
    await screen.findByText('This may not have been sent.')
    write('B')
    await wait()
    drafts.length = 0
    await view.again()
    await wait()
    expect(box()).toHaveValue('B')
    // Nor does another device's draft take its place.
    drafts.push({ id: 'far', draft: { locked: true, text: 'C', mentions: [], memberIds: [], botIds: ['scout'], audienceVersion: 0 } })
    await view.again()
    await wait()
    expect(box()).toHaveValue('B')
  })

  it('2: leaves no draft of a message that went, also when the channel was left meanwhile', async () => {
    const { show, channel, by, plain, drafts } = setup()
    const view = show(channel)
    await lockForScout()
    write('A')
    await wait()
    expect(drafts).toHaveLength(1)
    const answer = held<void>()
    by.set('groups.private.start', input => answer.promise.then(() => plain('groups.private.start', input)))
    send()
    view.unmount()
    await wait()
    await act(async () => answer.done())
    await wait()
    expect(drafts).toEqual([])
  })
})

describe('rights that changed meanwhile', () => {
  const openEvents = async () => {
    fireEvent.click(await screen.findByRole('button', { name: /^Notes/ }))
    fireEvent.click(await screen.findByRole('button', { name: /^Create events/ }))
    fireEvent.click(screen.getByRole('switch', { name: 'Kim' }))
  }

  it('3: a late answer to a save does not bring back rights a newer list took away', async () => {
    const { show, info, by, plain, bots } = setup()
    const view = show(info)
    await openEvents()
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    const answer = held<void>()
    by.set('groups.rights.save', async input => { const saved = await plain('groups.rights.save', input); await answer.promise; return saved })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await wait(50)
    const notes = bots.get('notes')!
    Object.assign(notes, { version: 7, canEdit: false, abilities: notes.abilities.map(one => ({ ...one, to: [] })) })
    await view.again()
    await screen.findByRole('region', { name: 'What you can use' })
    await act(async () => answer.done())
    await wait(50)
    expect(screen.getByRole('region', { name: 'What you can use' })).toBeVisible()
    expect(screen.queryByRole('region', { name: 'Who can use it' })).toBeNull()
  })

  it('4: an open list of who holds a right goes with the right to change it', async () => {
    const { show, info, bots } = setup()
    const view = show(info)
    await openEvents()
    expect(screen.getByRole('dialog', { name: 'Create events' })).toBeVisible()
    const notes = bots.get('notes')!
    Object.assign(notes, { version: 6, canEdit: false, abilities: notes.abilities.map(one => ({ ...one, to: [] })) })
    await view.again()
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Create events' })).toBeNull())
    expect(screen.queryByRole('switch', { name: 'Kim' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
  })

  it('11: an ability that came since shows only once the older version is let go', async () => {
    const { show, info, bots } = setup()
    const notes = bots.get('notes')!
    const all = notes.abilities
    notes.abilities = all.slice(0, 1)
    const view = show(info)
    fireEvent.click(await screen.findByRole('button', { name: /^Notes/ }))
    fireEvent.click(await screen.findByRole('button', { name: /^Answer questions/ }))
    fireEvent.click(screen.getByRole('switch', { name: 'Everyone in the Group' }))
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    Object.assign(notes, { version: 6, abilities: all })
    await view.again()
    expect(await screen.findByText('Someone else changed this. Nothing was saved.')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'See the new version' }))
    expect(await screen.findByRole('button', { name: /^See when I’m free/ })).toBeVisible()
  })

  it('10: a yes without an answer goes again exactly as it was', async () => {
    const { show, info, bots, by, plain, sent } = setup()
    const notes = bots.get('notes')!
    notes.agreements = [{ agreementId: 'g1', kind: 'joined_role', memberId: 'kim', roleId: 'design', abilityIds: ['free'] }]
    const view = show(info)
    fireEvent.click(await screen.findByRole('button', { name: /^Notes/ }))
    by.set('groups.rights.agree', () => Promise.reject({ code: 'timeout' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Yes' }))
    await screen.findByText('No confirmation yet. Try again to finish it.')
    notes.version = 6
    await view.again()
    await wait(50)
    by.set('groups.rights.agree', input => plain('groups.rights.agree', input))
    fireEvent.click(screen.getByRole('button', { name: 'Yes' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Yes' })).toBeNull())
    const [first, again] = sent('groups.rights.agree')
    expect(again).toEqual(first)
  })
})

describe('an approval without an answer', () => {
  const card = () => screen.findByRole('region', { name: 'Notes needs your OK' })
  const withCard = (over: Partial<ApprovalCard> = {}, without?: GroupPermissionMethod[]) => {
    const sample = setup(without)
    sample.cards.push({ ...sample.card, ...over })
    return sample
  }

  it('5: can only be finished, also after the channel was closed and opened again', async () => {
    const { show, channel, change, sent } = withCard()
    const view = show(channel)
    change.fail = 'timeout'
    fireEvent.click(within(await card()).getByRole('button', { name: 'Allow Once' }))
    await screen.findByText('No confirmation yet. Try again to finish it.')
    view.unmount()
    show(channel)
    const one = within(await card())
    expect(one.getByRole('button', { name: 'Reject' })).toBeDisabled()
    expect(one.getByRole('button', { name: 'Allow for Today' })).toBeDisabled()
    change.fail = undefined
    fireEvent.click(one.getByRole('button', { name: 'Allow Once' }))
    await waitFor(() => expect(sent('groups.approvals.decide')).toHaveLength(2))
    const [first, again] = sent('groups.approvals.decide')
    expect(again).toEqual(first)
  })

  it('6: a changed answer without a confirmation can be finished with the same words', async () => {
    const { show, channel, change, sent } = withCard()
    show(channel)
    fireEvent.click(within(await card()).getByRole('button', { name: 'Change it' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Answer' }), { target: { value: 'Yes, from 3.' } })
    change.fail = 'timeout'
    fireEvent.click(screen.getByRole('button', { name: 'Make a new card' }))
    await screen.findByText('No confirmation yet. Try again to finish it.')
    expect(within(await card()).getByText('Yes, from 3.')).toBeVisible()
    change.fail = undefined
    fireEvent.click(within(await card()).getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(sent('groups.approvals.revise')).toHaveLength(2))
    const [first, again] = sent('groups.approvals.revise')
    expect(again).toEqual(first)
    await waitFor(async () => expect(within(await card()).getByRole('button', { name: 'Allow Once' })).toBeEnabled())
  })

  it('9: offers no yes or no where the Group takes none, and no box or answer where it takes none', async () => {
    const { show, channel, requests } = withCard({}, ['groups.approvals.decide', 'groups.private.send', 'groups.requests.confirm', 'groups.requests.cancel'])
    requests.push(asked({ notice: 'confirm_passing_on', can: ['confirm', 'cancel'], confirm: { digest: 'd1', ability: 'See when I’m free', input: [], receivers: [{ memberId: 'kim', name: 'Kim', why: 'bot_owner', botId: 'notes' }], toBotId: 'notes', expires: Date.now() + 60_000, as: 'asker' } }))
    show(channel)
    const one = within(await card())
    for (const name of ['Reject', 'Allow Once', 'Allow for Today']) expect(one.queryByRole('button', { name })).toBeNull()
    const ask = within(await screen.findByRole('region', { name: 'Ask another bot?' }))
    expect(ask.queryAllByRole('button')).toEqual([])
    fireEvent.click(await screen.findByRole('button', { name: /private repl/ }))
    const page = within(await screen.findByRole('dialog', { name: 'Private conversation' }))
    await page.findByText(/48 euros/)
    expect(page.queryByRole('textbox', { name: 'Message' })).toBeNull()
  })
})

it('7: a private conversation is not read, so not marked as read, while nobody sees it', async () => {
  let visibility: DocumentVisibilityState = 'visible'
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => visibility === 'hidden')
  const { session, sent, by, plain } = setup()
  const source: GroupsSource = { session: async () => session, listen: async () => () => {} }
  // The phone's own Groups, so its saved list stays on screen while the sign-in is checked again.
  vi.mocked(nativeGroups).mockReturnValue(source)
  function App() { const directory = useGroups(true); return directory ? <GroupsTree directory={directory} /> : null }
  render(<App />)
  fireEvent.click(await screen.findByRole('button', { name: 'Open #design' }, { timeout: 4000 }))
  await lockForScout()
  const answer = held<void>()
  by.set('groups.private.start', async input => { const started = await plain('groups.private.start', input); await answer.promise; return started })
  write('A')
  send()
  await wait(50)
  visibility = 'hidden'
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  await act(async () => answer.done())
  await wait(100)
  expect(sent('groups.private.open')).toEqual([])
  visibility = 'visible'
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  await waitFor(() => expect(sent('groups.private.open').length).toBeGreaterThan(0), { timeout: 4000 })
})

it('8: takes no receipt of another message, and no mark that is not words', async () => {
  const { plain } = setup()
  const input = { groupId: 'atlas', channelId: 'd', clientMessageId: 'A', text: 'x', mentions: [], memberIds: [], botIds: ['scout'], audienceVersion: 1 }
  const good = await plain('groups.private.start', input) as any
  expect(() => checkedAnswer('groups.private.start', input, good)).not.toThrow()
  for (const bad of [{ ...good, receipt: { ...good.receipt, clientMessageId: 'B' } }, { ...good, conversation: { ...good.conversation, channelId: 'g' } }, { ...good, receipt: { ...good.receipt, groupId: 'other' } }])
    expect(() => checkedAnswer('groups.private.start', input, bad)).toThrow()
  const place = { groupId: 'atlas', conversationId: 'p1' }
  const page = await plain('groups.private.open', place) as any
  expect(() => checkedAnswer('groups.private.open', place, page)).not.toThrow()
  for (const bad of [{ mark: { earlierTo: {} } }, { mark: { okBy: 1 } }, { botId: {} }, { mentions: 'scout' }])
    expect(() => checkedAnswer('groups.private.open', place, { ...page, messages: [{ ...page.messages[0], ...bad }] })).toThrow()
})
