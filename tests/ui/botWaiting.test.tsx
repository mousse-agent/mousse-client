// A bot that asks like a coworker, on the phone (docs/plans/bot-asks-one-thing.md in the desktop repo): what it asks of
// its own accord waits above the message box, comes into the chat one at a time, and is answered from either place; what
// it says of its own accord is a bubble like any other, and a thread's messages to it fold as another bot's do.
//
// Inputs: opening the chat and coming back to the app with one, several or nothing waiting; a question on screen, or
// scrolled away; a picked row; a tapped answer; one the phone can't read the answers of; an older computer.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import type { ComputerSession } from '../../src/connection/types'
import { parseBotMessage, type BotChatMessage } from '../../src/connection/bots'
import { FollowedBot } from '../../src/connection/followedBot'
import { botExchanges, nextAloud, waitingItems, type BotChatRow } from '../../src/ui/bots/botChatShape'
import type { FakeBots } from '../../src/ui/dev/fakeBots'
import { installMatchMedia, renderApp } from './helpers'

beforeEach(() => installMatchMedia())
afterEach(() => vi.restoreAllMocks())

const at = '2026-12-30T10:00:00.000Z'
const said = (seq: number, over: Partial<BotChatMessage> = {}): BotChatMessage => ({ seq, id: `w${seq}`, at, author: 'bot', kind: 'text', text: `Update ${seq} is done.`, chips: [], aside: true, ...over })
const waits = (seq: number, words: string, first: string): BotChatMessage => said(seq, {
  text: `About ${words}\n\n${words}`, waiting: true,
  question: { questionId: `q${seq}`, words, choices: [{ label: first }, { label: 'Later' }], other: true, status: 'open' },
})

/** Juno's chat, opened with `messages` after what the demo has. */
async function openChat(messages: BotChatMessage[]): Promise<FakeBots> {
  const { connection } = renderApp({ signedIn: true, routes: [{ name: 'home' }] })
  await waitFor(() => expect((connection as unknown as { lastSession?: ComputerSession }).lastSession).toBeDefined())
  const { bots } = (connection as unknown as { lastSession: ComputerSession & { bots: FakeBots } }).lastSession
  ;(bots as unknown as { find(id: string): { messages: BotChatMessage[] } }).find('bot-release').messages.push(...messages)
  fireEvent.click(await screen.findByRole('tab', { name: 'Bots' }))
  fireEvent.click((await screen.findAllByText('Juno'))[0]!)
  await screen.findByPlaceholderText('Message Juno')
  await waitFor(() => expect(document.querySelectorAll('.bot-msg').length).toBeGreaterThan(0))
  return bots
}
const list = () => screen.queryByRole('region', { name: 'Waiting for you' })
const chat = () => screen.getByRole('log', { name: 'Juno messages' }).textContent

describe('what the bot kept for its owner', () => {
  it('comes up one at a time: opening the chat asks once, coming back to the app asks again', async () => {
    // Every message of the chat is in sight.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 300, 400))
    const bots = await openChat([waits(50, 'Is the tile right?', 'Looks good'), waits(51, 'Keep the old name?', 'Keep it')])
    await waitFor(() => expect(chat()).toContain('Keep the old name?'))
    expect(bots.broughtUp).toEqual([undefined])
    expect(chat()).not.toContain('Is the tile right?')
    // The one in the chat is in sight, so the line only counts the other.
    await waitFor(() => expect(list()).toHaveTextContent('1 more waiting for you'))
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    await waitFor(() => expect(bots.broughtUp).toEqual([undefined, undefined]))
  })

  it('a picked one closes the list and comes into the chat; its button answers it without that', async () => {
    const bots = await openChat([waits(50, 'Is the tile right?', 'Looks good'), waits(51, 'Keep the old name?', 'Keep it'), waits(52, 'Ship it?', 'Ship')])
    await waitFor(() => expect(bots.broughtUp).toEqual([undefined]))
    fireEvent.click(within(list()!).getByRole('button', { expanded: false }))
    fireEvent.click(within(list()!).getByRole('button', { name: 'Is the tile right?' }))
    await waitFor(() => expect(chat()).toContain('Is the tile right?'))
    expect(bots.broughtUp).toEqual([undefined, 'w50'])
    expect(within(list()!).queryByRole('button', { expanded: true })).not.toBeInTheDocument()

    fireEvent.click(within(list()!).getByRole('button', { expanded: false }))
    fireEvent.click(within(list()!).getByRole('button', { name: 'Keep it' }))
    await waitFor(() => expect(within(list()!).queryByText('Keep the old name?')).not.toBeInTheDocument())
    // The chat reads question, then answer.
    expect(chat()).toContain('Keep the old name?')
  })

  it('nothing waiting: no line, and no call', async () => {
    const bots = await openChat([said(50)])
    expect(list()).not.toBeInTheDocument()
    expect(bots.broughtUp).toEqual([])
  })
})

