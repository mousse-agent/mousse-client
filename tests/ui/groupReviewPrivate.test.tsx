import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { forgetUnconfirmedSends } from '../../src/ui/groups/ChannelChat'
import { ChannelScreen } from '../../src/ui/groups/ChannelScreen'
import type { Changed, GroupPermissionMethod, GroupsSource, GroupSummary, Method, Request, Session } from '../../src/ui/groups/contract'
import { GroupsTree } from '../../src/ui/groups/GroupsTree'
import type { Features } from '../../src/ui/groups/permissionCalls'
import { dropDraft, leaveThrough } from '../../src/ui/groups/privateDraftSync'
import { RequestLine } from '../../src/ui/groups/RequestLine'
import { useGroups, type Directory } from '../../src/ui/groups/useGroups'
import { atlasChat } from './atlasChat'
import { atlasPermissions } from './atlasPermissions'
import { asked, atlasPrivate } from './atlasPrivate'
import { cutOff } from './whole'

// Each of these is a case an independent review found in private conversations.
beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }) })
afterEach(() => { cleanup(); forgetUnconfirmedSends(); vi.useRealTimers() })

const wait = (ms = 800) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
function held<T>() { let done!: (value: T) => void; let fail!: (reason: unknown) => void; const promise = new Promise<T>((resolve, reject) => { done = resolve; fail = reject }); return { promise, done, fail } }

function setup(...without: GroupPermissionMethod[]) {
  const sample = atlasPermissions(atlasPrivate(atlasChat({ readers: 'told' })))
  const { group, session, calls } = sample
  const plain = session.request
  const missing = new Set(without)
  /** Answers one method by hand from now on. */
  const by = new Map<Method, (input: never) => unknown>()
  session.request = (async (method: Method, input: never) => {
    if (method === 'groups.features') { const { methods } = await plain(method, input); return { methods: methods.filter(one => !missing.has(one)) } }
    const own = by.get(method)
    if (own) { calls.push({ method, input }); return own(input) }
    return plain(method, input)
  }) as Request
  let version = 1
  let heard: ((event: Changed) => void) | undefined
  const hear: Directory['hear'] = (_groupId, _channelId, tell) => { heard = tell; return () => {} }
  const element = () => <ChannelScreen directory={{
    session, sessionVersion: 1, signInCheck: 1, version, groups: [group as GroupSummary], status: 'ready',
    current: () => true, canWrite: () => true, refresh: () => {}, revalidate: async () => undefined, hear,
  } as Directory} summary={group} target={{ groupId: 'atlas', channelId: 'd' }} show={() => {}} reload={() => {}} />
  const sent = (method: Method) => calls.filter(call => call.method === method).map(call => call.input as Record<string, unknown>)
  return { ...sample, plain, by, missing, sent,
    /** The channel's chat reads its messages again, as when told of one. */
    tell: () => act(async () => { heard!(cutOff()) }),
    open: () => { const view = render(element()); return { again: () => act(async () => { version++; view.rerender(element()) }) } } }
}

/** The Groups of a sign-in with its live list. Returns what tells it of a change. */
function live(session: Session) {
  let change!: (event: Changed) => void
  const source: GroupsSource = { session: async () => session, listen: async changed => { change = changed; return () => {} } }
  function App() { const directory = useGroups(true, source); return directory ? <GroupsTree directory={directory} /> : null }
  render(<App />)
  return (event: Changed) => act(async () => change(event))
}

