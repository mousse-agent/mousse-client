import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { AbilityRight, GroupSummary, Method } from '../../src/ui/groups/contract'
import { forgetUnsettled } from '../../src/ui/groups/permissionCalls'
import { RolesAndBots } from '../../src/ui/groups/RolesAndBots'
import type { Directory } from '../../src/ui/groups/useGroups'
import { atlasChat } from './atlasChat'
import { atlasPermissions, calendar, freeBusy } from './atlasPermissions'
import { atlasPrivate } from './atlasPrivate'

afterEach(() => { cleanup(); forgetUnsettled() })

const LOST = 'No confirmation yet. Try again to finish it.'
const KIM = { kind: 'person', memberId: 'kim' } as const, DESIGN = { kind: 'role', roleId: 'design' } as const, EVERYONE = { kind: 'everyone' } as const
const FREE = /^See when I’m free/
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
const refuse = (code: string) => () => Promise.reject({ code })
const button = (name: string | RegExp) => screen.getByRole('button', { name })
const press = (name: string | RegExp) => fireEvent.click(button(name))
const flip = (name: string | RegExp) => fireEvent.click(screen.getByRole('switch', { name }))

function setup() {
  const sample = atlasPermissions(atlasPrivate(atlasChat({ readers: 'told' })))
  const { group, session, bots } = sample
  const plain = session.request
  /** Answers one method by hand from now on. */
  const by = new Map<Method, (input: any) => unknown>()
  const asked: { method: Method; input: Record<string, any> }[] = []
  session.request = (async (method: Method, input: any) => {
    asked.push({ method, input })
    const own = by.get(method)
    return own ? own(input) : plain(method as never, input as never)
  }) as typeof plain
  let version = 1
  let role: GroupSummary['role'] = 'owner'
  const element = (more: object = {}) => (
    <RolesAndBots group={group} directory={{
      session, sessionVersion: 1, signInCheck: 1, version, groups: [{ ...group, role }], status: 'ready',
      current: () => true, canWrite: () => true, refresh: () => {}, revalidate: async () => undefined, ...more,
    } as Directory} />
  )
  const info = () => {
    const view = render(element())
    /** The list was read anew. */
    const again = async (more: object = {}) => { version++; await act(async () => { view.rerender(element(more)) }); await settle() }
    return { ...view, again }
  }
  return {
    ...sample, plain, by, info, asked, notes: bots.get('notes')!, scout: bots.get('scout')!,
    sent: (method: Method) => asked.filter(call => call.method === method).map(call => call.input),
    /** What this person is in the list of Groups from now on. */
    is: (next: typeof role) => { role = next },
  }
}
const open = async (bot: string) => fireEvent.click(await screen.findByRole('button', { name: new RegExp(`^${bot}`) }))
const ability = async (name: string | RegExp) => fireEvent.click(await screen.findByRole('button', { name }))
const said = (input: Record<string, any>, id: string) => (input.abilities as { abilityId: string }[]).find(one => one.abilityId === id)

