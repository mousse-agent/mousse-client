/**
 * The card of a person or a bot of a Group, by the desktop's rules (mousse/tests/renderer/groupCard.test.ts), as the
 * phone's sheet.
 * What goes wrong silently: a finger that holds a chip opens a card and not its message's actions; Message locks the box
 * for somebody else too, or starts a second conversation beside the one there is; a card of somebody who left.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { LONG_PRESS_MS } from '../../src/ui/components/MessageSelection'
import { forgetUnconfirmedSends } from '../../src/ui/groups/ChannelChat'
import { ChannelScreen } from '../../src/ui/groups/ChannelScreen'
import type { GroupPermissionMethod, GroupSummary, Method, RightHolder } from '../../src/ui/groups/contract'
import { GroupSheet, type Target } from '../../src/ui/groups/GroupSheet'
import type { Directory } from '../../src/ui/groups/useGroups'
import { atlasChat } from './atlasChat'
import { atlasPermissions } from './atlasPermissions'
import { atlasPrivate } from './atlasPrivate'

afterEach(() => { cleanup(); forgetUnconfirmedSends(); vi.useRealTimers() })

/** #design as Jo reads it: Lee owns the Group, Scout is Sam's, Notes Jo's own. Sam names both bots in one message. */
function sampleOf(hold: (method: Method) => Promise<unknown> | undefined = () => undefined, without: GroupPermissionMethod[] = []) {
  const sample = atlasPermissions(atlasPrivate(atlasChat({ readers: 'told' })))
  // What a member is told of a bot they may use and not set: no holders.
  Object.assign(sample.bots.get('scout')!, { canEdit: false, abilities: [{ abilityId: 'answer', kind: 'answer', version: 1, to: [] }] })
  const all = sample.session.request
  sample.session.request = (async (method, input) => {
    await hold(method)
    const answer = await all(method, input)
    if (method === 'groups.features') return { methods: (answer as { methods: GroupPermissionMethod[] }).methods.filter(one => !without.includes(one)) }
    // Whoever left the Group is in none of its channels.
    if (method === 'groups.channels.info') {
      const { memberIds, botIds } = answer as { memberIds: string[]; botIds: string[] }
      return { ...answer as object, memberIds: memberIds.filter(id => sample.group.members.some(one => one.memberId === id)), botIds: botIds.filter(id => sample.group.bots.some(one => one.botId === id)) }
    }
    if (method === 'groups.open') {
      const said = (answer as { messages: { messageId: string; text: string; mentions?: string[] }[] }).messages.find(one => one.messageId === 'd-6')
      if (said) Object.assign(said, { text: '@Scout and @Notes, they look lovely.', mentions: ['scout', 'notes'] })
    }
    return answer
  }) as typeof all
  const directory = (): Directory => ({
    session: sample.session, sessionVersion: 1, signInCheck: 1, version: 1, groups: [sample.group as GroupSummary], status: 'ready',
    current: () => true, canWrite: () => true, refresh: () => {}, revalidate: async () => undefined,
  } as unknown as Directory)
  // As the phone's own client, which names a channel's readers with nothing asked first.
  sample.session.namesReaders = true
  return { ...sample, directory }
}
/** Only admins write in the channel, and Jo is none. */
function adminsOnly() {
  const sample = sampleOf(), all = sample.session.request
  sample.session.request = (async (method, input) => { const answer = await all(method, input); return method === 'groups.channels.info' ? { ...answer as object, adminsOnly: true } : answer }) as typeof all
  return sample
}
async function open(sample = sampleOf(), target: Partial<Target> = {}) {
  const element = () => <ChannelScreen directory={sample.directory()} summary={{ ...sample.group }} target={{ groupId: 'atlas', channelId: 'd', ...target }} show={() => {}} reload={() => {}} />
  const { rerender } = render(element())
  await screen.findByText(/they look lovely/)
  return { ...sample, again: () => act(async () => { rerender(element()) }) }
}
const row = () => screen.getByText(/they look lovely/).closest<HTMLElement>('[data-message-id]')!
const picture = () => row().querySelector<HTMLElement>('.mg-who[aria-hidden]')!
const name = (who = 'Sam') => within(row()).getByRole('button', { name: who })
const chip = (bot: string) => within(row()).getByRole('button', { name: new RegExp(`^@?\\s?${bot}$`) })
const card = () => screen.queryByRole('dialog', { name: /Sam|Lee|Kim|Jo|Scout|Notes/ })
/** What the card says, line by line, its buttons in brackets. */
const says = () => {
  const shown = card()
  if (!shown) return undefined
  const [who, about] = [shown.querySelector('.mg-profile__name')!.textContent, shown.querySelector('.mg-profile small')!.textContent]
  return [who, about, ...[...shown.querySelectorAll('.mg-profile__bots .mg-tag, .mg-profile__body > p')].map(one => one.textContent), ...[...shown.querySelectorAll('.mg-profile__body > button')].map(one => `[${one.textContent}]`)]
}
const press = (label: string) => fireEvent.click(within(card()!).getByText(label))
const box = () => screen.getByRole('textbox', { name: 'Message' })
const readers = () => document.querySelector('.mg-lock-bar [role="status"]')?.textContent

