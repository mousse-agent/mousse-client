import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { forgetUnconfirmedSends } from '../../src/ui/groups/ChannelChat'
import { ChannelScreen } from '../../src/ui/groups/ChannelScreen'
import type { GroupPermissionMethod, GroupSummary } from '../../src/ui/groups/contract'
import type { Directory } from '../../src/ui/groups/useGroups'
import { atlasChat, type SampleFile } from './atlasChat'
import { asked, atlasPrivate } from './atlasPrivate'

afterEach(() => {
  cleanup()
  forgetUnconfirmedSends()
})

function setup({ methods, bots = 0, files }: { methods?: GroupPermissionMethod[]; bots?: number; files?: SampleFile[] } = {}) {
  const sample = atlasPrivate(atlasChat({ readers: 'told', files }))
  // More bots in #design, Sam's, named Bot1 and on.
  const extra = Array.from({ length: bots }, (_, n) => ({ botId: `b${n + 1}`, name: `Bot${n + 1}`, ownerMemberId: 'sam', online: true }))
  /** How often what works here was answered, where the test says what that is. */
  let featuresAnswered = 0
  if (methods) {
    const all = sample.request
    sample.session.request = ((method, input) => (method === 'groups.features' ? Promise.resolve({ methods }).finally(() => { featuresAnswered++ }) : all(method, input))) as typeof all
  }
  if (bots) {
    sample.group.bots.push(...extra)
    // Kept on another device: a locked draft for Scout naming every one of them.
    const ids = extra.map(bot => bot.botId)
    sample.drafts.push({ id: 'far', draft: { locked: true, text: ids.map(id => `@Bot${id.slice(1)}`).join(' ') + ' what is left?', mentions: ids, memberIds: [], botIds: ['scout'], audienceVersion: 0 } })
    const served = sample.session.request
    sample.session.request = (async (method, input) => {
      const answer = await served(method, input)
      return method === 'groups.channels.info' ? { ...answer as object, botIds: [...(answer as { botIds: string[] }).botIds, ...extra.map(bot => bot.botId)] } : answer
    }) as typeof served
  }
  const { group, session } = sample
  const directory = (more: object = {}): Directory => ({
    session, sessionVersion: 1, signInCheck: 1, version: 1, groups: [group as GroupSummary], status: 'ready',
    current: () => true, canWrite: () => true, refresh: () => {}, revalidate: async () => undefined, ...more,
  } as Directory)
  const element = (more?: object) => <ChannelScreen directory={directory(more)} summary={group} target={{ groupId: 'atlas', channelId: 'd' }} show={() => {}} reload={() => {}} />
  const view = render(element())
  const sent = (method: string) => sample.calls.filter(call => call.method === method).map(call => call.input as Record<string, unknown>)
  return { ...sample, sent, element, featuresAnswered: () => featuresAnswered, update: (more: object) => act(async () => { view.rerender(element(more)) }) }
}
const box = () => screen.getByRole('textbox', { name: 'Message' })
const write = (text: string) => fireEvent.change(box(), { target: { value: text } })
const send = () => fireEvent.click(screen.getByRole('button', { name: 'Send' }))
const lock = () => screen.getByRole('button', { name: 'Write privately' })
async function lockFor(name: RegExp) {
  await screen.findByRole('button', { name: 'Write privately' })
  fireEvent.click(lock())
  fireEvent.click(screen.getByRole('button', { name: 'Choose' }))
  fireEvent.click(screen.getByRole('switch', { name }))
  fireEvent.click(screen.getByRole('button', { name: 'Done' }))
  await screen.findByText(/^Only you/)
}
const page = () => screen.findByRole('dialog', { name: 'Private conversation' })