describe('the list above the message box', () => {
  it('has what the chat asked before what it has not yet, the newest first, each with its likeliest answer', () => {
    const shown = { ...waits(3, 'Shown?', 'Yes'), waiting: undefined }
    expect(waitingItems([waits(1, 'Old?', 'A'), shown, waits(9, 'New?', 'B')]).map(({ words, answer, listed }) => [words, answer, listed]))
      .toEqual([['Shown?', 'Yes', false], ['New?', 'B', true], ['Old?', 'A', true]])
  })

  it('one whose answers this phone can not read is still there, in its opening line', () => {
    const { question: _question, ...rest } = waits(1, 'Pick?', 'A')
    expect(waitingItems([{ ...rest, text: 'Two **questions** from Build.\n\n1. …' }])).toEqual([{ id: 'w1', words: 'Two questions from Build.', listed: true }])
  })
})

it('a voice chat says what is asked during it one at a time, the next once the last is answered', () => {
  const [old, first, second] = [waits(1, 'Old?', 'Yes'), waits(2, 'First?', 'Yes'), waits(3, 'Second?', 'Yes')] as const
  const before = new Set([old.id])
  expect(nextAloud({ before }, [old])).toBeUndefined()
  expect(nextAloud({ before }, [old, first, second])).toBe('w2')
  const { waiting: _waiting, ...said } = first
  expect(nextAloud({ before, said: 'w2' }, [old, second, { ...said, seq: 9 }])).toBeUndefined()
  expect(nextAloud({ before, said: 'w2' }, [old, second])).toBe('w3')
  // The computer could not be reached for it: it is said once it can, not skipped with all after it.
  expect(nextAloud({ before, said: 'w2' }, [old, first, second])).toBe('w2')
})