it('opens from the picture, the name and a chip, and closes with Escape', async () => {
  await open()
  await screen.findByRole('button', { name: 'Write privately' })
  for (const [what, said] of [[picture(), ['Sam', 'Member', '@Scout', '[Message]']], [name(), ['Sam', 'Member', '@Scout', '[Message]']], [chip('Scout'), ['Scout', 'Sam’s bot', 'You can use it', '[Agent settings]']]] as const) {
    fireEvent.click(what)
    await waitFor(() => expect(says()).toEqual(said))
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(card()).toBeNull())
  }
  // With a keyboard too; the picture beside the name is for a finger only.
  for (const key of ['Enter', ' ']) {
    fireEvent.keyDown(chip('Scout'), { key })
    expect(says()![0]).toBe('Scout')
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(card()).toBeNull())
  }
  expect([picture().tabIndex, chip('Scout').tabIndex]).toEqual([-1, 0])
})

it('leaves a hold, and a tap while messages are chosen, to the message', async () => {
  await open()
  /** What a finger's touch says: held long enough, or only a tap. */
  const touch = (target: Element, ms: number) => {
    vi.useFakeTimers()
    fireEvent.touchStart(target, { touches: [{ identifier: 0, clientX: 80, clientY: 80 }] })
    act(() => { vi.advanceTimersByTime(ms) })
    fireEvent.touchEnd(target, { touches: [], changedTouches: [{ identifier: 0 }] })
    fireEvent.click(target, { detail: 1 })
    vi.useRealTimers()
  }
  const hold = (target: Element) => touch(target, LONG_PRESS_MS + 10)
  for (const target of [picture(), name(), chip('Scout')]) {
    hold(target)
    expect(screen.getByRole('toolbar', { name: 'Message actions' })).toBeInTheDocument()
    expect(card()).toBeNull()
    fireEvent.pointerDown(document.querySelector('.mg-chat__timeline')!)
    fireEvent.click(document.querySelector('.mg-chat__timeline')!)
    await waitFor(() => expect(screen.queryByRole('toolbar', { name: 'Message actions' })).toBeNull())
  }
  hold(screen.getByText('I can print them on Friday, before noon.'))
  fireEvent.click(within(screen.getByRole('toolbar', { name: 'Message actions' })).getByRole('button', { name: 'More' }))
  fireEvent.click(screen.getByRole('button', { name: 'Select more' }))
  touch(chip('Scout'), 40)
  expect(within(screen.getByRole('toolbar', { name: 'Selected messages' })).getByText('2 selected')).toBeInTheDocument()
  expect(card()).toBeNull()
})

it('goes on from a person to a bot of theirs in the same place, with the focus in it', async () => {
  await open()
  fireEvent.click(name())
  // What was pressed is gone with the first card, and the focus with it.
  within(card()!).getByRole('button', { name: /Scout/ }).focus()
  press('Scout')
  await waitFor(() => expect(says()).toEqual(['Scout', 'Sam’s bot', 'You can use it', '[Agent settings]']))
  expect(screen.getAllByRole('dialog', { name: /Sam|Scout/ })).toHaveLength(1)
  expect(card()!.contains(document.activeElement)).toBe(true)
})

it('tells two with one name apart, and only them', async () => {
  const sample = sampleOf()
  sample.group.members.push({ memberId: 'sam2', name: 'Sam', role: 'member' })
  await open(sample)
  fireEvent.click(name())
  expect(says()![1]).toBe('Member · ID sam')
  press('Scout')
  expect(says()![1]).toBe('Sam’s bot')
})