describe('the lock', () => {
  it('sends a bot’s name typed out last as words: it reads nothing that the line over the box did not say', async () => {
    const { sent } = setup()
    await lockFor(/^Lee/)
    write('Ask @scout')
    expect(screen.getByRole('option', { name: /^Tag Scout/ })).toBeVisible()
    send()
    await page()
    expect(sent('groups.private.start')).toEqual([expect.objectContaining({ text: 'Ask @scout', mentions: [], botIds: [], memberIds: ['lee'] })])
  })

  it('starts open, names every reader before anything goes, and sends to nobody else', async () => {
    const { sent } = setup()
    await screen.findByText('They look lovely.')
    expect((await screen.findByRole('button', { name: 'Write privately' })).getAttribute('aria-pressed')).toBe('false')
    await lockFor(/^Scout/)
    expect(screen.getByText('Only you, Scout, Sam (Scout’s owner) and Lee (Group owner) can read this.')).toBeVisible()
    write('What did we pay?')
    send()
    expect(within(await page()).getByText('What did we pay?')).toBeVisible()
    expect(sent('groups.private.start')).toEqual([expect.objectContaining({ text: 'What did we pay?', botIds: ['scout'], memberIds: [], audienceVersion: 1 })])
    expect(sent('groups.send')).toEqual([])
    // The next message starts open again.
    fireEvent.click(within(await page()).getByRole('button', { name: 'Back' }))
    expect(lock().getAttribute('aria-pressed')).toBe('false')
  })

  it('warns of a key again when the box opens to the channel, though one was sent privately', async () => {
    const KEY = `sk-${'A'.repeat(48)}`
    const { sent } = setup()
    await lockFor(/^Scout/)
    write(KEY)
    fireEvent.click(screen.getByRole('button', { name: 'Send as is' }))
    const conversation = within(await page())
    expect(sent('groups.private.start')).toEqual([expect.objectContaining({ text: KEY })])
    // A conversation of its own has its own box, and warns there too.
    fireEvent.change(conversation.getByRole('textbox', { name: 'Message' }), { target: { value: KEY } })
    expect(conversation.getByTestId('key-hint')).toHaveTextContent('Whoever reads this message can use it.')
    fireEvent.change(conversation.getByRole('textbox', { name: 'Message' }), { target: { value: '' } })
    fireEvent.click(conversation.getByRole('button', { name: 'Back' }))
    write(KEY)
    expect(screen.getByTestId('key-hint')).toBeVisible()
    write('')
    localStorage.clear()
  })

  it('sends files to the channel only: locked, it says so and keeps them, and nothing goes', async () => {
    const { sent, calls } = setup({ files: [] })
    await screen.findByText('They look lovely.')
    await screen.findByRole('button', { name: 'Attach' })
    await act(async () => { fireEvent.change(screen.getByTestId('composer-file-input'), { target: { files: [new File(['Twenty'], 'Prices.txt', { type: 'text/plain' })] } }) })
    await lockFor(/^Scout/)
    expect(screen.queryByRole('button', { name: 'Attach' })).toBeNull()
    write('For you only')
    send()
    expect(await screen.findByText('Files can’t be sent privately yet.')).toBeVisible()
    expect(box()).toHaveValue('For you only')
    expect(screen.getByRole('button', { name: 'Remove Prices.txt' })).toBeVisible()
    expect([...sent('groups.private.start'), ...sent('groups.send')]).toEqual([])
    // What the channel's details already asked is what says that it takes files.
    expect(calls.filter(call => call.method === 'groups.features')).toHaveLength(1)
  })

  it('asks before words written privately can go to everyone', async () => {
    const { sent } = setup()
    await lockFor(/^Scout/)
    write('A secret')
    fireEvent.click(lock())
    expect(screen.getByText('Everyone in #design will be able to read this.')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Keep private' }))
    expect(lock().getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(lock())
    fireEvent.click(screen.getByRole('button', { name: 'Unlock' }))
    expect(box()).toHaveValue('A secret')
    expect(sent('groups.private.start')).toEqual([])
  })

  it('never falls back to the channel: with nobody chosen, readers not known, or the feature gone, the words stay', async () => {
    const { sent, update } = setup()
    fireEvent.click(await screen.findByRole('button', { name: 'Write privately' }))
    write('A secret')
    send()
    expect(await screen.findByText('Choose a bot or a person first.')).toBeVisible()
    await waitFor(() => expect(box()).toHaveValue('A secret'))
    // What the Group said it can do is out of date: nothing goes until it is read again.
    await update({ permissionsPending: new Set(['atlas']) })
    write('A secret, still')
    send()
    await waitFor(() => expect(box()).toHaveValue('A secret, still'))
    expect(lock().getAttribute('aria-pressed')).toBe('true')
    expect(sent('groups.send')).toEqual([])
    expect(sent('groups.private.start')).toEqual([])
  })

  it('sends the same message again after a lost answer, so it never posts twice', async () => {
    const { state, sent, conversations } = setup()
    await lockFor(/^Scout/)
    write('Once only')
    state.fail = 'timeout'
    send()
    expect(await screen.findByText('This may not have been sent.')).toBeVisible()
    // It may have gone, so it is not offered as a draft.
    expect(screen.queryByRole('button', { name: 'Keep as draft' })).toBeNull()
    state.fail = undefined
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await page()
    const [first, again] = sent('groups.private.start')
    expect(again).toEqual(first)
    expect([...conversations.keys()].filter(id => id !== 'p1')).toHaveLength(1)
  })

  it('stops when the readers changed, names who was added, and sends only after a tap or keeps the draft', async () => {
    const { state, sent } = setup()
    await lockFor(/^Scout/)
    write('For Sam’s bot')
    Object.assign(state, { version: 2, added: 'kim' })
    send()
    expect(await screen.findByText('Kim was added. Nothing was sent. Kim would read this too.')).toBeVisible()
    expect(sent('groups.private.start')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Keep as draft' }))
    await waitFor(() => expect(box()).toHaveValue('For Sam’s bot'))
    expect(lock().getAttribute('aria-pressed')).toBe('true')
    expect(await screen.findByText(/^Only you, Scout, Kim/)).toBeVisible()
    send()
    await page()
    expect(sent('groups.private.start')[1]).toMatchObject({ audienceVersion: 2 })
    expect(sent('groups.send')).toEqual([])
  })

  it('names a bot that was added too, not only the person it brings', async () => {
    const { state } = setup()
    await lockFor(/^Scout/)
    write('For Scout only')
    Object.assign(state, { version: 2, added: 'kim', addedBot: 'notes' })
    send()
    expect(await screen.findByText('Kim and Notes were added. Nothing was sent. Kim and Notes would read this too.')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    expect(screen.queryByText('For Scout only')).toBeNull()
  })

  it('is gone with a sign-out, with what was written', async () => {
    const { state } = setup()
    await lockFor(/^Scout/)
    write('Not for the next person')
    state.fail = 'timeout'
    send()
    await screen.findByText('This may not have been sent.')
    act(() => forgetUnconfirmedSends())
    expect(screen.queryByText('Not for the next person')).toBeNull()
  })
})

describe('mentions in a private message', () => {
  it('are of bots alone: who reads it is said over the box', async () => {
    const { sent } = setup()
    await screen.findByText('They look lovely.')
    const marked = () => [...document.querySelectorAll('.m-composer__marks > mark.is-name')].map(mark => mark.lastChild!.textContent)
    const list = (words: string) => { write(words); return screen.queryAllByRole('option') }
    fireEvent.click(list('@Le')[0]!)
    fireEvent.click(list('@Lee @chan')[0]!)
    expect(marked()).toEqual(['Lee', 'channel'])
    await lockFor(/^Scout/)
    expect(marked()).toEqual([])
    expect(list('@Lee @channel @').map(row => row.getAttribute('aria-label'))).toEqual(['Tag Notes, Kim’s bot', 'Tag Scout, Sam’s bot'])
    fireEvent.click(screen.getByRole('option', { name: /Scout/ }))
    expect(marked()).toEqual(['Scout'])
    send()
    await page()
    expect(sent('groups.private.start')).toEqual([expect.objectContaining({ text: '@Lee @channel @Scout', mentions: ['scout'], botIds: ['scout'], memberIds: [] })])
    expect(Object.keys(sent('groups.private.start')[0]!)).not.toEqual(expect.arrayContaining(['people']))
  })

  // `setup` keeps a private draft on another device naming all 33, which this box takes as it opens: the same words and
  // picks as 33 taps on the suggestions, without racing them.
  const ids = Array.from({ length: 33 }, (_, n) => `b${n + 1}`)
  const text = ids.map(id => `@Bot${id.slice(1)}`).join(' ') + ' what is left?'
  async function ready() {
    await waitFor(() => expect(box()).toHaveValue(text))
    expect(lock().getAttribute('aria-pressed')).toBe('true')
    // Nothing goes until who can read it is known, with the last bot named.
    expect(await screen.findByText(/^Only you, .*\bBot33\b/)).toBeVisible()
  }

  // The bundled client holds a sealed message to its own count: the phone adds none of its own.
  it('does not stop 33 mentions itself: they go to the private send', async () => {
    const { sent } = setup({ bots: 33 })
    await ready()
    send()
    await page()
    expect(sent('groups.private.start')).toEqual([expect.objectContaining({ text })])
    expect([...sent('groups.private.start')[0]!.mentions as string[]].sort()).toEqual([...ids].sort())
    expect(screen.queryByText('Mention up to 32 bots.')).toBeNull()
    expect(sent('groups.send')).toEqual([])
  })

  it('keeps what was written when the client refuses it', async () => {
    const { state, sent } = setup({ bots: 33 })
    await ready()
    state.fail = 'invalid_request'
    send()
    expect(await screen.findByText('This was not sent.')).toBeVisible()
    expect(screen.queryByText('Mention up to 32 bots.')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Keep as draft' }))
    await waitFor(() => expect(box()).toHaveValue(text))
    expect(lock().getAttribute('aria-pressed')).toBe('true')
    expect(sent('groups.private.start')).toHaveLength(1)
    expect(sent('groups.private.start')[0]!.mentions).toHaveLength(33)
    expect(sent('groups.send')).toEqual([])
  })
})

describe('when what the Group can do changes', () => {
  const AUDIENCE_ONLY: GroupPermissionMethod[] = ['groups.audience']
  /** The Group answers `methods` from now on, or fails. */
  function answers(sample: ReturnType<typeof setup>, methods: GroupPermissionMethod[] | { code: string }) {
    const { session, request } = sample
    session.request = ((method, input) => (method !== 'groups.features' ? request(method, input)
      : Array.isArray(methods) ? Promise.resolve({ methods }) : Promise.reject(methods))) as typeof request
  }

  it('keeps a locked draft locked once private conversations are off, and sends it nowhere', async () => {
    const sample = setup()
    await lockFor(/^Scout/)
    write('Still a secret')
    answers(sample, AUDIENCE_ONLY)
    await sample.update({ version: 2 })
    expect(lock().getAttribute('aria-pressed')).toBe('true')
    send()
    await waitFor(() => expect(box()).toHaveValue('Still a secret'))
    expect(screen.getAllByText('Can’t check who may read this right now. What you wrote is saved.').length).toBeGreaterThan(0)
    expect(sample.sent('groups.send')).toEqual([])
    expect(sample.sent('groups.private.start')).toEqual([])
    expect(screen.queryByRole('button', { name: /private repl/ })).toBeNull()
    // Back again: the same draft can go, to those named then.
    answers(sample, [...AUDIENCE_ONLY, 'groups.private.preview', 'groups.private.start', 'groups.private.list', 'groups.private.open', 'groups.private.send'])
    await sample.update({ version: 3 })
    await screen.findByText(/^Only you, Scout/)
    send()
    await page()
    expect(sample.sent('groups.private.start')).toEqual([expect.objectContaining({ text: 'Still a secret' })])
  })

  it('says that it can’t check who may read only once that failed or the phone is offline, and sends nothing while it is checked', async () => {
    const checking = 'Checking who can read this…', cannot = 'Can’t check who may read this right now. What you wrote is saved.'
    const sample = setup()
    const says = () => document.querySelector('.mg-lock-bar [role=status]')!.textContent
    await lockFor(/^Scout/)
    write('Still a secret')
    // The Group changed, and the list is not read again yet: nothing was asked, so nothing failed.
    await sample.update({ permissionsPending: new Set(['atlas']) })
    expect(says()).toBe(checking)
    send()
    await waitFor(() => expect(document.querySelector('.mg-chat__dock')!.textContent!.split(checking)).toHaveLength(3))
    expect(box()).toHaveValue('Still a secret')
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    fireEvent(window, new Event('offline'))
    expect(says()).toBe(cannot)
    online.mockRestore()
    fireEvent(window, new Event('online'))
    expect(says()).toBe(checking)
    // Asked, and it failed.
    const { request } = sample.session
    sample.session.request = ((method, input) => (method === 'groups.private.preview' ? Promise.reject({ code: 'timeout' }) : request(method, input))) as typeof request
    await sample.update({ version: 2 })
    await waitFor(() => expect(says()).toBe(cannot))
    expect(sample.sent('groups.private.start')).toEqual([])
    expect(sample.sent('groups.send')).toEqual([])
  })

  it('is not taken before its Group was asked again: only a message to the channel waits for that', async () => {
    const sample = setup()
    await lockFor(/^Scout/)
    write('Still a secret')
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled()
    // As on every return to the app.
    await sample.update({ status: 'loading' })
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
    expect(box()).toHaveValue('Still a secret')
    expect(sample.sent('groups.private.start')).toEqual([])
    expect(sample.sent('groups.send')).toEqual([])
  })

  it('closes an open private conversation once they are off, with its words', async () => {
    const sample = setup()
    fireEvent.click(await screen.findByRole('button', { name: /private repl/ }))
    expect(within(await page()).getByText(/48 euros/)).toBeVisible()
    answers(sample, AUDIENCE_ONLY)
    await sample.update({ version: 2 })
    await waitFor(() => expect(screen.queryByText(/48 euros/)).toBeNull())
  })

  it('offers nothing while it was never known what works here', async () => {
    const sample = setup()
    cleanup()
    answers(sample, { code: 'timeout' })
    await act(async () => { render(sample.element()) })
    await screen.findByText('They look lovely.')
    expect(screen.queryByRole('button', { name: 'Write privately' })).toBeNull()
    // Who can read it is said in the channel's info, not over its chat.
    expect(screen.queryByText(/who can read this/)).toBeNull()
  })
})

describe('what others see', () => {
  it('offers and shows nothing where the Group lacks any part of it', async () => {
    const { sent, featuresAnswered } = setup({ methods: ['groups.audience', 'groups.private.preview', 'groups.private.start'] })
    await screen.findByText('They look lovely.')
    // What works here was answered, and has landed, before looking for what it would offer.
    await waitFor(() => expect(featuresAnswered()).toBeGreaterThan(0))
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    expect(screen.queryByRole('button', { name: 'Write privately' })).toBeNull()
    expect(screen.queryByText('Private')).toBeNull()
    expect(sent('groups.private.list')).toEqual([])
  })

  it('takes a conversation off the screen once the person may no longer read it', async () => {
    const { conversations, update } = setup()
    fireEvent.click(await screen.findByRole('button', { name: /private repl/ }))
    expect(within(await page()).getByText('48 euros for twenty A3 posters, in September.')).toBeVisible()
    conversations.delete('p1')
    await update({ version: 2 })
    expect(await screen.findByText('This message isn’t available.')).toBeVisible()
    expect(screen.queryByText(/48 euros/)).toBeNull()
  })

  it('keeps an open conversation while the connection is away, with nothing to send', async () => {
    const { session, request, update } = setup()
    fireEvent.click(await screen.findByRole('button', { name: /private repl/ }))
    await page()
    session.request = (async (method, input) => { if (String(method).startsWith('groups.private')) throw { code: 'timeout' }; return request(method, input) }) as typeof request
    await update({ version: 2 })
    expect(await screen.findByText('Could not load messages.')).toBeVisible()
    expect(within(await page()).getByText(/48 euros/)).toBeVisible()
  })
})

describe('the list of a channel’s private conversations', () => {
  const rows = async () => [...(await screen.findByRole('dialog', { name: 'Private conversations' })).querySelectorAll('.mg-private-row')]
  const words = (row: Element) => row.querySelector('.mg-private-row__words > span')!.textContent
  const faces = (row: Element) => [...row.querySelectorAll('.mg-branch__face')].map(face => face.textContent)

  it('names who else is in each, whoever reads along last and with why', async () => {
    const { add } = setup()
    add('p2', undefined, [], ['kim', 'sam'], [])
    add('p3', undefined, [], [], [{ memberId: 'lee', text: '' }])
    fireEvent.click(await screen.findByRole('button', { name: 'Private conversations, 1 unread' }))
    expect((await rows()).map(words)).toEqual(['Scout, Sam (Scout’s owner) and Lee (Group owner)', 'Kim, Sam and Lee (Group owner)', 'Lee (Group owner)'])
    // A bot has its picture, a person their letter.
    expect((await rows()).map(faces)).toEqual([['', 'S', 'L'], ['K', 'S', 'L'], ['L']])
    // The last words where they are told, as by a computer. The phone's own client tells none.
    expect((await rows()).map(row => row.querySelector('.mg-private-row__words > small')?.textContent)).toEqual([expect.stringMatching(/^Scout: .*48 euros/), undefined, undefined])
  })

  it('counts some of those who were chosen when there are many, never who reads along', async () => {
    const { add } = setup()
    add('p2', undefined, ['scout'], ['kim', 'ana', 'ben', 'cem'], [])
    add('p3', undefined, ['scout'], ['kim'], [])
    fireEvent.click(await screen.findByRole('button', { name: 'Private conversations, 1 unread' }))
    const many = (await rows())[1]!
    expect(words(many)).toBe('Scout, Sam (Scout’s owner), Lee (Group owner) and 4 more')
    expect(faces(many)).toHaveLength(3)
    // Four are not many.
    expect(words((await rows())[2]!)).toBe('Scout, Kim, Sam (Scout’s owner) and Lee (Group owner)')
  })

  it('names nobody while the Group has not confirmed who it is', async () => {
    const { update } = setup()
    fireEvent.click(await screen.findByRole('button', { name: 'Private conversations, 1 unread' }))
    await rows()
    await update({ permissionsPending: new Set(['atlas']) })
    expect((await rows()).map(words)).toEqual(['Private conversation'])
    expect((await rows()).map(faces)).toEqual([[]])
  })
})

it('names the bots over an open private conversation', async () => {
  setup()
  fireEvent.click(await screen.findByRole('button', { name: /private repl/ }))
  expect((await within(await page()).findByRole('button', { name: /Can read/ })).textContent).toBe('Can read: you, Sam (Scout’s owner), Lee (Group owner) and Scout')
})

describe('where a request stands', () => {
  it.each([
    ['refused', 'Scout can’t help with that here.'],
    ['other_reader_not_allowed', 'Scout can’t answer that with everyone in this conversation.'],
    ['waiting_for_owner', 'Waiting for Sam.'],
    ['no_answer', 'Scout has no answer to share.'],
    ['cannot_check', 'Can’t check who may read this right now. Your question is saved.'],
    ['bot_away', 'Scout is away. Your question will wait.'],
    ['too_many', 'Scout can’t take more questions from you today.'],
    ['may_have_run', 'This may have gone through. Check before trying again.'],
  ] as const)('says %s in the fixed words', async (notice, words) => {
    const { requests } = setup()
    requests.push(asked({ notice, owner: 'sam', opens: 'p1' }))
    expect(await screen.findByText(words)).toBeVisible()
  })

  it('shows exactly what would be passed on, and confirms that and nothing else, once', async () => {
    const { requests, sent } = setup()
    requests.push(asked({ notice: 'confirm_passing_on', can: ['confirm'], confirm: { digest: 'd1', ability: 'See when I’m free', input: [{ label: 'From', value: 'Thu 9:00' }], receivers: [{ memberId: 'kim', name: 'Kim', why: 'bot_owner' }], toBotId: 'notes', expires: Date.now() + 60_000, as: 'asker' } }))
    const card = await screen.findByRole('region', { name: 'Ask another bot?' })
    expect(within(card).getByText('Scout wants to ask Notes this.')).toBeVisible()
    expect(within(card).getByText('Thu 9:00')).toBeVisible()
    expect(within(card).getByText('These people will see it: Kim (Owner of a bot here).')).toBeVisible()
    fireEvent.click(within(card).getByRole('button', { name: 'Ask' }))
    await waitFor(() => expect(sent('groups.requests.confirm')).toEqual([expect.objectContaining({ digest: 'd1', yes: true })]))
    expect(await screen.findByText('Scout is working on it.')).toBeVisible()
  })

  it('offers no yes where the bot or the people it goes to are not all named, or once it has ended', async () => {
    const { requests, sent } = setup()
    const confirm = { digest: 'd1', ability: 'See when I’m free', input: [{ label: 'From', value: 'Thu\u202e 9:00' }], receivers: [{ memberId: 'kim', name: 'Kim', why: 'bot_owner' as const, botId: 'notes' }], toBotId: 'notes', expires: Date.now() + 60_000, as: 'asker' as const }
    requests.push(
      asked({ messageId: 'd-4', requestId: 'nobody', notice: 'confirm_passing_on', can: ['confirm'], confirm: { ...confirm, receivers: [] } }),
      asked({ messageId: 'd-5', requestId: 'which', notice: 'confirm_passing_on', can: ['confirm'], confirm: { ...confirm, toBotId: 'gone' } }),
      asked({ messageId: 'd-7', requestId: 'over', notice: 'confirm_passing_on', can: ['confirm'], confirm: { ...confirm, expires: 1 } }),
    )
    await waitFor(() => expect(screen.getAllByRole('region', { name: 'Ask another bot?' })).toHaveLength(3))
    const cards = screen.getAllByRole('region', { name: 'Ask another bot?' })
    const ended = cards.find(card => within(card).queryByText('This has ended. Nothing was sent.'))!
    expect(within(ended).queryByRole('button')).toBeNull()
    for (const card of cards.filter(card => card !== ended)) {
      expect(within(card).getByText('Can’t check who will see it right now.')).toBeVisible()
      expect(within(card).getByRole('button', { name: 'Ask' })).toBeDisabled()
      expect(within(card).getByRole('button', { name: 'Don’t ask' })).toBeEnabled()
      // What turns text around is shown for what it is.
      expect(card.textContent).not.toContain('\u202e')
    }
    expect(sent('groups.requests.confirm')).toEqual([])
  })

  it('writes to the owner as a person, never saying what was refused', async () => {
    const { requests, sent } = setup()
    requests.push(asked({ notice: 'refused', owner: 'sam' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Ask Sam' }))
    expect(await screen.findByText('Only you, Sam and Lee (Group owner) can read this.')).toBeVisible()
    expect(box()).toHaveValue('')
    expect(sent('groups.private.start')).toEqual([])
  })
})