describe('the calendars an ability goes through', () => {
  const CHANGED = { name: 'Example Calendar', account: 'jo@example.com', digest: 'd4', changed: true } as const
  const team = calendar('team', 'd4', { on: true, tool: CHANGED })
  const club = calendar('club', undefined, { on: true })
  async function withCalendars(scope: NonNullable<AbilityRight['scope']>, over: Partial<AbilityRight> = {}) {
    const sample = setup()
    sample.notes.abilities = [freeBusy(scope, over)]
    const view = sample.info()
    await open('Notes')
    await ability(FREE)
    return { ...sample, view }
  }
  const covers = () => within(screen.getByRole('region', { name: 'What it covers' }))

  it('says which tool and account each is from, and which can’t be used or has changed', async () => {
    const { asked } = await withCalendars([calendar('work', 'd1'), calendar('home'), club, team], { paused: 'changed' })
    expect(covers().getByRole('switch', { name: 'Work · Example Calendar (jo@example.com)' })).not.toBeChecked()
    expect(covers().getByRole('switch', { name: 'Home · Not available now' })).toBeDisabled()
    const off = covers().getByRole('switch', { name: 'Club · Not available now, so it is off' })
    expect(off).toBeChecked()
    expect(off).toBeEnabled()
    expect(covers().getByRole('switch', { name: 'Team · Example Calendar (jo@example.com), changed since you allowed it' })).toBeChecked()
    expect(button('Allow Team again for See when I’m free')).toBeVisible()
    expect(screen.getByText('Gets start, end. Gives back free or busy.')).toBeVisible()
    expect(screen.getByText('A tool behind this has changed. It stays off until you allow it again.')).toBeVisible()
    // This phone signs in to none of them.
    expect(asked.filter(call => call.method.startsWith('groups.tools.'))).toEqual([])
  })

  it('names only the tools that are on, there and not changed when it is saved', async () => {
    const { sent, notes } = await withCalendars([calendar('work', 'd1'), calendar('home', 'd2'), club, team], { paused: 'changed', to: [KIM] })
    flip(/^Work/)
    press('Done')
    press('Save')
    await waitFor(() => expect(said(sent('groups.rights.save')[0]!, 'free_busy')).toEqual({ abilityId: 'free_busy', version: 1, to: [KIM], scope: ['work', 'club', 'team'], tools: [{ id: 'work', digest: 'd1' }] }))
    await waitFor(() => expect(notes.abilities[0]!.paused).toBe('changed'))
  })

  it('allows a changed one again only when that is pressed', async () => {
    const { sent } = await withCalendars([team], { paused: 'changed', to: [KIM] })
    press('Allow Team again for See when I’m free')
    expect(screen.queryByRole('button', { name: /^Allow Team again/ })).toBeNull()
    press('Done')
    press('Save')
    await waitFor(() => expect(said(sent('groups.rights.save')[0]!, 'free_busy')).toMatchObject({ scope: ['team'], tools: [{ id: 'team', digest: 'd4' }] }))
  })

  it('takes a yes back when the tool is another one by now', async () => {
    const { view, notes, sent } = await withCalendars([calendar('work', 'd1'), team], { paused: 'changed', to: [KIM] })
    flip(/^Work/)
    press(/^Allow Team again/)
    notes.abilities = [freeBusy([calendar('work', 'd1-new'), calendar('team', 'd5', { on: true, tool: { ...CHANGED, digest: 'd5' } })], { paused: 'changed', to: [KIM] })]
    await view.again()
    expect(covers().getByRole('switch', { name: /^Work/ })).not.toBeChecked()
    expect(button(/^Allow Team again/)).toBeVisible()
    press('Done')
    press('Save')
    await waitFor(() => expect(said(sent('groups.rights.save')[0]!, 'free_busy')).toMatchObject({ scope: ['team'], tools: [] }))
  })

  it('takes access away also when no tool behind it works', async () => {
    const { sent, notes } = await withCalendars([club, team], { paused: 'changed', to: [EVERYONE] })
    flip('Everyone in the Group')
    press('Done')
    expect(button('Save')).toBeEnabled()
    press('Save')
    await waitFor(() => expect(notes.abilities[0]!.to).toEqual([]))
    expect(said(sent('groups.rights.save')[0]!, 'free_busy')).toMatchObject({ to: [], scope: ['club', 'team'], tools: [] })
  })

  it('holds back what would give somebody new nothing, and only that', async () => {
    const { sent } = await withCalendars([calendar('work', 'd1')])
    flip('Kim')
    press('Done')
    expect(screen.getByText('Choose what “See when I’m free” covers.')).toBeVisible()
    expect(button('Save')).toBeDisabled()
    await ability(FREE)
    flip(/^Work/)
    press('Done')
    expect(screen.queryByText(/^Choose what/)).toBeNull()
    press('Save')
    await waitFor(() => expect(sent('groups.rights.save')).toHaveLength(1))
  })

  it('says where calendars are set up when there is none to choose', async () => {
    await withCalendars([])
    expect(screen.getByText('Calendars are set up on the computer that runs the bot.')).toBeVisible()
    expect(screen.queryByRole('region', { name: 'What it covers' })).toBeNull()
  })

  it('sends a lost save again exactly as it was, though its tool changed since', async () => {
    const { view, by, notes, sent } = await withCalendars([calendar('work', 'd1')], { to: [KIM] })
    flip(/^Work/)
    press('Done')
    by.set('groups.rights.save', refuse('timeout'))
    press('Save')
    await screen.findByText(LOST)
    notes.abilities = [freeBusy([calendar('work', 'd2')], { to: [KIM] })]
    await view.again()
    press('Save')
    await waitFor(() => expect(sent('groups.rights.save')).toHaveLength(2))
    const [first, again] = sent('groups.rights.save')
    expect(again).toEqual(first)
    // Refused for good: it is another tool now, and that takes a yes of its own.
    by.set('groups.rights.save', refuse('stale_revision'))
    await waitFor(() => expect(button('Save')).toBeEnabled())
    press('Save')
    await waitFor(() => expect(screen.queryByText(LOST)).toBeNull())
    await ability(FREE)
    expect(covers().getByRole('switch', { name: /^Work/ })).not.toBeChecked()
  })
})

