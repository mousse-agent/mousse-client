import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { forgetUnconfirmedSends } from '../../src/ui/groups/ChannelChat'
import { ChannelScreen } from '../../src/ui/groups/ChannelScreen'
import type { GroupSummary, Input, Method, PrivateConversation } from '../../src/ui/groups/contract'
import { checkedAnswer } from '../../src/ui/groups/permissionAnswers'
import type { Directory } from '../../src/ui/groups/useGroups'
import { atlasChat } from './atlasChat'
import { asked, atlasPrivate } from './atlasPrivate'

afterEach(() => { cleanup(); forgetUnconfirmedSends() })

function setup() {
  const sample = atlasPrivate(atlasChat({ readers: 'told' }))
  const { session, group, request } = sample
  /** What the Group says of each conversation, over what the sample would. */
  const says = new Map<string, Partial<PrivateConversation>>()
  const list = { answer: undefined as undefined | (() => Promise<unknown>) }
  session.request = (async (method: Method, input: Input<Method>) => {
    if (method !== 'groups.private.list') return request(method, input as never)
    if (list.answer) return list.answer()
    const { conversations } = await request('groups.private.list', input as Input<'groups.private.list'>)
    return { conversations: conversations.map(one => ({ ...one, ...says.get(one.conversationId) })) }
  }) as typeof request
  let version = 1
  const directory = (more: object = {}): Directory => ({
    session, sessionVersion: 1, signInCheck: 1, version, groups: [group as GroupSummary], status: 'ready',
    current: () => true, canWrite: () => true, refresh: () => {}, revalidate: async () => undefined, ...more,
  } as Directory)
  const element = (more?: object) => <ChannelScreen directory={directory(more)} summary={group} target={{ groupId: 'atlas', channelId: 'd' }} show={() => {}} reload={() => {}} />
  return { ...sample, says, list, open: () => { const view = render(element()); return { update: (more?: object, bump = !more) => act(async () => { if (bump) version++; view.rerender(element(more)) }) } } }
}
const row = () => screen.findByRole('button', { name: /private repl/ })
const faces = async () => [...(await row()).querySelectorAll('.mg-branch__face')].map(face => face.textContent)

describe('the way to a private conversation, under its message', () => {
  it('has who replied, how many, a drawn lock and Open, in one button right under the words', async () => {
    setup().open()
    const link = await row()
    expect(link).toHaveAccessibleName('2 private replies, 1 unread. Open')
    expect(link.textContent).toBe('JS2 repliesOpen')
    expect(link.querySelectorAll('svg')).toHaveLength(2)
    const message = link.closest('li')!
    expect(message).toHaveAttribute('data-message-id', 'd-7')
    expect(message.querySelector('.mg-msg__text')!.nextElementSibling).toBe(link)
    fireEvent.click(link)
    const page = within(await screen.findByRole('dialog', { name: 'Private conversation' }))
    // The question it is about is on top, and is no reply.
    expect(await page.findByText('Which poster should we use for Saturday?')).toBeVisible()
    expect(page.getAllByRole('listitem').filter(item => item.hasAttribute('data-message-id'))).toHaveLength(2)
  })

  it('takes the number as the Group gives it, never from what is loaded', async () => {
    const { says, open } = setup()
    says.set('p1', { count: 1, unread: 0, repliers: [{ memberId: 'sam', botId: 'scout' }] })
    const { update } = open()
    expect((await row()).textContent).toBe('S1 replyOpen')
    // Many pages, of which this phone has read none or one.
    says.set('p1', { count: 1234, unread: 0 })
    await update()
    await waitFor(async () => expect((await row()).textContent).toContain(`${(1234).toLocaleString()} replies`))
    fireEvent.click(await row())
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Private conversation' })).getByRole('button', { name: 'Back' }))
    await waitFor(async () => expect((await row()).textContent).toContain(`${(1234).toLocaleString()} replies`))
  })

  it('shows each author once, a bot as itself and not its owner, and counts those it has no room for', async () => {
    const { says, open } = setup()
    // Sam, and Sam's bot, are two. Somebody who left has the usual initial.
    says.set('p1', { count: 9, repliers: [{ memberId: 'sam', botId: 'scout' }, { memberId: 'sam' }, { memberId: 'gone' }, { memberId: 'jo' }] })
    const { update } = open()
    expect(await faces()).toEqual(['S', 'S', 'F', 'J'])
    says.set('p1', { count: 9, repliers: [{ memberId: 'sam', botId: 'scout' }, { memberId: 'sam' }, { memberId: 'jo' }, { memberId: 'lee' }, { memberId: 'kim' }] })
    await update()
    await waitFor(async () => expect(await faces()).toEqual(['S', 'S', 'J', '+2']))
  })

  it.each([undefined, []])('says nothing of the replies where the Group does not say who replied (%j), and the list still leads there', async repliers => {
    const { says, open } = setup()
    const { update } = open()
    await row()
    says.set('p1', { repliers })
    await update()
    await waitFor(() => expect(screen.queryByRole('button', { name: /private repl/ })).toBeNull())
    expect(document.querySelector('.mg-branch')).toBeNull()
    expect(document.body.textContent).not.toMatch(/\d repl(y|ies)/)
    fireEvent.click(screen.getByRole('button', { name: /^Private conversations/ }))
    fireEvent.click(await screen.findByRole('button', { name: /48 euros/ }))
    expect(await screen.findByRole('dialog', { name: 'Private conversation' })).toBeVisible()
  })

  it('has one for each conversation, and none for one without replies', async () => {
    const { add, says, open } = setup()
    add('p2', 'd-7', ['notes'], [], [{ memberId: 'jo', text: 'And the paper?' }])
    add('p3', 'd-7', ['notes'], [], [])
    says.set('p3', { count: 0 })
    open()
    await row().catch(() => {})
    expect((await screen.findAllByRole('button', { name: /private repl/ })).map(one => one.textContent)).toEqual(['JS2 repliesOpen', 'J1 replyOpen'])
  })
})

