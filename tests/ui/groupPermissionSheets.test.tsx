import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { ApprovalCard, willRead } from '../../src/ui/groups/ApprovalCards'
import { forgetUnconfirmedSends } from '../../src/ui/groups/ChannelChat'
import { ChannelScreen } from '../../src/ui/groups/ChannelScreen'
import type { ApprovalCard as Card, GroupSummary } from '../../src/ui/groups/contract'
import { RolesAndBots } from '../../src/ui/groups/RolesAndBots'
import type { Directory } from '../../src/ui/groups/useGroups'
import { atlasChat } from './atlasChat'
import { atlasPermissions } from './atlasPermissions'
import { atlasPrivate } from './atlasPrivate'

afterEach(() => {
  cleanup()
  forgetUnconfirmedSends()
})

function setup() {
  const sample = atlasPermissions(atlasPrivate(atlasChat({ readers: 'told' })))
  const { group, session, calls } = sample
  const directory = (more: object = {}): Directory => ({
    session, sessionVersion: 1, signInCheck: 1, version: 1, groups: [group as GroupSummary], status: 'ready',
    current: () => true, canWrite: () => true, refresh: () => {}, revalidate: async () => undefined, ...more,
  } as Directory)
  const sent = (method: string) => calls.filter(call => call.method === method).map(call => call.input as Record<string, unknown>)
  const info = () => {
    const view = render(<RolesAndBots directory={directory()} group={group} />)
    return (more: object) => act(async () => { view.rerender(<RolesAndBots directory={directory(more)} group={group} />) })
  }
  const channel = () => render(<ChannelScreen directory={directory()} summary={group} target={{ groupId: 'atlas', channelId: 'd' }} show={() => {}} reload={() => {}} />)
  return { ...sample, sent, info, channel }
}
const button = (name: string | RegExp) => screen.getByRole('button', { name })
const press = (name: string | RegExp) => fireEvent.click(button(name))

