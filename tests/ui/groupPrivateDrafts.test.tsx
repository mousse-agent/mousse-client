import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { forgetUnconfirmedSends } from '../../src/ui/groups/ChannelChat'
import { ChannelScreen } from '../../src/ui/groups/ChannelScreen'
import type { GroupSummary } from '../../src/ui/groups/contract'
import type { PrivateDraftBody } from '../../src/ui/groups/groupPrivateDrafts'
import { RolesAndBots } from '../../src/ui/groups/RolesAndBots'
import type { Directory } from '../../src/ui/groups/useGroups'
import { atlasChat } from './atlasChat'
import { atlasPermissions } from './atlasPermissions'
import { atlasPrivate } from './atlasPrivate'

beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }) })
afterEach(() => { cleanup(); forgetUnconfirmedSends(); vi.useRealTimers() })

function setup(sample = atlasPrivate(atlasChat({ readers: 'told' }))) {
  const { group, session, calls } = sample
  let version = 1
  const directory = (more: object = {}): Directory => ({
    session: { ...session, manage: true }, sessionVersion: 1, signInCheck: 1, version, groups: [group as GroupSummary], status: 'ready',
    current: () => true, canWrite: () => true, refresh: () => {}, revalidate: async () => undefined, ...more,
  } as Directory)
  const element = (more?: object) => <ChannelScreen directory={directory(more)} summary={group} target={{ groupId: 'atlas', channelId: 'd' }} show={() => {}} reload={() => {}} />
  const view = render(element())
  const saves = () => calls.filter(call => call.method === 'groups.private.drafts.save').map(call => call.input as { opId: string; replaces: string | null; draft: PrivateDraftBody | null })
  return { ...sample, saves, sent: (method: string) => calls.filter(call => call.method === method).map(call => call.input as Record<string, unknown>),
    again: () => act(async () => { version++; view.rerender(element()) }) }
}
const box = () => screen.getByRole('textbox', { name: 'Message' })
const write = (text: string) => fireEvent.change(box(), { target: { value: text } })
const wait = (ms = 800) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const lock = () => screen.getByRole('button', { name: 'Write privately' })
async function lockForScout() {
  fireEvent.click(await screen.findByRole('button', { name: 'Write privately' }))
  fireEvent.click(screen.getByRole('button', { name: 'Choose' }))
  fireEvent.click(screen.getByRole('switch', { name: /^Scout/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Done' }))
  await screen.findByText(/^Only you/)
}
const other = (text: string, more: Partial<PrivateDraftBody> = {}): PrivateDraftBody => ({ locked: true, text, mentions: [], memberIds: [], botIds: ['scout'], audienceVersion: 0, ...more })
const elsewhere = () => screen.queryAllByRole('group', { name: 'Private draft from another device' })

describe('a locked draft', () => {
  it('is kept for the other devices while it is locked, and never while it is open', async () => {
    const { saves, drafts } = setup()
    await screen.findByRole('button', { name: 'Write privately' })
    write('Said to everyone')
    await wait()
    expect(saves()).toEqual([])
    write('')
    await lockForScout()
    write('For Scout')
    await wait()
    expect(drafts.map(one => one.draft)).toEqual([other('For Scout')])
    write('For Scout alone')
    await wait()
    expect(drafts.map(one => one.draft.text)).toEqual(['For Scout alone'])
    // Unlocked: it is for everybody now, and no longer kept as private.
    fireEvent.click(lock())
    fireEvent.click(screen.getByRole('button', { name: 'Unlock' }))
    await wait()
    expect(drafts).toEqual([])
    write('For Scout alone, and all')
    await wait()
    expect(saves().at(-1)!.draft).toBeNull()
  })

  it('comes from another device into an empty box, locked, with its bot, and goes from there', async () => {
    const sample = atlasPrivate(atlasChat({ readers: 'told' }))
    sample.drafts.push({ id: 'far', draft: other('@Notes what is left?', { mentions: ['notes'], botIds: [] }) })
    const { sent, drafts } = setup(sample)
    await waitFor(() => expect(box()).toHaveValue('@Notes what is left?'))
    expect(lock()).toHaveAttribute('aria-pressed', 'true')
    expect(await screen.findByText(/^Only you, Notes, Kim/)).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByRole('dialog', { name: 'Private conversation' })
    expect(sent('groups.private.start')).toEqual([expect.objectContaining({ mentions: ['notes'], botIds: ['notes'] })])
    expect(sent('groups.send')).toEqual([])
    await wait()
    expect(drafts).toEqual([])
  })

  it('never joins or replaces what is being written here, and keeps both', async () => {
    const { drafts, again } = setup()
    await lockForScout()
    write('Mine')
    await wait()
    drafts.push({ id: 'far', draft: other('Theirs', { botIds: ['notes'] }) })
    await again()
    await waitFor(() => expect(elsewhere()).toHaveLength(1))
    expect(within(elsewhere()[0]!).getByText('Theirs')).toBeVisible()
    expect(box()).toHaveValue('Mine')
    expect(within(elsewhere()[0]!).getByRole('button', { name: 'Open' })).toBeDisabled()
    expect(drafts.map(one => one.draft.text).sort()).toEqual(['Mine', 'Theirs'])
    // Only the one named goes.
    fireEvent.click(within(elsewhere()[0]!).getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(drafts.map(one => one.draft.text)).toEqual(['Mine']))
    expect(box()).toHaveValue('Mine')
  })

  it('does not go over an open draft, and does not take its words', async () => {
    const sample = atlasPrivate(atlasChat({ readers: 'told' }))
    const { drafts, again } = setup(sample)
    await screen.findByRole('button', { name: 'Write privately' })
    write('Said to everyone')
    drafts.push({ id: 'far', draft: other('Private') })
    await again()
    await waitFor(() => expect(elsewhere()).toHaveLength(1))
    expect(box()).toHaveValue('Said to everyone')
    expect(lock()).toHaveAttribute('aria-pressed', 'false')
    write('')
    await waitFor(() => expect(within(elsewhere()[0]!).getByRole('button', { name: 'Open' })).toBeEnabled())
    fireEvent.click(within(elsewhere()[0]!).getByRole('button', { name: 'Open' }))
    await waitFor(() => expect(box()).toHaveValue('Private'))
    expect(lock()).toHaveAttribute('aria-pressed', 'true')
  })

  it('sends the very same edit again after a lost answer, and then what was written since', async () => {
    const { state, saves, drafts } = setup()
    await lockForScout()
    state.lose = 'groups.private.drafts.save'
    write('One')
    await wait()
    write('One and two')
    state.lose = undefined
    await wait(2000)
    const [first, again, next] = saves()
    expect(again).toEqual(first)
    expect(next).toMatchObject({ replaces: first!.opId, draft: { text: 'One and two' } })
    expect(drafts.map(one => one.draft.text)).toEqual(['One and two'])
  })

  it('leaves the box when it was sent on another device, but not what was changed here since', async () => {
    const { drafts, again } = setup()
    await lockForScout()
    write('Sent from the computer')
    await wait()
    drafts.length = 0
    await again()
    await waitFor(() => expect(box()).toHaveValue(''))
    expect(lock()).toHaveAttribute('aria-pressed', 'false')
    await lockForScout()
    write('First')
    await wait()
    drafts.length = 0
    write('First, and more')
    await again()
    await wait()
    expect(box()).toHaveValue('First, and more')
    expect(drafts.map(one => one.draft.text)).toEqual(['First, and more'])
  })

  it('is kept while a send has no answer, and tells nothing after a sign-out', async () => {
    const { state, drafts, saves } = setup()
    await lockForScout()
    write('May have gone')
    await wait()
    state.fail = 'timeout'
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByText('This may not have been sent.')
    await wait()
    expect(drafts.map(one => one.draft.text)).toEqual(['May have gone'])
    const before = saves().length
    act(() => forgetUnconfirmedSends())
    cleanup()
    await wait()
    expect(saves().slice(before).filter(edit => edit.draft)).toEqual([])
  })
})

describe('a private conversation', () => {
  const open = async () => {
    fireEvent.click(await screen.findByRole('button', { name: /private repl/ }))
    return within(await screen.findByRole('dialog', { name: 'Private conversation' }))
  }

  it('has a draft of its own, that never shows in the channel', async () => {
    const { drafts } = setup()
    const page = await open()
    fireEvent.change(page.getByRole('textbox', { name: 'Message' }), { target: { value: 'And in October?' } })
    await wait()
    expect(drafts.map(one => one.draft)).toEqual([expect.objectContaining({ conversationId: 'p1', text: 'And in October?' })])
    fireEvent.click(page.getByRole('button', { name: 'Back' }))
    await waitFor(() => expect(box()).toHaveValue(''))
    expect(elsewhere()).toEqual([])
    expect((await open()).getByRole('textbox', { name: 'Message' })).toHaveValue('And in October?')
  })

  it('brings words to the channel only into its box, after one line on who reads them', async () => {
    const { sent } = setup()
    const page = await open()
    fireEvent.click(page.getAllByRole('button', { name: /^Select message/ })[1]!)
    fireEvent.click(screen.getByRole('button', { name: 'More' }))
    fireEvent.click(screen.getByRole('button', { name: 'Bring to the channel' }))
    expect(screen.getByText('Everyone who can read #design will be able to read this, and people added later.')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Put in the message box' }))
    await waitFor(() => expect(screen.getByRole('list', { name: 'Replying to' })).toHaveTextContent('Scout: 48 euros for twenty A3 posters, in September.'))
    expect(box()).toHaveValue('')
    expect(lock()).toHaveAttribute('aria-pressed', 'false')
    expect(sent('groups.send')).toEqual([])
  })

  it('does not put them into a box that is locked for somebody else', async () => {
    setup()
    await lockForScout()
    write('For Scout')
    const page = await open()
    fireEvent.click(page.getAllByRole('button', { name: /^Select message/ })[1]!)
    fireEvent.click(screen.getByRole('button', { name: 'More' }))
    fireEvent.click(screen.getByRole('button', { name: 'Bring to the channel' }))
    fireEvent.click(screen.getByRole('button', { name: 'Put in the message box' }))
    expect(await screen.findByText('Your message box in #design holds something private. Send or remove that first.')).toBeVisible()
    fireEvent.click(page.getByRole('button', { name: 'Back' }))
    await waitFor(() => expect(box()).toHaveValue('For Scout'))
  })

  it('names whom an added bot brings along, and adds for the readers that were shown', async () => {
    const { sent, conversations } = setup()
    const page = await open()
    fireEvent.click(await page.findByRole('button', { name: 'Add people' }))
    expect(screen.getByText('They read only what comes after. What was written before stays closed to them.')).toBeVisible()
    fireEvent.click(screen.getByRole('switch', { name: /^Notes/ }))
    expect(await screen.findByText('Kim (Notes’s owner) and Notes will read this from now on.')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Add people' })).toBeNull())
    expect(sent('groups.private.people')).toEqual([expect.objectContaining({ conversationId: 'p1', memberIds: [], botIds: ['notes'], audienceVersion: 1 })])
    expect(conversations.get('p1')!.conversation.audience.bots.map(bot => bot.botId)).toEqual(['scout', 'notes'])
  })
})

it('shows what a bot did without anybody’s words, page by page, naming what it did and never by ID', async () => {
  const { session, group } = atlasPermissions(atlasPrivate(atlasChat({ readers: 'told' })))
  const directory = { session, sessionVersion: 1, signInCheck: 1, version: 1, groups: [group], status: 'ready' } as unknown as Directory
  render(<RolesAndBots directory={directory} group={group} />)
  fireEvent.click(await screen.findByRole('button', { name: /^Notes/ }))
  fireEvent.click(await screen.findByRole('button', { name: 'What it did' }))
  const sheet = within(await screen.findByRole('dialog', { name: 'What it did' }))
  expect((await sheet.findAllByRole('listitem')).map(item => item.textContent!.replace(/ · [^·]*\d:\d\d[^·]*$/, ''))).toEqual([
    // From the bot's rights, by their own name.
    'You: Create eventsAnswered',
    // No longer in them: the computer's words for a known ID.
    'Lee: Answer from private notesSent with an OK',
  ])
  fireEvent.click(sheet.getByRole('button', { name: 'Earlier' }))
  await waitFor(() => expect(sheet.getAllByRole('listitem')).toHaveLength(3))
  expect(sheet.getAllByRole('listitem')[2]).toHaveTextContent(/Former member: Something it could do thenRefused .* by Notes and Scout/)
  expect(sheet.getAllByRole('listitem').map(item => item.textContent).join()).not.toMatch(/private_answers|weather_report|: event\b/)
  expect(sheet.queryByRole('button', { name: 'Earlier' })).toBeNull()
})