describe('saving a bot’s sheet', () => {
  it('goes on from a newer version that left the sheet as it was', async () => {
    const { info, notes, sent } = setup()
    const view = info()
    await open('Notes')
    await ability(/^Create events/)
    flip('Kim')
    press('Done')
    notes.version = 9
    await view.again()
    expect(screen.queryByText(/^Someone else changed this/)).toBeNull()
    press('Save')
    await waitFor(() => expect(sent('groups.rights.save')).toEqual([expect.objectContaining({ expectedVersion: 9 })]))
  })

  it('can save as it is what is paused until then', async () => {
    const { info, notes, sent } = setup()
    notes.abilities[0]!.paused = 'changed'
    info()
    await open('Notes')
    expect(await screen.findByRole('button', { name: /^Answer questions/ })).toHaveTextContent('Paused until you save this.')
    expect(screen.queryByRole('button', { name: 'Undo changes' })).toBeNull()
    press('Save')
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save' })).toBeNull())
    expect(sent('groups.rights.save')).toHaveLength(1)
    expect(button(/^Answer questions/)).toHaveTextContent('Everyone')
  })

  it('leaves out somebody just chosen who left since', async () => {
    const { info, group, sent } = setup()
    const view = info()
    await open('Notes')
    await ability(/^Create events/)
    flip('Kim')
    flip('Sam')
    press('Done')
    group.members = group.members.filter(member => member.memberId !== 'kim')
    await view.again()
    expect(button(/^Create events/)).toHaveTextContent('Sam')
    expect(button(/^Create events/)).not.toHaveTextContent('Former member')
    press('Save')
    await waitFor(() => expect(said(sent('groups.rights.save')[0]!, 'event')).toMatchObject({ to: [{ kind: 'person', memberId: 'sam' }] }))
  })
})