describe('roles', () => {
  it('saves a role for the version it was opened at, and never over somebody else’s change', async () => {
    const { info, roles, sent } = setup()
    const update = info()
    fireEvent.click(await screen.findByRole('button', { name: /@Design/ }))
    fireEvent.click(screen.getByRole('switch', { name: /Kim/ }))
    roles.version = 4
    await update({ version: 2 })
    expect(await screen.findByText(/Someone else changed this. Nothing was saved./)).toBeVisible()
    expect(button('Save')).toBeDisabled()
    expect(sent('groups.roles.save')).toEqual([])
  })

  it('keeps an open sheet and what is being written while the Group is read again, but not past a sign-out', async () => {
    const { info } = setup()
    const update = info()
    fireEvent.click(await screen.findByRole('button', { name: 'Add role' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Finance' } })
    for (const step of [{ permissionsPending: new Set(['atlas']) }, { version: 2 }, { status: 'failed' }, { version: 3 }]) {
      await update(step)
      expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Finance')
    }
    await update({ version: 4, sessionVersion: 2, permissionsPending: new Set(['atlas']) })
    expect(screen.queryByRole('textbox', { name: 'Name' })).toBeNull()
    expect(screen.queryByText('@Design')).toBeNull()
  })

  it('tries the same change again after a lost answer, and nothing else until it is known', async () => {
    const { info, change, sent } = setup()
    info()
    fireEvent.click(await screen.findByRole('button', { name: /@Design/ }))
    fireEvent.click(screen.getByRole('switch', { name: /Kim/ }))
    change.fail = 'timeout'
    press('Save')
    expect(await screen.findByText('No confirmation yet. Try again to finish it.')).toBeVisible()
    expect(button('Remove role')).toBeDisabled()
    expect(screen.getByRole('switch', { name: /Kim/ })).toBeDisabled()
    change.fail = undefined
    press('Save')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    const [first, again] = sent('groups.roles.save')
    expect(again).toEqual(first)
    expect(again).toMatchObject({ roleId: 'design', memberIds: ['jo', 'kim', 'sam'], expectedVersion: 3 })
  })

  it('only shows them to somebody who may not change them', async () => {
    const { info, roles } = setup()
    roles.canEdit = false
    info()
    expect(await screen.findByText('@Design')).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Add role' })).toBeNull()
    expect(screen.queryByRole('button', { name: /@Design/ })).toBeNull()
  })
})

describe('a bot’s sheet', () => {
  it('has one line for each ability, and says who else reads where it isn’t Everyone', async () => {
    const { info } = setup()
    info()
    fireEvent.click(await screen.findByRole('button', { name: /^Notes/ }))
    const abilities = await screen.findByRole('region', { name: 'Who can use it' })
    expect(within(abilities).getAllByRole('button').map(one => one.textContent)).toEqual(['Answer questionsEveryone', 'See when I’m freeDesignLee, as Group owner, will read the answers.', 'Create eventsOnly me'])
    expect(within(screen.getByRole('region', { name: 'Private notes' })).getByText('Nobody')).toBeVisible()
  })

  it('shows somebody else’s bot only to read, with nothing of its private notes', async () => {
    const { info, bots, group } = setup()
    group.bots.find(bot => bot.botId === 'notes')!.ownerMemberId = 'kim'
    // Somebody who may not change it is given only what they can use, and never who else can.
    const notes = bots.get('notes')!
    Object.assign(notes, { canEdit: false, abilities: notes.abilities.slice(0, 1).map(one => ({ ...one, to: [] })) })
    info()
    fireEvent.click(await screen.findByRole('button', { name: /^Notes/ }))
    const abilities = await screen.findByRole('region', { name: 'What you can use' })
    expect(within(abilities).queryAllByRole('button')).toEqual([])
    expect(abilities).toHaveTextContent('Answer questionsIt answers from what it reads here.')
    expect(document.body.textContent).not.toMatch(/Nobody yet|Only its owner|Everyone$/)
    expect(screen.queryByRole('region', { name: 'Private notes' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
  })

  it('saves exactly what was chosen, and drops the draft only when it was saved', async () => {
    const { info, change, sent } = setup()
    info()
    fireEvent.click(await screen.findByRole('button', { name: /^Notes/ }))
    fireEvent.click(await screen.findByRole('button', { name: /^Create events/ }))
    fireEvent.click(screen.getByRole('switch', { name: 'Kim' }))
    press('Done')
    expect(await screen.findByRole('button', { name: /^Create events/ })).toHaveTextContent('Kim')
    change.fail = 'stale_revision'
    press('Save')
    expect(await screen.findByText('Someone else changed this. Nothing was saved.')).toBeVisible()
    change.fail = undefined
    press('Save')
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save' })).toBeNull())
    const saved = sent('groups.rights.save').at(-1) as { abilities: { abilityId: string; to: unknown }[] }
    expect(saved).toMatchObject({ botId: 'notes', expectedVersion: 5, privateAnswers: [] })
    expect(saved.abilities.find(one => one.abilityId === 'event')!.to).toEqual([{ kind: 'person', memberId: 'kim' }])
    expect(saved.abilities.find(one => one.abilityId === 'free')!.to).toEqual([{ kind: 'role', roleId: 'design' }])
  })

  it('gives the private notes to nobody until the owner chooses, themselves only by name, and leaves every other right as it was', async () => {
    const { info, sent, bots } = setup()
    const before = structuredClone(bots.get('notes')!.abilities)
    info()
    fireEvent.click(await screen.findByRole('button', { name: /^Notes/ }))
    const notes = await screen.findByRole('region', { name: 'Private notes' })
    expect(notes).toHaveTextContent('Nobody')
    expect(notes).toHaveTextContent('only you and the bot are in the conversation')
    fireEvent.click(within(notes).getByRole('button'))
    // Nobody is nobody: never "Only me", which would say that the owner has it.
    const sheet = await screen.findByRole('dialog', { name: 'Answers from my private notes' })
    expect(within(sheet).getByText('Nobody')).toBeVisible()
    expect(within(sheet).queryByText('Only me')).toBeNull()
    fireEvent.click(within(sheet).getByRole('switch', { name: 'Jo (you)' }))
    press('Done')
    expect(screen.getByRole('region', { name: 'Private notes' })).toHaveTextContent('Jo (you)')
    press('Save')
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save' })).toBeNull())
    const saved = sent('groups.rights.save').at(-1) as { abilities: { abilityId: string; to: unknown }[]; privateAnswers: unknown }
    expect(saved.privateAnswers).toEqual([{ kind: 'person', memberId: 'jo' }])
    expect(saved.abilities.map(({ abilityId, to }) => [abilityId, to])).toEqual(before.map(({ abilityId, to }) => [abilityId, to]))
  })

  it('shows a saved private grant as it was read, and saves Nobody when it is taken away', async () => {
    const { info, sent, bots } = setup()
    bots.get('notes')!.privateAnswers = [{ kind: 'person', memberId: 'jo' }]
    info()
    fireEvent.click(await screen.findByRole('button', { name: /^Notes/ }))
    const notes = await screen.findByRole('region', { name: 'Private notes' })
    expect(notes).toHaveTextContent('Jo (you)')
    fireEvent.click(within(notes).getByRole('button'))
    fireEvent.click(await screen.findByRole('switch', { name: 'Jo (you)' }))
    press('Done')
    expect(screen.getByRole('region', { name: 'Private notes' })).toHaveTextContent('Nobody')
    press('Save')
    await waitFor(() => expect(sent('groups.rights.save').at(-1)).toMatchObject({ botId: 'notes', privateAnswers: [] }))
  })

  it('does not offer the owner what they have anyway, but lets go of it where it was saved', async () => {
    const { info, bots } = setup()
    info()
    fireEvent.click(await screen.findByRole('button', { name: /^Notes/ }))
    fireEvent.click(await screen.findByRole('button', { name: /^Create events/ }))
    expect(screen.getByRole('switch', { name: 'Kim' })).toBeInTheDocument()
    expect(screen.queryByRole('switch', { name: /^Jo/ })).toBeNull()
    cleanup()
    bots.get('notes')!.abilities.find(one => one.abilityId === 'event')!.to = [{ kind: 'person', memberId: 'jo' }]
    info()
    fireEvent.click(await screen.findByRole('button', { name: /^Notes/ }))
    fireEvent.click(await screen.findByRole('button', { name: /^Create events/ }))
    fireEvent.click(screen.getByRole('switch', { name: 'Jo' }))
    expect(within(screen.getByRole('dialog', { name: 'Create events' })).getByText('Only me')).toBeVisible()
  })

  it('asks the owner once about somebody who joined a role', async () => {
    const { info, bots, sent } = setup()
    bots.get('notes')!.agreements = [{ agreementId: 'g1', kind: 'joined_role', memberId: 'kim', roleId: 'design', abilityIds: ['free'] }]
    info()
    fireEvent.click(await screen.findByRole('button', { name: /^Notes/ }))
    expect(await screen.findByText('Kim joined Design. Let them use what Design can use with Notes?')).toBeVisible()
    press('No')
    await waitFor(() => expect(sent('groups.rights.agree')).toEqual([expect.objectContaining({ agreementId: 'g1', yes: false, expectedVersion: 5 })]))
  })
})

describe('the approval card', () => {
  const show = (over: Partial<Card> = {}) => {
    const sample = setup()
    sample.cards.push({ ...sample.card, ...over })
    sample.channel()
    return sample
  }
  const card = () => screen.findByRole('region', { name: 'Notes needs your OK' })

  it('shows the whole answer, every file and every reader, and allows exactly that', async () => {
    const { sent } = show()
    const one = within(await card())
    for (const words of ['Notes wants to answer Lee', 'Are you around on Thursday?', 'Yes, from 3 to 5. I’m at the clinic before that.', 'map.png']) expect(one.getByText(words)).toBeVisible()
    expect((await card()).textContent).toContain('Who will read this: you, Lee and Sam (Group owner)')
    fireEvent.click(one.getByRole('button', { name: 'Allow Once' }))
    await waitFor(() => expect(sent('groups.approvals.decide')).toEqual([expect.objectContaining({ approvalId: 'a1', digest: 'digest-1', decision: 'once' })]))
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Notes needs your OK' })).toBeNull())
  })

  it('names every other bot that will read it, also where everybody does, and not the one that answers', async () => {
    const { card: plain, cards } = show({})
    const bots = [{ botId: 'notes', name: 'Notes' }, { botId: 'scout', name: 'Scout' }]
    expect((await card()).textContent).toContain('Who will read this: you, Lee and Sam (Group owner)')
    cleanup()
    cards.length = 0
    show({ audience: { ...plain.audience, bots } })
    expect((await card()).textContent).toContain('Who will read this: you, Lee, Sam (Group owner) and Scout')
    cleanup()
    show({ audience: { ...plain.audience, bots, everyone: true, laterReadEarlier: true } })
    expect((await card()).textContent).toContain('Who will read this: everyone in the Group, Scout and people who join later')
  })

  it('holds the other choices after a lost answer: an allowed one is never followed by another decision', async () => {
    const { change, sent } = show()
    change.fail = 'timeout'
    fireEvent.click(within(await card()).getByRole('button', { name: 'Allow Once' }))
    expect(await screen.findByText('No confirmation yet. Try again to finish it.')).toBeVisible()
    const one = within(await card())
    expect(one.getByRole('button', { name: 'Reject' })).toBeDisabled()
    expect(one.getByRole('button', { name: 'Allow for Today' })).toBeDisabled()
    change.fail = undefined
    fireEvent.click(one.getByRole('button', { name: 'Allow Once' }))
    await waitFor(() => expect(sent('groups.approvals.decide')).toHaveLength(2))
    const [first, again] = sent('groups.approvals.decide')
    expect(again).toEqual(first)
  })

  it('sends nothing when the card changed meanwhile, and marks what changed on the new one', async () => {
    const { cards, sent } = show()
    const old = within(await card()).getByRole('button', { name: 'Allow Once' })
    Object.assign(cards[0]!, { digest: 'digest-2', changed: ['readers'] })
    fireEvent.click(old)
    expect(await screen.findByText(/Something changed, so this was not sent. Check it again: who will read it./)).toBeVisible()
    expect(cards[0]!.state).toBe('open')
    fireEvent.click(within(await card()).getByRole('button', { name: 'Allow Once' }))
    await waitFor(() => expect(sent('groups.approvals.decide').at(-1)).toMatchObject({ digest: 'digest-2' }))
  })

  it('offers no yes without confirmed readers, nor once it ended', async () => {
    const sample = setup()
    const directory = { session: sample.session } as Directory
    const element = (over: Partial<Card>) => <ApprovalCard card={{ ...sample.card, ...over }} group={sample.group} directory={directory} features={{ known: true, has: () => true, had: () => true }} changed={() => {}} />
    const view = render(element({ audience: { ...sample.card.audience, unconfirmed: true } }))
    expect(button('Allow Once')).toBeDisabled()
    expect(button('Allow for Today')).toBeDisabled()
    expect(button('Reject')).toBeEnabled()
    view.rerender(element({ expires: Date.now() - 1 }))
    expect(screen.getByText('This has ended. Nothing was sent.')).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Allow Once' })).toBeNull()
  })

  it('shows hidden and direction-changing characters as what they are', () => {
    const sample = setup()
    render(<ApprovalCard card={{ ...sample.card, text: 'pay \u202E001\u200B now' }} group={sample.group} directory={{ session: sample.session } as Directory} features={{ known: true, has: () => true, had: () => true }} changed={() => {}} />)
    expect(screen.getByText('pay \uFFFD001\uFFFD now')).toBeVisible()
  })

  it('stays in sight when its question is not among the messages read, and is never shown for another conversation', async () => {
    show({ messageId: 'long-ago' })
    expect(await card()).toBeVisible()
    cleanup()
    show({ conversationId: 'p1' })
    await screen.findByText('They look lovely.')
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)) })
    expect(screen.queryByRole('region', { name: 'Notes needs your OK' })).toBeNull()
  })

  it('can be ended for today, and changing the text sends nothing by itself', async () => {
    const { sent, cards } = show()
    fireEvent.click(within(await card()).getByRole('button', { name: 'Change it' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Answer' }), { target: { value: 'Yes, from 3.' } })
    press('Make a new card')
    expect(await screen.findByText('Yes, from 3.')).toBeVisible()
    expect(sent('groups.approvals.decide')).toEqual([])
    fireEvent.click(within(await card()).getByRole('button', { name: 'Allow for Today' }))
    fireEvent.click(await screen.findByRole('button', { name: 'End now' }))
    await waitFor(() => expect(cards[0]!.state).toBe('ended'))
    expect(sent('groups.approvals.decide')).toEqual([expect.objectContaining({ digest: 'digest-2', decision: 'today' })])
  })
})

it('says that people who join later will read it, where they will', () => {
  expect(willRead({ version: 1, everyone: false, laterReadEarlier: true, bots: [], readers: [{ memberId: 'jo', name: 'Jo', why: 'you' }, { memberId: 'lee', name: 'Lee', why: 'member' }] })).toBe('you, Lee and people who join later')
})