it('has no card for somebody who left, and closes the one of somebody who leaves', async () => {
  const { group, again } = await open()
  fireEvent.click(name())
  expect(says()![0]).toBe('Sam')
  const { members, bots } = group
  group.members = members.filter(one => one.memberId !== 'sam')
  group.bots = bots.filter(one => one.botId !== 'scout')
  group.revision = '8'
  await again()
  await waitFor(() => expect(card()).toBeNull())
  await screen.findByText(/they look lovely/)
  // Nor can their picture and name be pressed, and their bot has no chip any more.
  expect([...row().querySelectorAll('.mg-who')].map(one => one.textContent)).toEqual(['@Notes'])
  // It does not come up by itself once they are back.
  Object.assign(group, { members, bots, revision: '9' })
  await again()
  await waitFor(() => expect(name()).toBeInTheDocument())
  expect(card()).toBeNull()
})

it('writes to a person behind the lock, for nobody but them', async () => {
  const { calls } = await open()
  await screen.findByRole('button', { name: 'Write privately' })
  fireEvent.click(name())
  await waitFor(() => expect(says()).toContain('[Message]'))
  press('Message')
  await waitFor(() => expect(readers()).toBe('Only you, Sam and Lee (Group owner) can read this.'))
  expect(document.activeElement).toBe(box())
  await waitFor(() => expect(card()).toBeNull())
  // Nothing was written yet: another person takes their place.
  const lee = screen.getByText('I can print them on Friday, before noon.').closest<HTMLElement>('[data-message-id]')!
  fireEvent.click(within(lee).getByRole('button', { name: 'Lee' }))
  press('Message')
  await waitFor(() => expect(readers()).toBe('Only you and Lee (Group owner) can read this.'))
  // With words for Lee in it, Lee stays, and the line names both.
  fireEvent.change(box(), { target: { value: 'Friday?' } })
  await waitFor(() => expect(card()).toBeNull())
  fireEvent.click(name())
  press('Message')
  await waitFor(() => expect(readers()).toBe('Only you, Lee (Group owner) and Sam can read this.'))
  expect(box()).toHaveValue('Friday?')
  expect(calls.filter(call => call.method === 'groups.send')).toEqual([])
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await screen.findByRole('dialog', { name: 'Private conversation' })
  expect(calls.filter(call => call.method === 'groups.private.start').map(call => call.input)).toEqual([expect.objectContaining({ text: 'Friday?', memberIds: ['lee', 'sam'], botIds: [] })])
})

it('goes to the private conversation that is there with that person alone, and waits until it is known whether there is one', async () => {
  let known!: () => void
  const wait = new Promise<void>(resolve => { known = resolve })
  const sample = sampleOf(method => (method === 'groups.private.list' ? wait : undefined))
  const talk = (id: string, under: string | undefined, bots: string[], people: string[]) => sample.add(id, under, bots, people, [{ memberId: 'jo', text: `Said in ${id}` }])
  talk('with a bot', undefined, ['scout'], ['sam'])
  talk('with Kim too', undefined, [], ['sam', 'kim'])
  talk('under a message', 'd-5', [], ['sam'])
  talk('just Sam', undefined, [], ['sam'])
  await open(sample)
  fireEvent.click(name())
  await act(async () => { await Promise.resolve() })
  expect(says()).toEqual(['Sam', 'Member', '@Scout'])
  await act(async () => known())
  await waitFor(() => expect(says()).toEqual(['Sam', 'Member', '@Scout', '[Message]']))
  press('Message')
  expect(await within(await screen.findByRole('dialog', { name: 'Private conversation' })).findByText('Said in just Sam')).toBeInTheDocument()
  // The channel's own box stays open to everyone.
  expect(document.querySelector('.mg-lock-bar')).toBeNull()
  // From in there, the card of somebody opens too.
  fireEvent.click(within(screen.getByText('Said in just Sam').closest<HTMLElement>('[data-message-id]')!).getByRole('button', { name: 'You' }))
  await waitFor(() => expect(says()).toEqual(['Jo', 'Member', '@Notes']))
  fireEvent.keyDown(document, { key: 'Escape' })
  // Somebody else who reads it too: on to a message for them, in the channel's box behind the lock.
  fireEvent.click(within(screen.getByRole('dialog', { name: 'Private conversation' })).getByRole('button', { name: /^Can read/ }))
  fireEvent.click(within(await screen.findByRole('dialog', { name: 'Who can read' })).getByRole('button', { name: /^Lee/ }))
  await waitFor(() => expect(says()).toContain('[Message]'))
  press('Message')
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Private conversation' })).toBeNull())
  await waitFor(() => expect(readers()).toBe('Only you and Lee (Group owner) can read this.'))
})

