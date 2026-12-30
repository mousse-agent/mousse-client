import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Access } from '../../src/net/accessByPerson'
import { NetError } from '../../src/net/errors'
import type { BotRights, GroupSummary, Method, Reply } from '../../src/ui/groups/contract'
import { forgetOwnerAdds, OwnerComputers, type OwnerComputer } from '../../src/ui/groups/ownerAdds'
import { SessionGroupBots } from '../../src/ui/groups/ownerComputer'
import { checkedAnswer } from '../../src/ui/groups/permissionAnswers'
import { forgetUnsettled } from '../../src/ui/groups/permissionCalls'
import { RolesAndBots } from '../../src/ui/groups/RolesAndBots'
import type { Directory } from '../../src/ui/groups/useGroups'
import { projected } from '../fixtures/personalRightsAnswer'
import { atlasChat } from './atlasChat'
import { atlasPermissions, calendar, freeBusy } from './atlasPermissions'
import { atlasPrivate } from './atlasPrivate'

// The phone can keep what it asks a computer: only then are its computers asked anything.
vi.mock('../../src/storage', async original => ({ ...await original<typeof import('../../src/storage')>(), groupAddStorage: {
  isProtected: () => true, get: async () => null, set: async () => {}, remove: async () => {}, keys: async () => [],
} }))

afterEach(() => { cleanup(); forgetOwnerAdds(); forgetUnsettled() })

const MINE: Access = { level: 'full', isMe: true }
const NO_NAMES = 'Names show when the computer your bot is on can be reached.'
const SOME = 'Some of these are not on your computer now, so they show by ID.'
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))
const LONG = `${'Knows my calendar, the print shop and where everything is. '.repeat(30)}End.`

function setup({ about = 'Knows my calendar and the print shop.', skills = 2 } = {}) {
  const sample = atlasPermissions(atlasPrivate(atlasChat({ readers: 'told' })))
  const { group, session } = sample
  const notes = sample.bots.get('notes')!
  // Jo's own bot, as the computer saved it: an answer for Design, one calendar on and one off, and its skills.
  notes.about = about
  notes.skills = Array.from({ length: skills }, (_, n) => ({ id: `s${n}`, name: `Skill ${n}`, on: n % 3 !== 1 }))
  notes.abilities = [
    { abilityId: 'answer', name: 'Answer questions', about: 'Reply using the text and skills chosen here.', kind: 'answer', version: 1, to: [{ kind: 'role', roleId: 'design' }] },
    freeBusy([calendar('work', 'd1', { on: true }), calendar('home', 'd2')]),
  ]
  /** What the computer offers now: by default, all of it. */
  const offers = { skills: notes.skills.map(one => ({ ...one, on: false })), abilities: notes.abilities.map(one => ({ ...one, to: [] })) } as Pick<BotRights, 'skills' | 'abilities'>
  const plain = session.request
  const sent: Record<string, unknown>[] = []
  // The phone's own client: what it answers goes through the check that native.ts puts it through.
  session.request = (async (method: Method, input: any) => {
    const answer = await plain(method as never, input as never)
    if (method === 'groups.rights.save') sent.push(structuredClone(input))
    if ((method !== 'groups.rights.read' && method !== 'groups.rights.save') || input.botId !== 'notes') return answer
    return checkedAnswer(method, input, projected(answer as unknown as BotRights, sample.roles.version))
  }) as typeof plain
  const listed: string[] = []
  const studio = (list?: () => unknown): OwnerComputer => ({
    nodeId: 'studio', name: 'Studio Mac', grant: 0,
    link: new SessionGroupBots({
      state: 'open', access: MINE, routedVersion: async method => (method.startsWith('groups.phone.personal.') ? 1 : 0),
      rpc: async method => {
        listed.push(method)
        if (method !== 'routed.groups.phone.personal.list') throw new NetError('unknown_method')
        if (list) return list()
        const own = await plain('groups.personal.list', { groupId: 'atlas' }) as Reply<'groups.personal.list'>
        return { ...own, template: { ...own.template, ...structuredClone(offers) }, roles: structuredClone(sample.roles), pending: [] }
      },
    }),
  })
  const show = (computers: readonly OwnerComputer[]) => render(
    <OwnerComputers.Provider value={computers}>
      <RolesAndBots group={group} directory={{
        session, sessionVersion: 1, signInCheck: 1, version: 1, groups: [{ ...group, role: 'owner' } as GroupSummary], status: 'ready',
        current: () => true, canWrite: () => true, refresh: () => {}, revalidate: async () => undefined,
      } as Directory} />
    </OwnerComputers.Provider>,
  )
  return { ...sample, notes, offers, sent, listed, studio, show }
}
const open = async () => { fireEvent.click(await screen.findByRole('button', { name: /^Notes/ })); await settle() }
/** Gives one right to Everyone, and saves. */
async function giveToEveryone(right: string | RegExp) {
  fireEvent.click(await screen.findByRole('button', { name: right }))
  fireEvent.click(screen.getByRole('switch', { name: 'Everyone in the Group' }))
  press('Done')
  await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled())
  press('Save')
  await settle()
}