describe('only while the Group confirms it', () => {
  it('shows nothing before the first answer, even for an answer known to be private', async () => {
    const { list, requests, open } = setup()
    requests.push(asked({ messageId: 'd-7', notice: 'answered_privately', opens: 'p1' }), asked({ messageId: 'd-5', notice: 'waiting_for_owner', owner: 'sam', can: ['cancel'] }))
    let answer!: (value: unknown) => void
    list.answer = () => new Promise(resolve => { answer = resolve })
    open()
    expect(await screen.findByText('Waiting for Sam.')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeVisible()
    expect(screen.queryByText(/answered privately|repl(y|ies)Open/)).toBeNull()
    expect(screen.queryByRole('button', { name: /private repl/ })).toBeNull()
    await act(async () => answer({ conversations: [] }))
    expect(screen.queryByRole('button', { name: /private repl/ })).toBeNull()
  })

  it('goes at once when something changed, when it cannot be read again and when access ends', async () => {
    const { list, conversations, open } = setup()
    const { update } = open()
    await row()
    for (const away of [{ permissionsPending: new Set(['atlas']) }, { status: 'failed' }]) {
      await update(away)
      expect(screen.queryByRole('button', { name: /private repl/ })).toBeNull()
      await update({})
      await row()
    }
    list.answer = () => Promise.reject({ code: 'timeout' })
    await update()
    await waitFor(() => expect(screen.queryByRole('button', { name: /private repl/ })).toBeNull())
    list.answer = undefined
    await update()
    await row()
    conversations.delete('p1')
    await update()
    await waitFor(() => expect(screen.queryByRole('button', { name: /private repl/ })).toBeNull())
    expect(document.body.textContent).not.toMatch(/48 euros/)
  })

  it('stays while the list is read again with nothing changed, as on the desktop', async () => {
    const { list, request, open } = setup()
    const { update } = open()
    await row()
    const plain = await request('groups.private.list', { groupId: 'atlas', channelId: 'd' })
    let answer!: (value: unknown) => void
    let asked = 0
    list.answer = () => { asked++; return new Promise(resolve => { answer = resolve }) }
    // A new list of Groups, as after a message was read: the list is read again, slowly.
    await update()
    await waitFor(() => expect(asked).toBe(1))
    expect(screen.getByRole('button', { name: /private repl/ })).toBeVisible()
    await act(async () => answer(plain))
    expect(screen.getByRole('button', { name: /private repl/ })).toBeVisible()
  })

  it('goes at once on a change, also when the list that catches up comes in the same moment, until a list read since', async () => {
    const { list, request, open } = setup()
    const { update } = open()
    await row()
    const plain = await request('groups.private.list', { groupId: 'atlas', channelId: 'd' })
    const late: ((value: unknown) => void)[] = []
    list.answer = () => new Promise(resolve => { late.push(resolve) })
    // Read again with nothing changed, slowly. Then a change and the list that caught up with it, in one render: no
    // render ever sees the Group pending.
    await update()
    await waitFor(() => expect(late).toHaveLength(1))
    await update({ changesHeard: { atlas: 1 } }, true)
    expect(screen.queryByRole('button', { name: /private repl/ })).toBeNull()
    await waitFor(() => expect(late).toHaveLength(2))
    // The answer asked for before the change counts for nothing; the one since says the conversation is not theirs.
    await act(async () => late[0]!(plain))
    expect(screen.queryByRole('button', { name: /private repl/ })).toBeNull()
    await act(async () => late[1]!({ conversations: [] }))
    expect(screen.queryByRole('button', { name: /private repl/ })).toBeNull()
    // Given back, it shows again once a list says so.
    await update({ changesHeard: { atlas: 1 } }, true)
    await waitFor(() => expect(late).toHaveLength(3))
    await act(async () => late[2]!(plain))
    expect(await row()).toBeVisible()
  })

  it('takes no late answer over a newer one', async () => {
    const { list, request, open } = setup()
    const late: ((value: unknown) => void)[] = []
    const plain = await request('groups.private.list', { groupId: 'atlas', channelId: 'd' })
    list.answer = () => new Promise(resolve => { late.push(resolve) })
    const { update } = open()
    await waitFor(() => expect(late).toHaveLength(1))
    await update()
    await waitFor(() => expect(late).toHaveLength(2))
    await act(async () => late[1]!({ conversations: [] }))
    await act(async () => late[0]!(plain))
    expect(screen.queryByRole('button', { name: /private repl/ })).toBeNull()
  })
})

it('takes no list that names an author twice, or more authors than replies', async () => {
  const { request } = setup()
  const place = { groupId: 'atlas', channelId: 'd' }
  const good = await request('groups.private.list', place)
  const with_ = (change: object) => ({ conversations: [{ ...good.conversations[0], ...change }] })
  expect(() => checkedAnswer('groups.private.list', place, good)).not.toThrow()
  expect(() => checkedAnswer('groups.private.list', place, with_({ repliers: [{ memberId: 'sam' }, { memberId: 'sam', botId: 'scout' }] }))).not.toThrow()
  for (const bad of [{ repliers: [{ memberId: 'jo' }, { memberId: 'jo' }] }, { repliers: [{ memberId: 'sam', botId: 'scout' }, { memberId: 'kim', botId: 'scout' }] }, { count: 1 }, { repliers: [{ botId: 'scout' }] }, { count: 1.5 }])
    expect(() => checkedAnswer('groups.private.list', place, with_(bad))).toThrow()
})