it('goes to the conversation with the Group’s owner alone, who reads all of them, and to no other', async () => {
  const sample = sampleOf()
  sample.add('with Kim', undefined, [], ['kim'], [{ memberId: 'jo', text: 'For Kim' }])
  await open(sample)
  const to = async (who: string) => {
    fireEvent.click(within(document.querySelector<HTMLElement>('.mg-messages')!).getAllByRole('button', { name: who })[0])
    await waitFor(() => expect(says()).toContain('[Message]'))
    press('Message')
  }
  await to('Lee')
  await waitFor(() => expect(readers()).toBe('Only you and Lee (Group owner) can read this.'))
  fireEvent.change(box(), { target: { value: 'Just us?' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  const back = async () => {
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Private conversation' })).getByRole('button', { name: 'Back' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Private conversation' })).toBeNull())
  }
  await back()
  await to('Lee')
  expect(await within(await screen.findByRole('dialog', { name: 'Private conversation' })).findByText('Just us?')).toBeInTheDocument()
  await back()
  await to('Sam')
  await waitFor(() => expect(readers()).toBe('Only you, Sam and Lee (Group owner) can read this.'))
})

it('has no Message where one can’t start a private conversation, nor for oneself', async () => {
  const no = async (sample: ReturnType<typeof sampleOf>) => {
    await open(sample)
    await waitFor(() => expect(sample.calls.some(call => call.method === 'groups.features')).toBe(true))
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
    fireEvent.click(name())
    expect(says()).toEqual(['Sam', 'Member', '@Scout'])
    cleanup()
  }
  await no(sampleOf(undefined, ['groups.private.start']))
  await no(sampleOf(undefined, ['groups.private.preview', 'groups.private.start', 'groups.private.list', 'groups.private.open', 'groups.private.send']))
  await no(adminsOnly())
  await open()
  await screen.findByRole('button', { name: 'Write privately' })
  fireEvent.click(within(screen.getByText('Both posters are in the shared folder.').closest<HTMLElement>('[data-message-id]')!).getByRole('button', { name: 'You' }))
  expect(says()).toEqual(['Jo', 'Member', '@Notes'])
})

it('names for the owner everyone who can use their bot, and opens its settings', async () => {
  const uses: [RightHolder[], string][] = [
    [[], 'Only you can use it'],
    [[{ kind: 'person', memberId: 'lee' }], 'You and Lee can use it'],
    [[{ kind: 'role', roleId: 'design' }, { kind: 'person', memberId: 'lee' }, { kind: 'person', memberId: 'left' }], 'You, Design and Lee can use it'],
    [[{ kind: 'role', roleId: 'design' }, ...['kim', 'lee', 'sam', 'jo'].map(memberId => ({ kind: 'person' as const, memberId }))], 'You, Design, Kim and 2 more can use it'],
    [[{ kind: 'person', memberId: 'lee' }, { kind: 'everyone' }], 'Everyone can use it'],
  ]
  for (const [to, words] of uses) {
    const sample = sampleOf()
    for (const one of sample.bots.get('notes')!.abilities) one.to = one.kind === 'answer' ? to : []
    await open(sample)
    fireEvent.click(chip('Notes'))
    await waitFor(() => expect(says()).toEqual(['Notes', 'Your bot', words, '[Agent settings]']))
    cleanup()
  }
  let read!: () => void
  const wait = new Promise<void>(resolve => { read = resolve })
  await open(sampleOf(method => (method === 'groups.rights.read' ? wait : undefined)))
  fireEvent.click(chip('Notes'))
  await waitFor(() => expect(says()).toEqual(['Notes', 'Your bot', 'Checking…', '[Agent settings]']))
  await act(async () => read())
  press('Agent settings')
  expect(await screen.findByRole('button', { name: 'What it did' })).toBeInTheDocument()
  expect(document.querySelector('.m-sheet:not([data-closing]) .mg-profile')).toBeNull()
})

