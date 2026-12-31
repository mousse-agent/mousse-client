import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApprovalCard } from '../../src/ui/groups/ApprovalCards'
import { forgetUnconfirmedSends } from '../../src/ui/groups/ChannelChat'
import type { ApprovalCard as Card, GroupSummary, Method } from '../../src/ui/groups/contract'
import { useRead } from '../../src/ui/groups/permissionCalls'
import { RolesAndBots } from '../../src/ui/groups/RolesAndBots'
import type { Directory } from '../../src/ui/groups/useGroups'
import { useWaiting } from '../../src/ui/groups/Waiting'
import { forgetTold } from '../../src/ui/groups/waitingNotices'
import { showToast } from '../../src/ui/toast/toastStore'
import { atlasChat } from './atlasChat'
import { atlasPermissions } from './atlasPermissions'
import { atlasPrivate } from './atlasPrivate'

vi.mock('../../src/ui/toast/toastStore', async original => ({ ...await original<typeof import('../../src/ui/toast/toastStore')>(), showToast: vi.fn() }))

// Each of these is a case an independent review found: what it says happened before the fix.
beforeEach(() => { vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible') })
afterEach(() => { cleanup(); localStorage.clear(); forgetTold(); forgetUnconfirmedSends(); vi.restoreAllMocks(); vi.mocked(showToast).mockClear() })

const LOST = 'No confirmation yet. Try again to finish it.'
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
function held<T>() { let done!: (value: T) => void; let fail!: (reason: unknown) => void; const promise = new Promise<T>((resolve, reject) => { done = resolve; fail = reject }); return { promise, done, fail } }
const refuse = (code: string) => () => Promise.reject({ code })

function setup() {
  const sample = atlasPermissions(atlasPrivate(atlasChat({ readers: 'told' })))
  const { group, session } = sample
  const plain = session.request
  /** Answers one method by hand from now on. */
  const by = new Map<Method, (input: any) => unknown>()
  const asked: { method: Method; input: Record<string, any> }[] = []
  session.request = (async (method: Method, input: any) => {
    asked.push({ method, input })
    const own = by.get(method)
    return own ? own(input) : plain(method as never, input as never)
  }) as typeof plain
  const directory = (more: object = {}): Directory => ({
    session, sessionVersion: 1, signInCheck: 1, version: 1, groups: [group as GroupSummary], status: 'ready',
    current: () => true, canWrite: () => true, refresh: () => {}, revalidate: async () => undefined, ...more,
  } as Directory)
  const sent = (method: Method) => asked.filter(call => call.method === method).map(call => call.input)
  let version = 1
  const info = () => {
    const view = render(<RolesAndBots directory={directory({ version })} group={group} />)
    /** The list was read anew. */
    const again = async (more: object = {}) => { await act(async () => { view.rerender(<RolesAndBots directory={directory({ version: ++version, ...more })} group={group} />) }); await settle() }
    return { ...view, again }
  }
  const approval = (first: Partial<Card> = {}) => {
    const element = (over: Partial<Card>) => <ApprovalCard card={{ ...sample.card, ...over }} group={group} directory={directory()} features={{ known: true, has: () => true, had: () => true }} changed={() => {}} />
    const view = render(element(first))
    return { ...view, becomes: (over: Partial<Card>) => view.rerender(element(over)) }
  }
  return { ...sample, plain, by, sent, directory, info, approval }
}
const button = (name: string | RegExp) => screen.getByRole('button', { name })
const press = (name: string | RegExp) => fireEvent.click(button(name))

describe('1: a retry that says nothing of the first try', () => {
  it.each(['not_confirmed', 'access_denied', 'not_available', 'cannot_check', 'busy'])('leaves it as unknown as it was (%s)', async code => {
    const { approval, by, sent } = setup()
    approval()
    by.set('groups.approvals.decide', refuse('timeout'))
    press('Allow Once')
    await screen.findByText(LOST)
    by.set('groups.approvals.decide', refuse(code))
    press('Allow Once')
    await waitFor(() => expect(button('Allow Once')).toBeEnabled())
    expect(screen.getByText(LOST)).toBeVisible()
    expect(button('Reject')).toBeDisabled()
    expect(button('Allow for Today')).toBeDisabled()
    by.delete('groups.approvals.decide')
    press('Allow Once')
    await waitFor(() => expect(screen.queryByText(LOST)).toBeNull())
    const [first, ...rest] = sent('groups.approvals.decide')
    expect(rest).toEqual([first, first])
  })

  it('lets go of a first try that was refused the same way', async () => {
    const { approval, by } = setup()
    approval()
    by.set('groups.approvals.decide', refuse('not_confirmed'))
    press('Allow Once')
    expect(await screen.findByText('You didn’t confirm it, so nothing was changed.')).toBeVisible()
    for (const name of ['Reject', 'Allow for Today', 'Allow Once']) expect(button(name)).toBeEnabled()
  })

  it.each(['cannot_check', 'closed'])('never says that nothing was changed when nobody can tell (%s)', async code => {
    const { approval, by, sent } = setup()
    approval()
    by.set('groups.approvals.decide', refuse(code))
    press('Allow Once')
    expect(await screen.findByText(LOST)).toBeVisible()
    expect(screen.queryByText(/Nothing was changed/)).toBeNull()
    expect(button('Reject')).toBeDisabled()
    by.delete('groups.approvals.decide')
    press('Allow Once')
    await waitFor(() => expect(screen.queryByText(LOST)).toBeNull())
    const [first, again] = sent('groups.approvals.decide')
    expect(again).toEqual(first)
  })

  it('lets go of what the phone did not send, as the live watch is down', async () => {
    const { approval, by } = setup()
    approval()
    by.set('groups.approvals.decide', refuse('no_watch'))
    press('Allow Once')
    expect(await screen.findByText('Can’t check who may read this right now. Nothing was changed.')).toBeVisible()
    expect(button('Reject')).toBeEnabled()
  })

  it('lets go once the server says that it was never made', async () => {
    const { approval, by } = setup()
    approval()
    by.set('groups.approvals.decide', refuse('timeout'))
    press('Allow Once')
    await screen.findByText(LOST)
    by.set('groups.approvals.decide', refuse('approval_void'))
    press('Allow Once')
    expect(await screen.findByText('Something changed, so this was not sent. Check it again.')).toBeVisible()
    expect(button('Reject')).toBeEnabled()
  })

  it('tells a retry this phone held back from one the server refused, though both say stale_revision', async () => {
    const { info, by } = setup()
    const view = info()
    fireEvent.click(await screen.findByRole('button', { name: /@Design/ }))
    fireEvent.click(screen.getByRole('switch', { name: /Kim/ }))
    by.set('groups.roles.save', refuse('timeout'))
    press('Save')
    await screen.findByText(LOST)
    // The list is out of date: nothing of this Group goes out.
    await view.again({ permissionsPending: new Set(['atlas']) })
    by.set('groups.roles.save', refuse('stale_revision'))
    press('Save')
    await settle()
    expect(screen.getByText(LOST)).toBeVisible()
    expect(screen.getByRole('switch', { name: /Kim/ })).toBeDisabled()
    await view.again()
    press('Save')
    expect(await screen.findByText(/Someone else changed this. Nothing was saved./)).toBeVisible()
    expect(screen.getByRole('switch', { name: /Kim/ })).toBeEnabled()
  })
})

describe('2: a lost change whose own button is gone', () => {
  const withAgreement = () => {
    const sample = setup()
    sample.bots.get('notes')!.agreements = [{ agreementId: 'g1', kind: 'joined_role', memberId: 'kim', roleId: 'design', abilityIds: ['free'] }]
    // Made, and the answer is lost.
    sample.by.set('groups.rights.agree', async input => { await sample.plain('groups.rights.agree', input); throw { code: 'timeout' } })
    return sample
  }
  const openNotes = async () => fireEvent.click(await screen.findByRole('button', { name: /^Notes/ }))

  it.each([false, true])('a yes can be finished once its question is gone (opened again: %s)', async reopened => {
    const { info, by, bots, sent } = withAgreement()
    const view = info()
    await openNotes()
    fireEvent.click(await screen.findByRole('button', { name: 'Yes' }))
    await screen.findByText(LOST)
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Yes' })).toBeNull())
    if (reopened) {
      view.unmount()
      info()
      await openNotes()
    }
    expect(await screen.findByRole('button', { name: /^Create events/ })).toBeDisabled()
    by.set('groups.rights.agree', () => structuredClone(bots.get('notes')))
    press('Try again')
    await waitFor(() => expect(button(/^Create events/)).toBeEnabled())
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
    const [first, again] = sent('groups.rights.agree')
    expect(again).toEqual(first)
  })

  it('offers no second button while the question is still there', async () => {
    const { info, by } = withAgreement()
    by.set('groups.rights.agree', refuse('timeout'))
    info()
    await openNotes()
    fireEvent.click(await screen.findByRole('button', { name: 'Yes' }))
    await screen.findByText(LOST)
    await settle()
    expect(button('Yes')).toBeEnabled()
    expect(button('No')).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
  })

  it('End now opens once a lost Today is finished', async () => {
    const { approval, by, sent, card } = setup()
    const today = { state: 'today' as const, until: Date.now() + 3.6e6 }
    const view = approval()
    by.set('groups.approvals.decide', refuse('timeout'))
    press('Allow for Today')
    await screen.findByText(LOST)
    view.becomes(today)
    expect(button('End now')).toBeDisabled()
    by.set('groups.approvals.decide', () => ({ ...card, ...today }))
    press('Try again')
    await waitFor(() => expect(button('End now')).toBeEnabled())
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
    const [first, again] = sent('groups.approvals.decide')
    expect(again).toEqual(first)
  })

  it.each<Partial<Card>>([{ state: 'sending' }, { state: 'void' }, { state: 'nothing', nothing: 'failed' }, { state: 'open', canToday: false }])('it can be finished on a card that is now %o', async over => {
    const { approval, by } = setup()
    const view = approval()
    by.set('groups.approvals.decide', refuse('timeout'))
    press('Allow for Today')
    await screen.findByText(LOST)
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
    view.becomes(over)
    expect(button('Try again')).toBeEnabled()
  })

  it('offers no retry of a first try that is still on its way', async () => {
    const { approval, by, card } = setup()
    const answer = held<Card>()
    by.set('groups.approvals.decide', () => answer.promise)
    const view = approval()
    press('Allow Once')
    view.becomes({ state: 'sending' })
    expect(screen.getByText('Sending…')).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
    await act(async () => answer.done({ ...card, state: 'sent' }))
  })
})

describe('4: rights that can no longer be read', () => {
  const editing = async () => {
    const sample = setup()
    const view = sample.info()
    fireEvent.click(await screen.findByRole('button', { name: /^Notes/ }))
    fireEvent.click(await screen.findByRole('button', { name: /^Create events/ }))
    fireEvent.click(screen.getByRole('switch', { name: 'Kim' }))
    return { ...sample, view }
  }

  it.each(['access_denied', 'cannot_check'])('go from the sheet with all that was being changed (%s)', async code => {
    const { view, by } = await editing()
    by.set('groups.rights.read', refuse(code))
    await view.again()
    expect(await screen.findByText('Could not load what this bot can do.')).toBeVisible()
    expect(screen.queryByRole('dialog', { name: 'Create events' })).toBeNull()
    expect(screen.queryByRole('region', { name: 'Who can use it' })).toBeNull()
    expect(screen.queryByRole('switch', { name: 'Kim' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
  })

  it('come back as they are now, without the change made before the refusal', async () => {
    const { view, by } = await editing()
    by.set('groups.rights.read', refuse('access_denied'))
    await view.again()
    by.delete('groups.rights.read')
    await view.again()
    expect(await screen.findByRole('button', { name: /^Create events/ })).toHaveTextContent('Only me')
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
  })

  it('stay with what is being written while they only can’t be asked for', async () => {
    const { view, by } = await editing()
    press('Done')
    by.set('groups.rights.read', refuse('timeout'))
    await view.again()
    expect(button(/^Create events/)).toHaveTextContent('Kim')
    expect(button('Save')).toBeEnabled()
  })
})

describe('5: a role and the version it was opened at', () => {
  const kimJoins = ({ roles }: ReturnType<typeof setup>) => { roles.roles[0]!.memberIds = ['jo', 'kim', 'sam']; roles.version = 5 }

  it('go together when the right to change it goes, and comes back', async () => {
    const sample = setup()
    const { info, roles, sent } = sample
    const view = info()
    fireEvent.click(await screen.findByRole('button', { name: /@Design/ }))
    roles.canEdit = false
    await view.again()
    expect(screen.queryByRole('dialog', { name: '@Design' })).toBeNull()
    kimJoins(sample)
    roles.canEdit = true
    await view.again()
    expect(await screen.findByRole('button', { name: /@Design/ })).toHaveTextContent('Kim')
    expect(screen.queryByRole('dialog', { name: '@Design' })).toBeNull()
    press(/@Design/)
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Studio' } })
    press('Save')
    await waitFor(() => expect(sent('groups.roles.save')).toEqual([expect.objectContaining({ expectedVersion: 5, name: 'Studio', memberIds: ['jo', 'kim', 'sam'] })]))
  })

  it('stay together in a save that is opened again and turns out never to have been made', async () => {
    const sample = setup()
    const { info, by, roles, sent } = sample
    const view = info()
    fireEvent.click(await screen.findByRole('button', { name: /@Design/ }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Studio' } })
    by.set('groups.roles.save', refuse('timeout'))
    press('Save')
    await screen.findByText(LOST)
    view.unmount()
    kimJoins(sample)
    by.delete('groups.roles.save')
    info()
    fireEvent.click(await screen.findByRole('button', { name: /@Design/ }))
    press('Save')
    expect(await screen.findByText(/Someone else changed this. Nothing was saved./)).toBeVisible()
    expect(button('Save')).toBeDisabled()
    const [first, again] = sent('groups.roles.save')
    expect(first).toMatchObject({ expectedVersion: 3 })
    expect(again).toEqual(first)
    expect(roles.roles[0]!.memberIds).toContain('kim')
  })
})

describe('6: answers that come the other way round', () => {
  type List = { cards: Card[]; agreements: [] }
  /** Two approval events under one and the same list of Groups, each with a read that is not answered yet. */
  async function twice() {
    const sample = setup()
    const { by, directory, card } = sample
    function Probe({ heard }: { heard: number }) {
      const { value } = useWaiting(directory({ approvalsHeard: heard }), false)
      return <output>{value ? value.cards.map(one => one.approvalId).join() || 'none' : 'loading'}</output>
    }
    const view = render(<Probe heard={0} />)
    await screen.findByText('none')
    const answers = [held<List>(), held<List>()] as const
    const queue = [...answers]
    by.set('groups.approvals.list', () => queue.shift()!.promise)
    for (const heard of [1, 2]) await act(async () => { view.rerender(<Probe heard={heard} />) })
    expect(queue).toEqual([])
    const [first, second] = answers
    return { first, second, one: { cards: [card], agreements: [] } as List, none: { cards: [], agreements: [] } as List }
  }

  it('a card that is gone does not come back, and nobody is told of it', async () => {
    const { first, second, one, none } = await twice()
    await act(async () => second.done(none))
    await act(async () => first.done(one))
    await settle()
    expect(screen.getByRole('status')).toHaveTextContent('none')
    expect(showToast).not.toHaveBeenCalled()
  })

  it('in order, each counts, and an older one does when the newer one fails', async () => {
    const { first, second, one } = await twice()
    await act(async () => second.fail({ code: 'timeout' }))
    await act(async () => first.done(one))
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('a1'))
    cleanup()
    const next = await twice()
    await act(async () => next.first.done(next.one))
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('a1'))
    await act(async () => next.second.done(next.none))
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('none'))
  })

  it('a change that began before a newer read shows no answer of its own: all is read again', async () => {
    const { directory } = setup()
    const now = directory()
    let kept = 'before'
    const { result } = renderHook(() => useRead(now, 'x', async () => kept, { keep: true }))
    await waitFor(() => expect(result.current.value).toBe('before'))
    const began = result.current.mark()
    kept = 'newer'
    await act(async () => { await result.current.again() })
    kept = 'newest'
    await act(async () => { result.current.accept(began, 'older') })
    await waitFor(() => expect(result.current.value).toBe('newest'))
    // Nothing newer since: its answer is what there is.
    await act(async () => { result.current.accept(result.current.mark(), 'changed') })
    expect(result.current.value).toBe('changed')
  })
})