describe('the followed chat', () => {
  const page = (messages: BotChatMessage[], open?: BotChatMessage[]) => ({ full: { page: { messages, ...(open ? { open } : {}) } }, at: { run: 'r', seq: 0 } })
  const change = (message: unknown) => ({ changes: [{ type: 'bots.message', data: { botId: 'b', message } }], at: { run: 'r', seq: 1 } })
  const follow = () => {
    let now: { messages?: string[]; open?: string[] } = {}
    const model = new FollowedBot('b')
    model.add((shown) => { now = { messages: shown.messages?.map(({ id }) => id), open: shown.open?.map(({ id }) => id) } })
    return { model, now: () => now }
  }

  it('keeps one that waits off the chat until it is brought up, and lets it go once it is answered', () => {
    const { model, now } = follow()
    model.apply(page([said(1)], []) as never)
    model.apply(change(waits(2, 'Right?', 'Yes')) as never)
    expect(now()).toEqual({ messages: ['w1'], open: ['w2'] })
    const { waiting: _waiting, ...up } = waits(2, 'Right?', 'Yes')
    model.apply(change({ ...up, seq: 7 }) as never)
    expect(now()).toEqual({ messages: ['w1', 'w2'], open: ['w2'] })
    model.apply(change({ ...up, seq: 7, question: { ...up.question!, status: 'answered' } }) as never)
    expect(now()).toEqual({ messages: ['w1', 'w2'], open: undefined })
  })

  it('takes what is open from the page, however old, and from its messages on an older computer', () => {
    const { model, now } = follow()
    const { waiting: _waiting, ...asked } = waits(2, 'Right?', 'Yes')
    model.apply(page([said(9)], [asked]) as never)
    expect(now()).toEqual({ messages: ['w9'], open: ['w2'] })
    model.apply(page([asked, said(9)]) as never)
    expect(now().open).toEqual(['w2'])
    // A page that had no room for all of `open` still shows this one.
    model.apply(page([asked, said(9)], [waits(3, 'New?', 'Yes')]) as never)
    expect(now().open?.sort()).toEqual(['w2', 'w3'])
  })

  it('does not ask again what was answered before the call that brought it up said so', () => {
    const { model, now } = follow()
    model.apply(page([said(1)], [waits(2, 'Right?', 'Yes')]) as never)
    const { waiting: _waiting, ...rest } = waits(2, 'Right?', 'Yes')
    const up = { ...rest, seq: 7 }
    model.put([up])
    expect(now()).toEqual({ messages: ['w1', 'w2'], open: ['w2'] })
    model.apply(change({ ...up, question: { ...up.question!, status: 'answered' } }) as never)
    model.put([up])
    expect(now()).toEqual({ messages: ['w1', 'w2'], open: undefined })
  })

  it('does not jump back to an old one that was let go: its place comes with the older messages', async () => {
    const old = { ...waits(3, 'Right?', 'Yes'), waiting: undefined }
    const { model, now } = follow()
    model.apply(page([said(9), said(10)], [waits(3, 'Right?', 'Yes')]) as never)
    model.apply(change({ ...old, question: { ...old.question!, status: 'withdrawn' } }) as never)
    expect(now()).toEqual({ messages: ['w9', 'w10'], open: undefined })
    const before: number[] = []
    await model.loadOlder(async (seq) => { before.push(seq); return { messages: [said(1), said(2), old, said(4)] } })
    expect(before).toEqual([9])
    expect(now().messages).toEqual(['w1', 'w2', 'w3', 'w4', 'w9', 'w10'])
  })
})

describe('what the bot says of its own accord', () => {
  it('is a bubble with all its words and its steps, in one run with the answer above it', async () => {
    const text = 'The **V15** is cheapest.\n\nIt is £399.'
    await openChat([said(50, { aside: undefined }), said(51, { text, chips: [{ icon: 'search', text: 'searched the web' }] }), said(52)])
    const bubble = (id: string) => document.querySelector<HTMLElement>(`.bot-msg[data-message-id="${id}"]`)!
    expect(bubble('w51')).toHaveTextContent('The V15 is cheapest.It is £399.')
    expect(within(bubble('w51')).getByRole('button', { name: 'Steps' })).toBeInTheDocument()
    expect(['w50', 'w51', 'w52'].map((id) => bubble(id).classList.contains('is-group-start'))).toEqual([true, false, false])
    // The run says its time once, under its last bubble.
    expect(bubble('w51').nextElementSibling).toBe(bubble('w52'))
    expect(bubble('w52').nextElementSibling).toHaveClass('bot-group-time')
  })

  it('a thread\'s messages to the bot fold behind its name, as another bot\'s do', () => {
    const message = parseBotMessage({ seq: 1, id: 'bm_wake_threadmsg_1', at, author: 'bot', kind: 'text', text: 'Phase 2 is up.', chips: [], aside: true, fromThread: { threadId: 't1', title: 'Tracker build' } })!
    const row = (message: BotChatMessage): BotChatRow => ({ kind: 'message', message })
    const rows = [row(message), row({ ...message, id: 'bm_wake_threadmsg_2', seq: 2 }), row(said(3))]
    expect(botExchanges(rows, [])).toMatchObject([{ start: 0, end: 2, senders: [{ name: 'Tracker build', threadId: 't1' }] }])
  })
})