describe('the roles a yes was given for', () => {
  const MOVED = 'The roles changed, so nothing was saved. Look at this again.'
  const UNREAD = /^Could not read the roles, so nothing can be saved here now/
  /** Kim joins Design. */
  const kimJoins = ({ roles }: ReturnType<typeof setup>) => { roles.roles[0]!.memberIds = ['jo', 'kim', 'sam']; roles.version = 4 }
  async function giveDesign() {
    const sample = setup()
    const view = sample.info()
    await open('Notes')
    await ability(/^Create events/)
    flip('@Design')
    return { ...sample, view, joins: () => kimJoins(sample) }
  }

  it('are named in the save, and in its retry though they changed since', async () => {
    const { by, sent, view, joins } = await giveDesign()
    press('Done')
    by.set('groups.rights.save', refuse('timeout'))
    press('Save')
    await screen.findByText(LOST)
    joins()
    await view.again()
    expect(screen.queryByText(MOVED)).toBeNull()
    press('Save')
    await waitFor(() => expect(sent('groups.rights.save')).toHaveLength(2))
    const [first, again] = sent('groups.rights.save')
    expect(first).toMatchObject({ rolesVersion: 3 })
    expect(again).toEqual(first)
  })

  it('stop the save when they changed before it, and what was chosen is not adjusted', async () => {
    const { sent, view, joins } = await giveDesign()
    joins()
    await view.again()
    // Said in the sheet, not under the list that was open on top of it.
    expect(await screen.findByText(MOVED)).toBeVisible()
    expect(screen.queryByRole('dialog', { name: 'Create events' })).toBeNull()
    expect(button(/^Create events/)).toHaveTextContent('Design')
    expect(button('Save')).toBeDisabled()
    expect(sent('groups.rights.save')).toEqual([])
    press('See the new version')
    expect(button(/^Create events/)).toHaveTextContent('Only me')
    await ability(/^Create events/)
    expect(screen.getByRole('switch', { name: '@Design' })).toHaveTextContent('Jo, Kim and Sam')
    flip('@Design')
    press('Done')
    press('Save')
    await waitFor(() => expect(sent('groups.rights.save')).toEqual([expect.objectContaining({ rolesVersion: 4 })]))
  })

  it('take a new look and a new change once the service refused them at the commit', async () => {
    const { by, sent, joins, notes } = await giveDesign()
    press('Done')
    by.set('groups.rights.save', () => { joins(); return Promise.reject({ code: 'stale_revision' }) })
    press('Save')
    expect(await screen.findByText(MOVED)).toBeVisible()
    await settle()
    expect(button('Save')).toBeDisabled()
    expect(sent('groups.rights.save')).toHaveLength(1)
    expect(notes.abilities.at(-1)!.to).toEqual([])
    by.delete('groups.rights.save')
    press('See the new version')
    await ability(/^Create events/)
    flip('@Design')
    press('Done')
    press('Save')
    await waitFor(() => expect(notes.abilities.at(-1)!.to).toEqual([DESIGN]))
    const [first, second] = sent('groups.rights.save')
    expect(second).toMatchObject({ rolesVersion: 4 })
    expect(second!.opId).not.toBe(first!.opId)
  })

  it('must be read before anything of a personal bot is changed, and the sheet says so', async () => {
    const { by, info } = setup()
    by.set('groups.roles.list', refuse('access_denied'))
    info()
    await open('Notes')
    expect(await screen.findByText(UNREAD)).toHaveTextContent('Nobody’s access was changed.')
    expect(button(/^Answer questions/)).toBeDisabled()
    by.delete('groups.roles.list')
    press('Read the roles again')
    await waitFor(() => expect(button(/^Answer questions/)).toBeEnabled())
    expect(screen.queryByText(UNREAD)).toBeNull()
  })

  it('say it too when access was being taken away and they can’t be read any more', async () => {
    const { by, info, sent } = setup()
    const view = info()
    await open('Notes')
    await ability(/^Answer questions/)
    flip('Everyone in the Group')
    press('Done')
    by.set('groups.roles.list', refuse('timeout'))
    await view.again()
    expect(await screen.findByText(UNREAD)).toBeVisible()
    expect(button('Save')).toBeDisabled()
    expect(button(/^Answer questions/)).toHaveTextContent('Only me')
    by.delete('groups.roles.list')
    press('Read the roles again')
    await waitFor(() => expect(button('Save')).toBeEnabled())
    press('Save')
    await waitFor(() => expect(sent('groups.rights.save')).toHaveLength(1))
  })

  it('are never named for a Group bot, which needs none', async () => {
    const { by, info, sent } = setup()
    by.set('groups.roles.list', refuse('timeout'))
    info()
    await open('Scout')
    await ability(/^Create events/)
    flip('Kim')
    press('Done')
    press('Save')
    await waitFor(() => expect(sent('groups.rights.save')).toHaveLength(1))
    expect(sent('groups.rights.save')[0]).not.toHaveProperty('rolesVersion')
  })
})