describe('the sheet of one’s own bot', () => {
  it('loads what the client gives, with the names from the bot’s computer', async () => {
    const { show, studio, listed } = setup()
    show([studio()])
    await open()
    expect(await screen.findByRole('button', { name: /^Answer questions/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^See when I’m free/ })).toBeInTheDocument()
    expect(screen.getByRole('switch', { name: 'Skill 0' })).toBeChecked()
    expect(screen.getByRole('switch', { name: 'Skill 1' })).not.toBeChecked()
    expect(screen.queryByText('Could not load what this bot can do.')).toBeNull()
    expect(screen.queryByText(NO_NAMES)).toBeNull()
    expect(listed).toContain('routed.groups.phone.personal.list')
    fireEvent.click(screen.getByRole('button', { name: /^See when I’m free/ }))
    const covers = within(screen.getByRole('region', { name: 'What it covers' }))
    expect(covers.getByRole('switch', { name: 'Work · Example Calendar (jo@example.com)' })).toBeChecked()
  })

  it('opens with no computer to ask: each by its ID, said plainly, and who holds it still changes', async () => {
    const { show, sent, notes } = setup()
    show([{ nodeId: 'studio', name: 'Studio Mac', grant: 0 }])
    await open()
    expect(await screen.findByText(NO_NAMES)).toBeInTheDocument()
    expect(screen.getByRole('switch', { name: 's0' })).toBeChecked()
    await giveToEveryone(/^answer/)
    expect(sent).toHaveLength(1)
    expect(notes.abilities[0]!.to).toEqual([{ kind: 'everyone' }])
  })

  it('opens the same when the computer can’t answer', async () => {
    const { show, studio } = setup()
    show([studio(() => { throw new NetError('peer_offline') })])
    await open()
    expect(await screen.findByText(NO_NAMES)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^free_busy/ })).toBeInTheDocument()
  })

  it('names only what the bot has, by the ID where the computer has it no more', async () => {
    const { show, studio, offers } = setup()
    offers.skills = offers.skills.slice(1)
    offers.abilities = [offers.abilities[0]!, { abilityId: 'create_event', name: 'Create an event', about: '', kind: 'act', version: 1, to: [] }]
    show([studio()])
    await open()
    expect(await screen.findByText(SOME)).toBeInTheDocument()
    expect(screen.getByRole('switch', { name: 's0' })).toBeChecked()
    expect(screen.getByRole('switch', { name: 'Skill 1' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Answer questions/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^free_busy/ })).toBeInTheDocument()
    expect(screen.queryByText(/Create an event/)).toBeNull()
  })

  it('shows one who may not change it only what they can use, by name, and nothing to save', async () => {
    const { show, studio, notes } = setup()
    notes.canEdit = false
    notes.abilities = notes.abilities.map(one => ({ ...one, to: [] }))
    notes.privateAnswers = []
    show([studio()])
    await open()
    const can = within(await screen.findByRole('region', { name: 'What you can use' }))
    expect(can.getByText('Answer questions')).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Who can use it' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
  })

  it('saves what it saved before, with no names in it', async () => {
    const { show, studio, sent, roles } = setup()
    show([studio()])
    await open()
    await giveToEveryone(/^Answer questions/)
    expect(sent).toHaveLength(1)
    expect(sent[0]!.opId).toEqual(expect.any(String))
    expect(sent.map(({ opId: _, ...rest }) => rest)).toEqual([{
      groupId: 'atlas', botId: 'notes', expectedVersion: 5, rolesVersion: roles.version, about: 'Knows my calendar and the print shop.', skills: ['s0'],
      abilities: [
        { abilityId: 'answer', version: 1, to: [{ kind: 'everyone' }] },
        { abilityId: 'free_busy', version: 1, to: [], scope: ['work'], tools: [{ id: 'work', digest: 'd1' }] },
      ],
      privateAnswers: [],
    }])
    expect(JSON.stringify(sent)).not.toMatch(/"name"|Skill|Answer questions|Example Calendar/)
  })

  it('keeps a long text and many skills whole when opened again and one right is changed', async () => {
    const { show, studio, sent, notes } = setup({ about: LONG, skills: 40 })
    const chosen = notes.skills.filter(one => one.on).map(one => one.id)
    show([studio()])
    await open()
    press('Close')
    await open()
    expect(screen.getByDisplayValue(LONG)).toBeInTheDocument()
    await giveToEveryone(/^Answer questions/)
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ about: LONG, skills: chosen })
    expect(notes.about).toBe(LONG)
    expect(screen.getByDisplayValue(LONG)).toBeInTheDocument()
    expect(screen.getAllByRole('switch', { name: /^Skill / }).filter(one => one.getAttribute('aria-checked') === 'true').map(one => one.getAttribute('aria-label')))
      .toEqual(chosen.map(id => `Skill ${id.slice(1)}`))
  })
})
