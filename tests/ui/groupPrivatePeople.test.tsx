import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { forgetUnconfirmedSends } from '../../src/ui/groups/ChannelChat'
import { ChannelScreen } from '../../src/ui/groups/ChannelScreen'
import type { GroupPermissionMethod, GroupSummary, Method, Request } from '../../src/ui/groups/contract'
import type { Directory } from '../../src/ui/groups/useGroups'
import { atlasChat } from './atlasChat'
import { atlasPermissions } from './atlasPermissions'
import { atlasPrivate } from './atlasPrivate'

beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }) })
afterEach(() => { cleanup(); forgetUnconfirmedSends(); vi.useRealTimers() })

const wait = (ms = 800) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const DRAFTS: GroupPermissionMethod[] = ['groups.private.drafts.list', 'groups.private.drafts.save']

/** #design has Jo (this person), Sam and Lee. Kim is in the Group, not in the channel. Drafts are not offered, as today. */
function setup(...without: GroupPermissionMethod[]) {
  const sample = atlasPermissions(atlasPrivate(atlasChat({ readers: 'told' })))
  const { group, session, roles } = sample
  roles.roles = [
    { roleId: 'r-design', name: 'Design', memberIds: ['jo', 'sam', 'kim'] }, { roleId: 'r-print', name: 'Print', memberIds: ['sam', 'lee'] },
    { roleId: 'r-far', name: 'Far away', memberIds: ['kim'] }, { roleId: 'r-me', name: 'Only me', memberIds: ['jo'] },
  ]
  const plain = session.request
  const missing = new Set([...DRAFTS, ...without])
  /** Answers one method by hand from now on. */
  const by = new Map<Method, (input: never) => unknown>()
  const asked: { method: Method; input: unknown }[] = []
  session.request = (async (method: Method, input: never) => {
    if (method === 'groups.features') { const { methods } = await plain(method, input); return { methods: methods.filter(one => !missing.has(one)) } }
    asked.push({ method, input })
    const own = by.get(method)
    return own ? own(input) : plain(method, input)
  }) as Request
  let version = 1, accessHeard = new Map<string, number>()
  const element = () => <ChannelScreen directory={{
    session, sessionVersion: 1, signInCheck: 1, version, accessHeard, groups: [group as GroupSummary], status: 'ready',
    current: () => true, canWrite: () => true, refresh: () => {}, revalidate: async () => undefined,
  } as Directory} summary={group} target={{ groupId: 'atlas', channelId: 'd' }} show={() => {}} reload={() => {}} />
  return {
    ...sample, plain, by, asked, missing,
    sent: (method: Method) => asked.filter(call => call.method === method).map(call => call.input as Record<string, unknown>),
    open: () => { const view = render(element()); return { unmount: view.unmount, again: async () => { await act(async () => { version++; view.rerender(element()) }); await wait(50) },
      /** Its live watch stopped or is back: the app hears it as a word that may take access away. */
      watched: async () => { await act(async () => { version++; accessHeard = new Map([['atlas', version]]); view.rerender(element()) }); await wait(50) } } },
  }
}
const refuse = (code: string) => () => Promise.reject({ code })
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))
const one = (name: string | RegExp) => screen.getByRole('switch', { name })
const tap = (name: string | RegExp) => fireEvent.click(one(name))
const on = (name: string | RegExp) => one(name).getAttribute('aria-checked') === 'true'
const roleNames = () => { const list = screen.queryByRole('region', { name: 'Roles' }); return list ? within(list).getAllByRole('switch').map(row => row.getAttribute('aria-label')) : [] }
const SAM = /^Sam · /, LEE = /^Lee · /, KIM = /^Kim · /, DESIGN = /^Design · /, PRINT = /^Print · /
const box = () => screen.getByRole('textbox', { name: 'Message' })
const write = (text: string) => fireEvent.change(box(), { target: { value: text } })
async function choose() {
  fireEvent.click(await screen.findByRole('button', { name: 'Write privately' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Choose' }))
}
const roles = () => screen.findByRole('region', { name: 'Roles' })

describe('a role among whom to ask privately', () => {
  it('shows only with somebody it can add here, by name', async () => {
    setup().open()
    await choose()
    await roles()
    expect(roleNames()).toEqual(['Design · Sam', 'Print · Sam, Lee'])
    expect(screen.queryByRole('switch', { name: KIM })).toBeNull()
  })

  it('puts in its people, and leaves those chosen by name and those of another role when it is taken off', async () => {
    const { open, sent } = setup()
    open()
    await choose()
    await roles()
    tap(LEE)
    tap(DESIGN)
    tap(PRINT)
    expect([on(DESIGN), on(PRINT), on(SAM), on(LEE)]).toEqual([true, true, true, true])
    // Sam is still of Design, and Lee was chosen by name.
    tap(PRINT)
    expect([on(DESIGN), on(PRINT), on(SAM), on(LEE)]).toEqual([true, false, true, true])
    tap(DESIGN)
    expect([on(DESIGN), on(SAM), on(LEE)]).toEqual([false, false, true])
    tap(DESIGN)
    press('Done')
    await screen.findByText(/^Only you/)
    write('For the two of you')
    press('Send')
    await waitFor(() => expect(sent('groups.private.start')).toHaveLength(1))
    // Names only.
    expect(sent('groups.private.start')[0]).toMatchObject({ memberIds: ['lee', 'sam'], botIds: [] })
    expect(JSON.stringify([...sent('groups.private.start'), ...sent('groups.private.preview')])).not.toMatch(/r-design|r-print|role/i)
    expect(sent('groups.send')).toEqual([])
  })

  it('is no longer itself without one of its people: the others stay, by name', async () => {
    setup().open()
    await choose()
    await roles()
    tap(PRINT)
    tap(SAM)
    expect([on(PRINT), on(SAM), on(LEE)]).toEqual([false, false, true])
    tap(PRINT)
    tap(PRINT)
    expect([on(SAM), on(LEE)]).toEqual([false, true])
  })

  it('does not bring in who joins it later', async () => {
    const sample = setup()
    const { again } = sample.open()
    await choose()
    await roles()
    tap(DESIGN)
    press('Done')
    await screen.findByText(/^Only you/)
    sample.roles.roles[0]!.memberIds.push('lee')
    await again()
    await screen.findByText(/^Only you/)
    write('For Sam')
    press('Send')
    await waitFor(() => expect(sample.sent('groups.private.start')).toHaveLength(1))
    expect(sample.sent('groups.private.start')[0]).toMatchObject({ memberIds: ['sam'] })
  })

  it('that changes while the sheet is open is off, and those it put in stay', async () => {
    const sample = setup()
    const { again } = sample.open()
    await choose()
    await roles()
    tap(DESIGN)
    sample.roles.roles[0]!.memberIds.push('lee')
    await again()
    await waitFor(() => expect(roleNames()).toContain('Design · Sam, Lee'))
    expect([on(DESIGN), on(SAM), on(LEE)]).toEqual([false, true, false])
    // Sam is there by name now: Print taken off again does not take Sam along.
    tap(PRINT)
    tap(PRINT)
    expect([on(SAM), on(LEE)]).toEqual([true, false])
  })

  it('that goes while the sheet is open leaves its people', async () => {
    const sample = setup()
    const { again } = sample.open()
    await choose()
    await roles()
    tap(DESIGN)
    sample.roles.roles.shift()
    await again()
    await waitFor(() => expect(roleNames()).toEqual(['Print · Sam, Lee']))
    expect(on(SAM)).toBe(true)
  })

  it('puts nobody in from a list that is being read again', async () => {
    const sample = setup()
    const { again } = sample.open()
    await choose()
    await roles()
    let answer!: (value: unknown) => void
    sample.by.set('groups.roles.list', () => new Promise(resolve => { answer = resolve }))
    await again()
    expect(one(DESIGN)).toBeDisabled()
    expect(one(SAM)).toBeEnabled()
    await act(async () => answer({ ...sample.roles, roles: [{ roleId: 'r-design', name: 'Design', memberIds: ['lee'] }] }))
    expect(roleNames()).toEqual(['Design · Lee'])
    expect(one(DESIGN)).toBeEnabled()
  })

  it.each(['timeout', 'cannot_check', 'access_denied'])('goes when roles cannot be read (%s), the people stay, and it comes back', async code => {
    const sample = setup()
    const { again } = sample.open()
    await choose()
    await roles()
    tap(DESIGN)
    sample.by.set('groups.roles.list', refuse(code))
    await again()
    await waitFor(() => expect(roleNames()).toEqual([]))
    expect(on(SAM)).toBe(true)
    tap(LEE)
    expect(on(LEE)).toBe(true)
    sample.by.delete('groups.roles.list')
    await again()
    await roles()
    expect([on(SAM), on(LEE)]).toEqual([true, true])
  })

  it('is not asked for where it is not offered, and goes once it no longer is', async () => {
    const off = setup('groups.roles.list')
    off.open()
    await choose()
    await wait()
    expect(roleNames()).toEqual([])
    expect(off.sent('groups.roles.list')).toEqual([])
    tap(SAM)
    expect(on(SAM)).toBe(true)
    cleanup()
    forgetUnconfirmedSends()
    const sample = setup()
    const { again } = sample.open()
    await choose()
    await roles()
    tap(DESIGN)
    sample.missing.add('groups.roles.list')
    await again()
    await waitFor(() => expect(roleNames()).toEqual([]))
    expect(on(SAM)).toBe(true)
  })

  it('somebody who left the Group is asked no more', async () => {
    const sample = setup()
    const { again } = sample.open()
    await choose()
    await roles()
    tap(LEE)
    sample.group.members = sample.group.members.filter(member => member.memberId !== 'lee')
    sample.by.set('groups.channels.info', async input => { const channel = await sample.plain('groups.channels.info', input); return { ...channel, memberIds: channel.memberIds.filter(id => id !== 'lee') } })
    await again()
    await waitFor(() => expect(screen.queryByRole('switch', { name: LEE })).toBeNull())
    expect(roleNames()).toEqual(['Design · Sam', 'Print · Sam'])
    press('Done')
    expect(await screen.findByText('Choose a bot or a person.')).toBeVisible()
  })
})

describe('a role among whom to add', () => {
  /** A conversation of Jo and Notes, which Lee reads as the Group's owner. Kim is in the channel too. */
  async function add(sample = setup()) {
    sample.conversations.clear()
    sample.add('p2', 'd-7', ['notes'], [], [{ memberId: 'jo', text: 'And the paper?' }])
    sample.by.set('groups.channels.info', async input => { const channel = await sample.plain('groups.channels.info', input); return { ...channel, memberIds: [...channel.memberIds, 'kim'] } })
    const view = sample.open()
    fireEvent.click(await screen.findByRole('button', { name: /private repl/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Add people' }))
    await roles()
    return { ...sample, ...view }
  }

  it('shows without those who are in, and adds the others by name', async () => {
    const { sent } = await add()
    expect(roleNames()).toEqual(['Design · Sam, Kim', 'Print · Sam', 'Far away · Kim'])
    tap(DESIGN)
    tap(PRINT)
    tap(DESIGN)
    expect([on(SAM), on(KIM)]).toEqual([true, false])
    await screen.findByText(/will read this from now on/)
    press('Add')
    await waitFor(() => expect(sent('groups.private.people')).toHaveLength(1))
    expect(sent('groups.private.people')[0]).toMatchObject({ conversationId: 'p2', memberIds: ['sam'], botIds: [], audienceVersion: 1 })
    expect(JSON.stringify(sent('groups.private.people'))).not.toMatch(/r-print|role/i)
  })

  it('keeps who was chosen while the readers are read again, and adds nobody until they are known', async () => {
    const { again, by } = await add()
    tap(DESIGN)
    await screen.findByText(/will read this from now on/)
    by.set('groups.audience', refuse('timeout'))
    await again()
    expect([on(SAM), on(KIM)]).toEqual([true, true])
    expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled()
    by.delete('groups.audience')
    await again()
    expect(on(SAM)).toBe(true)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add' })).toBeEnabled())
  })

  it('leaves its people when it goes, and lets go of one who left the channel', async () => {
    const { again, by, plain, roles: list, sent } = await add()
    tap(DESIGN)
    list.roles = []
    by.set('groups.channels.info', input => plain('groups.channels.info', input))
    await again()
    await waitFor(() => expect(roleNames()).toEqual([]))
    expect(screen.queryByRole('switch', { name: KIM })).toBeNull()
    expect(on(SAM)).toBe(true)
    await screen.findByText(/will read this from now on/)
    press('Add')
    await waitFor(() => expect(sent('groups.private.people')).toHaveLength(1))
    expect(sent('groups.private.people')[0]).toMatchObject({ memberIds: ['sam'] })
  })
})

describe('while it can’t be checked who may read', () => {
  const NOT_SENT = 'This was not sent.', MAYBE = 'This may not have been sent.'
  async function writeToSam(sample: ReturnType<typeof setup>) {
    const view = sample.open()
    await choose()
    tap(SAM)
    press('Done')
    await screen.findByText(/^Only you/)
    write('For Sam alone')
    return view
  }

  it('a message refused for want of the live watch was not sent, and goes again as the same one', async () => {
    const sample = setup()
    await writeToSam(sample)
    sample.by.set('groups.private.start', refuse('no_watch'))
    press('Send')
    expect(await screen.findByText(NOT_SENT)).toBeVisible()
    expect(screen.getByRole('button', { name: 'Keep as draft' })).toBeVisible()
    sample.by.delete('groups.private.start')
    press('Retry')
    await screen.findByRole('dialog', { name: 'Private conversation' })
    const [first, again] = sample.sent('groups.private.start')
    expect(again).toEqual(first)
    expect(sample.sent('groups.send')).toEqual([])
  })

  it.each(['cannot_check', 'unavailable', 'closed', 'internal'])('one that ended with %s is never called sent or not sent, whatever a retry says, until it is known', async code => {
    const sample = setup()
    await writeToSam(sample)
    sample.by.set('groups.private.start', refuse(code))
    press('Send')
    expect(await screen.findByText(MAYBE)).toBeVisible()
    // Its words stay, but not as a draft: that could go a second time.
    expect(screen.getByText('For Sam alone')).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Keep as draft' })).toBeNull()
    for (const next of ['no_watch', 'not_available']) {
      sample.by.set('groups.private.start', refuse(next))
      press('Retry')
      await wait(50)
      expect(screen.getByText(MAYBE)).toBeVisible()
      expect(screen.queryByText(NOT_SENT)).toBeNull()
      expect(screen.queryByRole('dialog', { name: 'Private conversation' })).toBeNull()
    }
    sample.by.delete('groups.private.start')
    press('Retry')
    await screen.findByRole('dialog', { name: 'Private conversation' })
    const [first, ...others] = sample.sent('groups.private.start')
    expect(others).toEqual([first, first, first])
    expect(sample.sent('groups.send')).toEqual([])
  })

  it('an open conversation stays with what was written, shows none of its messages, and goes on after', async () => {
    const sample = setup()
    const live = { up: true }
    sample.session.listsPrivate = () => live.up
    const { watched } = sample.open()
    fireEvent.click(await screen.findByRole('button', { name: /private repl/ }))
    const page = within(await screen.findByRole('dialog', { name: 'Private conversation' }))
    await page.findByText(/48 euros/)
    fireEvent.change(page.getByRole('textbox', { name: 'Message' }), { target: { value: 'And in October?' } })
    const all = (await sample.plain('groups.features', { groupId: 'atlas' })).methods.filter(method => method.startsWith('groups.private.'))
    live.up = false
    for (const method of all) sample.missing.add(method)
    await watched()
    expect(await page.findByText('Can’t check who may read this right now. What you wrote is saved.')).toBeVisible()
    expect(page.queryByText(/48 euros/)).toBeNull()
    expect(page.queryByRole('textbox', { name: 'Message' })).toBeNull()
    live.up = true
    for (const method of all) if (!DRAFTS.includes(method)) sample.missing.delete(method)
    await watched()
    expect(await page.findByText(/48 euros/)).toBeVisible()
    expect(await page.findByRole('textbox', { name: 'Message' })).toHaveValue('And in October?')
    expect([...sample.sent('groups.send'), ...sample.sent('groups.private.send')]).toEqual([])
  })
})

it('nothing of a private draft leaves the phone before it is sent, and nothing says that it does', async () => {
  const sample = setup()
  const { again, unmount } = sample.open()
  await choose()
  tap(SAM)
  press('Done')
  await screen.findByText(/^Only you/)
  write('Not said yet')
  await wait()
  await again()
  write('Not said yet either')
  await wait()
  expect(document.body.textContent).not.toMatch(/another device|other devices|sync/i)
  unmount()
  await wait()
  expect(JSON.stringify(sample.asked)).not.toContain('Not said yet')
  for (const method of DRAFTS) expect(sample.sent(method)).toEqual([])
})

it('tells somebody who reads no private conversation nothing of any', async () => {
  const { conversations, open } = setup()
  conversations.clear()
  open()
  const lock = await screen.findByRole('button', { name: 'Write privately' })
  await wait()
  // The way to write one is all there is: no row, no count, no word, no name for a screen reader.
  const named = [...document.querySelectorAll('[aria-label]')].filter(element => element !== lock).map(element => element.getAttribute('aria-label')!)
  expect([document.body.textContent!, ...named].filter(words => /private/i.test(words))).toEqual([])
})