it('says of a bot of the Group that nobody can use it, and to somebody else only whether they can', async () => {
  const sample = sampleOf()
  sample.bots.get('scout')!.abilities = []
  await open(sample)
  fireEvent.click(chip('Scout'))
  await waitFor(() => expect(says()).toEqual(['Scout', 'Sam’s bot', 'You can’t use it yet', '[Agent settings]']))
  cleanup()
  // An answer from when this person was an admin says who may use it. They are not told that any more.
  const before = sampleOf()
  Object.assign(before.bots.get('scout')!, { canEdit: true, abilities: [{ ...before.bots.get('scout')!.abilities[0]!, to: [{ kind: 'person', memberId: 'lee' }] }] })
  await open(before)
  fireEvent.click(chip('Scout'))
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
  expect(says()).toEqual(['Scout', 'Sam’s bot', 'Checking…', '[Agent settings]'])
  cleanup()
  // To those who set it: nobody holds it, nothing was ever set, and an ability that is stopped gives nobody anything.
  for (const over of [{ to: [] }, { to: [{ kind: 'everyone' }], paused: true }, undefined]) {
    const office = sampleOf(), { abilities: [answer] } = office.bots.get('scout')!
    office.group.role = office.group.members.find(one => one.memberId === 'jo')!.role = 'admin'
    Object.assign(office.bots.get('scout')!, { canEdit: true, set: !!over, abilities: [{ ...answer!, to: [{ kind: 'everyone' }], ...over }] })
    await open(office)
    fireEvent.click(chip('Scout'))
    await waitFor(() => expect(says()).toEqual(['Scout', 'Sam’s bot', 'Nobody can use it yet', '[Agent settings]']))
    cleanup()
  }
})

it('says of a bot that is off, or whose rights can’t be read, only whose it is', async () => {
  const off = sampleOf()
  off.group.bots.find(one => one.botId === 'notes')!.inactive = true
  await open(off)
  fireEvent.click(chip('Notes'))
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
  expect(says()).toEqual(['Notes', 'Your bot · Inactive'])
  cleanup()
  await open(sampleOf(method => (method === 'groups.rights.read' ? Promise.reject({ code: 'not_available' }) : undefined)))
  fireEvent.click(chip('Scout'))
  await waitFor(() => expect(says()).toEqual(['Scout', 'Sam’s bot', '[Agent settings]']))
})

it('opens from the list of who can read, in its place', async () => {
  // In the channel's info, where who can read it is said.
  const sample = sampleOf()
  render(<GroupSheet directory={sample.directory()} summary={sample.group} target={{ groupId: 'atlas', channelId: 'd' }} show={vi.fn()} reload={vi.fn()} create={vi.fn()} />)
  fireEvent.click(await screen.findByRole('button', { name: /^Can read/ }))
  fireEvent.click(within(await screen.findByRole('dialog', { name: 'Who can read' })).getByRole('button', { name: /^Kim/ }))
  await waitFor(() => expect(says()).toEqual(['Kim', 'Member', '[Message]']))
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Who can read' })).toBeNull())
})

it('opens from the lists of a channel and a Group, and Message from the channel’s goes to its chat', async () => {
  const show = vi.fn()
  let calls: ReturnType<typeof sampleOf>['calls'] = []
  const sheet = (channelId?: string, sample = sampleOf()) => {
    calls = sample.calls
    render(<GroupSheet directory={sample.directory()} summary={sample.group} target={{ groupId: 'atlas', channelId }} show={show} reload={vi.fn()} create={vi.fn()} />)
  }
  const pressed = async (who: RegExp) => {
    fireEvent.click(await screen.findByRole('button', { name: who }))
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
    const said = says()
    cleanup()
    return said
  }
  sheet('d')
  const sam = await screen.findByRole('button', { name: /^Sam/ })
  // What works in the Group is asked with the first card only: the phone asks one thing at a time.
  expect(calls.filter(call => call.method === 'groups.features')).toEqual([])
  fireEvent.click(sam)
  await waitFor(() => expect(says()).toEqual(['Sam', 'Member', '@Scout', '[Message]']))
  press('Message')
  expect(show).toHaveBeenCalledWith({ groupId: 'atlas', channelId: 'd', person: 'sam' })
  cleanup()
  // Nor from there where one can't start a private conversation, nor for oneself.
  sheet('d', sampleOf(undefined, ['groups.private.start']))
  expect(await pressed(/^Sam/)).toEqual(['Sam', 'Member', '@Scout'])
  sheet('d', adminsOnly())
  expect(await pressed(/^Sam/)).toEqual(['Sam', 'Member', '@Scout'])
  sheet('d')
  expect(await pressed(/^Jo/)).toEqual(['Jo', 'Member', '@Notes'])
  // A Group is no place to write in: its list has the card without it.
  sheet()
  expect(await pressed(/^Sam/)).toEqual(['Sam', 'Member', '@Scout'])
  // In the chat it goes on by itself, once: a lock the person opened stays open.
  const { again } = await open(sampleOf(), { person: 'sam' })
  await waitFor(() => expect(readers()).toBe('Only you, Sam and Lee (Group owner) can read this.'))
  fireEvent.click(screen.getByRole('button', { name: 'Write privately' }))
  await again()
  expect(readers()).toBeUndefined()
})