describe('3: the draft of a message that went', () => {
  const place = { groupId: 'atlas', channelId: 'd' }
  /** A sign-in whose requests answer as told. */
  function signedIn(profileId: string, answer: () => Promise<unknown>) {
    const request = vi.fn((_method: string, _input: unknown) => answer())
    return { request, session: { profileId, sessionId: `s-${profileId}`, writable: true, request: request as unknown as Request } satisfies Session }
  }
  const refuses = (code: string) => () => Promise.reject({ code })
  const takes = async () => ({ drafts: [] })

  it('goes from the server also when a newer list came before the message was confirmed', async () => {
    const { session, by, plain, drafts, sent } = setup()
    const change = live(session)
    fireEvent.click(await screen.findByRole('button', { name: 'Open #design' }, { timeout: 4000 }))
    fireEvent.click(await screen.findByRole('button', { name: 'Write privately' }))
    fireEvent.click(screen.getByRole('button', { name: 'Choose' }))
    fireEvent.click(screen.getByRole('switch', { name: /^Scout/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    await screen.findByText(/^Only you/)
    fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: 'A' } })
    await wait()
    expect(drafts.map(one => one.draft.text)).toEqual(['A'])
    const answer = held<void>()
    let starts = 0
    by.set('groups.private.start', async input => { starts++; const started = await plain('groups.private.start', input); await answer.promise; return started })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await wait(50)
    const lists = sent('groups.list').length
    await change({ groupId: 'atlas', reason: 'revision', revision: '7' })
    await waitFor(() => expect(sent('groups.list').length).toBeGreaterThan(lists))
    await wait(50)
    expect(drafts).toHaveLength(1)
    await act(async () => answer.done())
    await wait(50)
    expect(drafts).toEqual([])
    expect(starts).toBe(1)
  })

  it('waits for the next list when its own is out of date, and then goes once, as the same edit', async () => {
    const old = signedIn('jo', refuses('stale_revision')), next = signedIn('jo', takes), later = signedIn('jo', takes)
    leaveThrough(old.session)
    await dropDraft(old.session, place, 'slot', 'A')
    await wait(60_000)
    expect(old.request).toHaveBeenCalledTimes(1)
    leaveThrough(next.session)
    await wait(0)
    expect(next.request.mock.calls).toEqual(old.request.mock.calls)
    expect(next.request).toHaveBeenCalledWith('groups.private.drafts.save', expect.objectContaining({ ...place, replaces: 'A', draft: null }))
    leaveThrough(later.session)
    await wait(60_000)
    expect(later.request).not.toHaveBeenCalled()
  })

  it('goes through the list that came while it was being asked', async () => {
    const answer = held<unknown>()
    const old = signedIn('jo', () => answer.promise), next = signedIn('jo', takes)
    leaveThrough(old.session)
    const dropped = dropDraft(old.session, place, 'slot', 'A')
    await wait(0)
    leaveThrough(next.session)
    expect(next.request).not.toHaveBeenCalled()
    answer.fail({ code: 'stale_revision' })
    await dropped
    expect(next.request.mock.calls).toEqual(old.request.mock.calls)
  })

  it('is asked for again after lost answers, a few times by itself and then with the next list', async () => {
    const lost = signedIn('jo', refuses('timeout')), back = signedIn('jo', takes)
    await dropDraft(lost.session, place, 'slot', 'A')
    await wait(120_000)
    expect(lost.request).toHaveBeenCalledTimes(4)
    expect(new Set(lost.request.mock.calls.map(([, input]) => JSON.stringify(input))).size).toBe(1)
    leaveThrough(back.session)
    await wait(0)
    expect(back.request.mock.calls).toEqual(lost.request.mock.calls.slice(0, 1))
  })

  it.each(['not_found', 'not_available'])('is over once the service says it is not there (%s)', async code => {
    const first = signedIn('jo', refuses(code)), next = signedIn('jo', takes)
    await dropDraft(first.session, place, 'slot', 'A')
    leaveThrough(next.session)
    await wait(60_000)
    expect(first.request).toHaveBeenCalledTimes(1)
    expect(next.request).not.toHaveBeenCalled()
  })

  it('is never asked for by another person, and is forgotten with a sign-out', async () => {
    const jo = signedIn('jo', refuses('timeout')), sam = signedIn('sam', takes), again = signedIn('jo', takes)
    await dropDraft(jo.session, place, 'slot', 'A')
    leaveThrough(sam.session)
    await wait(0)
    expect(sam.request).not.toHaveBeenCalled()
    forgetUnconfirmedSends()
    leaveThrough(sam.session)
    leaveThrough(again.session)
    await wait(60_000)
    expect(jo.request).toHaveBeenCalledTimes(1)
    expect(sam.request).not.toHaveBeenCalled()
    expect(again.request).not.toHaveBeenCalled()
  })

  it('is not asked for again when its answer comes after a sign-out', async () => {
    const answer = held<unknown>()
    const jo = signedIn('jo', () => answer.promise)
    const dropped = dropDraft(jo.session, place, 'slot', 'A')
    await wait(0)
    forgetUnconfirmedSends()
    answer.fail({ code: 'timeout' })
    await dropped
    await wait(60_000)
    expect(jo.request).toHaveBeenCalledTimes(1)
  })
})

describe('7: the message a private conversation is about', () => {
  const QUESTION = 'Which poster should we use for Saturday?'
  const row = () => screen.findByRole('button', { name: /private repl/ })
  const conversation = async () => {
    const page = within(await screen.findByRole('dialog', { name: 'Private conversation' }))
    await page.findByText(/48 euros/)
    return page
  }
  /** Retention took everything up to d-7. */
  const retained = ({ by, plain }: ReturnType<typeof setup>) => by.set('groups.open', async input => {
    const page = await plain('groups.open', input)
    return { ...page, floor: '7', from: '8', messages: page.messages.filter(message => Number(message.sequence) > 7) }
  })

  it('is not quoted once the channel no longer has it, also after its branch was shown', async () => {
    const sample = setup()
    sample.open()
    await row()
    retained(sample)
    await sample.tell()
    await waitFor(() => expect(screen.queryByText(QUESTION)).toBeNull())
    // The conversation itself is still there, in the list.
    fireEvent.click(screen.getByRole('button', { name: /^Private conversations/ }))
    fireEvent.click(await screen.findByRole('button', { name: /48 euros/ }))
    await conversation()
    expect(screen.queryByText(QUESTION)).toBeNull()
  })

  it('goes from an open conversation too', async () => {
    const sample = setup()
    sample.open()
    fireEvent.click(await row())
    const page = await conversation()
    expect(await page.findByText(QUESTION)).toBeVisible()
    retained(sample)
    await sample.tell()
    await waitFor(() => expect(page.queryByText(QUESTION)).toBeNull())
    expect(page.getByText(/48 euros/)).toBeVisible()
  })

  it('is quoted as the channel has it now', async () => {
    const sample = setup()
    sample.open()
    await row()
    sample.by.set('groups.open', async input => {
      const page = await sample.plain('groups.open', input)
      return { ...page, messages: page.messages.map(message => message.messageId === 'd-7' ? { ...message, clock: '99', text: 'Which one?' } : message) }
    })
    await sample.tell()
    await screen.findByText('Which one?')
    fireEvent.click(await row())
    const page = await conversation()
    expect(await page.findByText('Which one?')).toBeVisible()
    expect(page.queryByText(QUESTION)).toBeNull()
  })
})