describe('who holds a right', () => {
  const hidden = () => {
    expect(screen.queryByRole('region', { name: 'Who can use it' })).toBeNull()
    expect(screen.queryByRole('switch')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
    // Neither who holds it nor, from an answer for somebody else, what this person could use.
    expect(screen.getByRole('region', { name: 'What you can use' })).toHaveTextContent('Can’t check what you can use right now.')
    expect(screen.getByRole('dialog').textContent).not.toMatch(/Design|Everyone|Kim/)
  }

  it.each(['owner', 'admin'] as const)('shows to the Group’s %s', async role => {
    const { info, is } = setup()
    is(role)
    info()
    await open('Scout')
    expect(await screen.findByRole('region', { name: 'Who can use it' })).toHaveTextContent('Design')
  })

  it('never shows to a member, also when the answer brings it along', async () => {
    const { info, is } = setup()
    is('member')
    info()
    await open('Scout')
    await screen.findByRole('region', { name: 'What you can use' })
    hidden()
  })

  it('goes at once with the office, though a change was open and an old answer still stands', async () => {
    const { info, is, by } = setup()
    const view = info()
    await open('Scout')
    await ability(/^Create events/)
    flip('Kim')
    is('member')
    // The rights are not read anew yet.
    by.set('groups.rights.read', () => new Promise(() => {}))
    await view.again()
    hidden()
    // Back in office: as it is now, and nothing of what was begun before.
    is('admin')
    by.delete('groups.rights.read')
    await view.again()
    expect(await screen.findByRole('button', { name: /^Create events/ })).toHaveTextContent('Nobody yet')
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
  })

  it('stays hidden when the answer to an earlier save comes after a demotion', async () => {
    const { info, is, by, plain } = setup()
    const view = info()
    await open('Scout')
    await ability(/^Create events/)
    flip('Kim')
    press('Done')
    let answer = () => {}
    const held = new Promise<void>(resolve => { answer = resolve })
    by.set('groups.rights.save', async input => { const saved = await plain('groups.rights.save', input); await held; return saved })
    press('Save')
    is('member')
    await view.again()
    await act(async () => answer())
    await settle()
    hidden()
  })

  it('of a personal bot is for its owner alone, not for the Group’s owner', async () => {
    const { info, group, notes } = setup()
    group.bots.find(bot => bot.botId === 'notes')!.ownerMemberId = 'kim'
    notes.privateAnswers = [DESIGN]
    notes.agreements = [{ agreementId: 'g1', kind: 'joined_role', memberId: 'sam', roleId: 'design', abilityIds: ['free'] }]
    info()
    await open('Notes')
    await screen.findByRole('region', { name: 'What you can use' })
    expect(screen.queryByRole('region', { name: 'Who can use it' })).toBeNull()
    expect(screen.queryByRole('region', { name: 'Private notes' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Yes' })).toBeNull()
    expect(screen.getByRole('dialog').textContent).not.toMatch(/Design|Everyone/)
  })
})

describe('adding a bot of one’s own', () => {
  const add = 'Add to #design'
  const MOVED = 'Something changed, so nothing was added. This is how it is now: go through it again.'
  async function begin(sample = setup()) {
    const view = sample.info()
    fireEvent.click(await screen.findByRole('button', { name: 'Add your bot' }))
    fireEvent.click(await screen.findByRole('button', { name: /^Pip/ }))
    flip('#design')
    return { ...sample, view }
  }
  const sentTo = (input: Record<string, any>) => (input.abilities as { to: unknown[] }[]).map(one => one.to)

  it('starts at Only me and Nobody, with no calendar chosen, whatever it is offered with', async () => {
    const sample = setup()
    sample.own.template.abilities = [freeBusy([calendar('work', 'd1', { on: true })], { to: [EVERYONE] })]
    sample.own.template.privateAnswers = [KIM]
    const { sent } = await begin(sample)
    expect(button(FREE)).toHaveTextContent('Only me')
    press(add)
    await waitFor(() => expect(sent('groups.personal.add')).toHaveLength(1))
    expect(sent('groups.personal.add')[0]).toMatchObject({ privateAnswers: [], abilities: [{ to: [], scope: [], tools: [] }], snapshotId: expect.stringMatching(/^[0-9a-f]{64}$/) })
    expect(sent('groups.personal.add')[0]).not.toHaveProperty('rolesVersion')
  })

  it('stays open after a lost answer: only the same goes again, and nothing says that it is here', async () => {
    const sample = await begin()
    const { by, own, sent, view } = sample
    by.set('groups.personal.add', refuse('timeout'))
    press(add)
    await screen.findByText(LOST)
    await waitFor(() => expect(button('Try again')).toBeEnabled())
    expect(screen.getByRole('switch', { name: '#design' })).toBeDisabled()
    expect(button(/^Create events/)).toBeDisabled()
    // It may have been made. This list is no answer to that.
    own.bots[0]!.joined = true
    view.unmount()
    sample.info()
    fireEvent.click(await screen.findByRole('button', { name: 'Add your bot' }))
    const row = await screen.findByRole('button', { name: /^Pip/ })
    expect(row).toHaveTextContent('Not confirmed yet')
    expect(row).toBeDisabled()
    // Not confirmed on the phone: that says nothing of the first.
    by.set('groups.personal.add', refuse('not_confirmed'))
    press('Try again')
    await settle()
    expect(screen.getByText(LOST)).toBeVisible()
    by.delete('groups.personal.add')
    press('Try again')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    const [first, ...rest] = sent('groups.personal.add')
    expect(rest).toEqual([first, first])
    // Nothing of it is kept on the phone.
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain(first!.snapshotId)
  })

  it('sends what was lost with the sheet it was said yes to, whatever the list says by now', async () => {
    const { by, roles, sent, view } = await begin()
    by.set('groups.personal.add', refuse('timeout'))
    press(add)
    await screen.findByText(LOST)
    roles.version = 4
    await view.again()
    expect(screen.queryByText(MOVED)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Look again' })).toBeNull()
    press('Try again')
    await waitFor(() => expect(sent('groups.personal.add')).toHaveLength(2))
    const [first, again] = sent('groups.personal.add')
    expect(again).toEqual(first)
  })

  it('stops when what it was opened with changed behind it, until the owner looked again', async () => {
    const { roles, sent, view } = await begin()
    await ability(/^Create events/)
    flip('@Design')
    roles.roles[0]!.memberIds = ['jo', 'kim', 'sam']
    roles.version = 4
    await view.again()
    expect(await screen.findByText(MOVED)).toBeVisible()
    expect(screen.queryByRole('dialog', { name: 'Create events' })).toBeNull()
    expect(screen.queryByRole('button', { name: add })).toBeNull()
    expect(button(/^Create events/)).toBeDisabled()
    press('Look again')
    expect(screen.queryByText(MOVED)).toBeNull()
    expect(sent('groups.personal.add')).toEqual([])
    press(add)
    // The sample takes only the snapshot there is now.
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(sent('groups.personal.add')).toHaveLength(1)
  })

  it('is not offered while the roles on screen are others than the list was made with', async () => {
    const { by, roles, view } = await begin()
    const before = structuredClone(roles)
    by.set('groups.roles.list', () => structuredClone(before))
    roles.version = 4
    await view.again()
    expect(await screen.findByText('The roles changed just now, so nothing can be added yet.')).toBeVisible()
    expect(screen.queryByRole('button', { name: add })).toBeNull()
    expect(button('Look again')).toBeDisabled()
    by.delete('groups.roles.list')
    press('Read the roles again')
    await waitFor(() => expect(button('Look again')).toBeEnabled())
    press('Look again')
    expect(button(add)).toBeEnabled()
  })

  it('is not offered without the roles, and says why', async () => {
    const sample = setup()
    sample.by.set('groups.roles.list', refuse('timeout'))
    await begin(sample)
    expect(screen.getByText('Could not read the roles, so nothing can be added now.')).toBeVisible()
    expect(button(add)).toBeDisabled()
  })

  it('needs a new yes to what is there now once it was refused, without whoever is gone', async () => {
    const { by, group, roles, sent } = await begin()
    await ability(/^Create events/)
    flip('Kim')
    flip('@Design')
    flip('Sam')
    press('Done')
    expect(button(/^Create events/)).toHaveTextContent('Kim, Design and Sam')
    by.set('groups.personal.add', () => {
      group.members = group.members.filter(member => member.memberId !== 'kim')
      roles.roles = []
      roles.version = 4
      return Promise.reject({ code: 'stale_revision' })
    })
    press(add)
    expect(await screen.findByText(MOVED)).toBeVisible()
    await settle()
    expect(sent('groups.personal.add')).toHaveLength(1)
    expect(button(/^Create events/)).toHaveTextContent('Sam')
    expect(button(/^Create events/)).not.toHaveTextContent(/Kim|Design|removed|Former/)
    by.delete('groups.personal.add')
    press('Look again')
    press(add)
    await waitFor(() => expect(sent('groups.personal.add')).toHaveLength(2))
    const [first, second] = sent('groups.personal.add')
    expect(second!.opId).not.toBe(first!.opId)
    expect(second!.snapshotId).not.toBe(first!.snapshotId)
    expect(sentTo(second!)).toEqual([[], [], [{ kind: 'person', memberId: 'sam' }]])
  })

  it('asks for no yes until what is there now was read', async () => {
    const { by, sent, view } = await begin()
    by.set('groups.personal.add', refuse('stale_revision'))
    by.set('groups.personal.list', refuse('timeout'))
    press(add)
    await screen.findByText('Someone else changed this. Nothing was saved.')
    await settle()
    expect(button(add)).toBeDisabled()
    by.delete('groups.personal.list')
    await view.again()
    expect(button(add)).toBeEnabled()
    expect(sent('groups.personal.add')).toHaveLength(1)
  })

  it('takes no yes over to a tool that changed', async () => {
    const sample = setup()
    sample.own.template.abilities = [freeBusy([calendar('work', 'd1')])]
    const { by, own } = await begin(sample)
    await ability(FREE)
    flip('Kim')
    flip(/^Work/)
    press('Done')
    by.set('groups.personal.add', () => {
      own.template.abilities = [freeBusy([calendar('work', 'd2')])]
      return Promise.reject({ code: 'stale_revision' })
    })
    press(add)
    await screen.findByText(MOVED)
    await waitFor(() => expect(button('Look again')).toBeEnabled())
    press('Look again')
    expect(await screen.findByText('Choose what “See when I’m free” covers.')).toBeVisible()
    expect(button(add)).toBeDisabled()
  })

  it('goes back to the list when it is here already, from another computer', async () => {
    const { by, own } = await begin()
    by.set('groups.personal.add', () => { own.bots[0]!.joined = true; return Promise.reject({ code: 'id_conflict' }) })
    press(add)
    expect(await screen.findByRole('button', { name: /^Pip.*Already here/ })).toBeDisabled()
    expect(screen.queryByRole('button', { name: add })).toBeNull()
  })

  it('is as it was when the phone was not confirmed, and the next press is a new one', async () => {
    const { by, sent } = await begin()
    by.set('groups.personal.add', refuse('not_confirmed'))
    press(add)
    expect(await screen.findByText('You didn’t confirm it, so nothing was changed.')).toBeVisible()
    await waitFor(() => expect(button(add)).toBeEnabled())
    by.delete('groups.personal.add')
    press(add)
    await waitFor(() => expect(sent('groups.personal.add')).toHaveLength(2))
    const [first, second] = sent('groups.personal.add')
    expect(second!.opId).not.toBe(first!.opId)
  })
})