describe('8: where private conversations can’t be opened', () => {
  const ways = () => [...screen.queryAllByRole('button', { name: /private repl/ }), ...screen.queryAllByRole('button', { name: /^Private conversations/ }), ...screen.queryAllByRole('button', { name: 'Write privately' })]

  it('no way into one shows, though the Group would list them', async () => {
    const { open, requests, sent } = setup('groups.private.open')
    requests.push(asked({ messageId: 'd-5', notice: 'waiting_for_owner', owner: 'sam' }))
    open()
    expect(await screen.findByText('Waiting for Sam.')).toBeVisible()
    await wait()
    expect(ways()).toEqual([])
    expect(sent('groups.private.list')).toEqual([])
    expect(document.body.textContent).not.toMatch(/48 euros/)
  })

  it('all of them go when that ends, with the conversation that is open', async () => {
    const { open, missing } = setup()
    const { again } = open()
    fireEvent.click(await screen.findByRole('button', { name: /private repl/ }))
    await screen.findByRole('dialog', { name: 'Private conversation' })
    missing.add('groups.private.open')
    await again()
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Private conversation' })).toBeNull())
    expect(ways()).toEqual([])
    expect(screen.queryByText('Loading messages…')).toBeNull()
  })

  it('a request answered privately has Open only with a way there', () => {
    const { group, session } = setup()
    const features: Features = { known: true, has: () => true, had: () => true }
    const line = (open?: (id: string) => void) => <RequestLine request={asked({ notice: 'answered_privately', opens: 'p1' })} group={group}
      directory={{ session } as Directory} features={features} changed={() => {}} {...(open ? { open } : {})} />
    const view = render(line())
    expect(screen.getByText('Scout answered privately.')).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Open' })).toBeNull()
    const open = vi.fn()
    view.rerender(line(open))
    fireEvent.click(screen.getByRole('button', { name: 'Open' }))
    expect(open).toHaveBeenCalledWith('p1')
  })
})

it('a change to private conversations that names none only reads them again, and says nothing', async () => {
  const { session, sent } = setup()
  const change = live(session)
  fireEvent.click(await screen.findByRole('button', { name: 'Open #design' }, { timeout: 4000 }))
  await screen.findByRole('button', { name: /private repl/ })
  await wait()
  const before = document.body.textContent, lists = sent('groups.private.list').length
  await change({ groupId: 'atlas', reason: 'permissions', what: 'private' })
  await waitFor(() => expect(sent('groups.private.list').length).toBeGreaterThan(lists))
  await screen.findByRole('button', { name: /private repl/ })
  await wait()
  expect(document.body.textContent).toBe(before)
  expect(screen.queryAllByRole('alert')).toEqual([])
  expect(screen.queryByRole('dialog', { name: 'Private conversation' })).toBeNull()
})

describe('drafts, where the Group does not keep them', () => {
  const far = { id: 'far', draft: { locked: true as const, text: 'Theirs', mentions: [], memberIds: [], botIds: ['scout'], audienceVersion: 0 } }
  const words = () => document.body.innerHTML

  it('none is asked for, kept or spoken of', async () => {
    const { open, drafts, sent } = setup('groups.private.drafts.list', 'groups.private.drafts.save')
    drafts.push(far)
    open()
    fireEvent.click(await screen.findByRole('button', { name: 'Write privately' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: 'Mine' } })
    await wait()
    expect([...sent('groups.private.drafts.list'), ...sent('groups.private.drafts.save')]).toEqual([])
    expect(words()).not.toMatch(/another device|other devices|Theirs/)
  })

  it('one already shown goes when that ends', async () => {
    const { open, drafts, missing } = setup()
    const { again } = open()
    await screen.findByRole('button', { name: 'Write privately' })
    fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: 'Mine' } })
    drafts.push(far)
    await again()
    await screen.findByText('Theirs')
    missing.add('groups.private.drafts.list')
    await again()
    await waitFor(() => expect(words()).not.toMatch(/another device|Theirs/))
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('Mine')
  })
})
