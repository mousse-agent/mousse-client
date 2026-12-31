// A bot that asks like a coworker, on the phone (docs/plans/bot-asks-one-thing.md in the desktop repo): what it asks of
// its own accord waits above the message box, comes into the chat one at a time, and is answered from either place; what
// it says of its own accord is a bubble like any other, and a thread's messages to it fold as another bot's do.
//
// Inputs: opening the chat and coming back to the app with one, several or nothing waiting; a question on screen, or
// scrolled away; a picked row; a tapped answer; one message that asks several, tapped or in words; one the phone can't read the answers of; an older computer.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ComputerSession } from '../../src/connection/types'
import { parseBotMessage, type BotChatMessage } from '../../src/connection/bots'
import { FollowedBot } from '../../src/connection/followedBot'
import { botExchanges, nextAloud, settledQuestionLines, shownText, waitingItems, type BotChatRow } from '../../src/ui/bots/botChatShape'
import { BotQuestions } from '../../src/ui/bots/BotQuestionReplies'
import type { FakeBots } from '../../src/ui/dev/fakeBots'
import { installMatchMedia, renderApp } from './helpers'

beforeEach(() => installMatchMedia())
afterEach(() => vi.restoreAllMocks())

const at = '2026-12-30T10:00:00.000Z'
const said = (seq: number, over: Partial<BotChatMessage> = {}): BotChatMessage => ({ seq, id: `w${seq}`, at, author: 'bot', kind: 'text', text: `Update ${seq} is done.`, chips: [], aside: true, ...over })
const waits = (seq: number, words: string, first: string): BotChatMessage => said(seq, {
  text: `About ${words}\n\n${words}`, waiting: true,
  questions: [{ questionId: `q${seq}`, words, choices: [{ label: first }, { label: 'Later' }], other: true, status: 'open' }],
})

/** One message that asks three questions, as the computer sends it. */
const three = parseBotMessage({
  seq: 50, id: 'w50', at, author: 'bot', kind: 'text', chips: [],
  text: 'I found two.\n\n1. Which flat?\n2. Which day?\n3. What budget?\n\n1. Flat A · Flat B\n2. Saturday · Sunday\n3. £1,900 · £2,100', plainFrom: 'I found two.\n\n1. Which flat?\n2. Which day?\n3. What budget?'.length,
  question: { questionId: 'q1', words: 'Which flat?', choices: [{ label: 'Flat A' }, { label: 'Flat B' }], other: true, status: 'open' },
  questions: [
    { questionId: 'q1', words: 'Which flat?', choices: [{ label: 'Flat A' }, { label: 'Flat B' }], other: true, status: 'open' },
    { questionId: 'q2', words: 'Which day?', choices: [{ label: 'Saturday' }, { label: 'Sunday' }], other: true, status: 'open' },
    { questionId: 'q3', words: 'What budget?', choices: [{ label: '£1,900' }, { label: '£2,100' }], other: true, status: 'open' },
  ],
})!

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
const list = () => screen.queryByRole('region', { name: 'Above the message box' })
/** The questions in it, in sight or behind its count. */
const listed = () => screen.queryAllByRole('group', { name: 'Waiting for you', hidden: true }).map((row) => row.querySelector('.m-box-row__title')?.textContent)
const chat = () => screen.getByRole('log', { name: 'Juno messages' }).textContent

describe('what the bot kept for its owner', () => {
  it('comes up one at a time: opening the chat asks once, coming back to the app asks again', async () => {
    // Every message of the chat is in sight.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 300, 400))
    const bots = await openChat([waits(50, 'Is the tile right?', 'Looks good'), waits(51, 'Keep the old name?', 'Keep it')])
    await waitFor(() => expect(chat()).toContain('Keep the old name?'))
    expect(bots.broughtUp).toEqual([undefined])
    expect(chat()).not.toContain('Is the tile right?')
    // What the bots hold comes first; then the one in the chat is in sight, so the line only counts the other.
    fireEvent.click(within(list()!).getByRole('button', { name: 'Continue' }))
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
    await waitFor(() => expect(listed()).not.toContain('Keep the old name?'))
    // The chat reads question, then answer.
    expect(chat()).toContain('Keep the old name?')
  })

  it('nothing waiting: no line, and no call', async () => {
    const bots = await openChat([said(50)])
    expect(listed()).toEqual([])
    expect(bots.broughtUp).toEqual([])
  })
})

describe('one message that asks several questions', () => {
  const row = (number: number) => screen.queryByRole('group', { name: `Question ${number}` })
  const field = (number: number) => within(row(number)!).getByRole('textbox')
  const answers = (number: number) => within(row(number)!).queryAllByRole('button').map((button) => button.textContent)

  it('shows every one with its own answers, and a tap answers the one it is under', async () => {
    const bots = await openChat([three])
    const answer = vi.spyOn(bots, 'answerQuestion')
    expect([1, 2, 3].map(answers)).toEqual([['Flat A', 'Flat B'], ['Saturday', 'Sunday'], ['£1,900', '£2,100']])
    // The plain copy of the answers is not shown beside the buttons.
    expect(chat()).toContain('What budget?')
    expect(chat()).not.toContain('Saturday · Sunday')
    fireEvent.click(within(row(2)!).getByRole('button', { name: 'Sunday' }))
    await waitFor(() => expect(row(2)).not.toBeInTheDocument())
    expect(answer).toHaveBeenCalledExactlyOnceWith('bot-release', 'q2', { choice: 'Sunday' })
    expect([1, 3].map(answers)).toEqual([['Flat A', 'Flat B'], ['£1,900', '£2,100']])
  })

  it('words typed under one take its row, give it back when emptied, and answer that one alone', async () => {
    const bots = await openChat([{ ...three, questions: three.questions!.map((question) => ({ ...question, questionId: `typed-${question.questionId}` })) }])
    const answer = vi.spyOn(bots, 'answerQuestion')
    const send = vi.spyOn(bots, 'send')
    expect(within(row(2)!).getByRole('textbox', { name: 'Your answer: Which day?' })).toHaveAttribute('placeholder', 'Other…')
    fireEvent.change(field(2), { target: { value: 'Sunday after' } })
    expect(answers(2)).toEqual([''])
    expect(answers(1)).toEqual(['Flat A', 'Flat B'])
    fireEvent.keyDown(field(2), { key: 'Escape' })
    expect(field(2)).toHaveValue('')
    expect(answers(2)).toEqual(['Saturday', 'Sunday'])
    fireEvent.change(field(2), { target: { value: 'Sunday afternoon' } })
    // A touch keyboard's Enter is a new line, as in the message box; the button sends.
    expect(fireEvent.keyDown(field(2), { key: 'Enter' })).toBe(true)
    expect(answer).not.toHaveBeenCalled()
    fireEvent.click(within(row(2)!).getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(row(2)).not.toBeInTheDocument())
    expect(answer).toHaveBeenCalledExactlyOnceWith('bot-release', 'typed-q2', { text: 'Sunday afternoon' })
    expect(answers(1)).toEqual(['Flat A', 'Flat B'])
    expect(answers(3)).toEqual(['£1,900', '£2,100'])
    // The message box was never part of it.
    expect(send).not.toHaveBeenCalled()
    expect(screen.getByPlaceholderText('Message Juno')).toHaveValue('')
  })

  it('is one item of the list: how many it still asks, and the last one in its own words with its answer', () => {
    expect(waitingItems([three])).toMatchObject([{ id: 'w50', words: '3 questions' }])
    expect(waitingItems([three])[0]).not.toHaveProperty('answer')
    const last = { ...three, questions: three.questions!.map((question, index) => (index < 2 ? { ...question, status: 'answered' as const } : question)) }
    expect(waitingItems([last])).toMatchObject([{ words: 'What budget?', questionId: 'q3', answer: '£1,900' }])
  })

  it('settled ones share a line for each way they ended, by number unless it is all of them', () => {
    const ended = (...over: Array<Partial<NonNullable<BotChatMessage['questions']>[number]>>) => settledQuestionLines(three.questions!.map((question, index) => ({ ...question, status: 'answered' as const, ...over[index] })))
    expect(ended({ skipped: true }, { skipped: true }, { skipped: true })).toEqual(['Skipped'])
    expect(ended({}, { skipped: true }, { skipped: true })).toEqual(['2 and 3 · Skipped'])
    expect(ended({ status: 'open' }, { status: 'defaulted', answer: 'Sunday' }, { skipped: true })).toEqual(['2 · No answer · went with Sunday', '3 · Skipped'])
    expect(ended()).toEqual([])
  })

  it('one whose answers are in the text alone keeps that text, and takes words', () => {
    const text = 'Which one?\n\n1. A long option'
    const message = parseBotMessage({ seq: 1, id: 'm', at, author: 'bot', kind: 'text', text, plainFrom: 'Which one?'.length, question: { questionId: 'q', choices: [], other: true, status: 'open' } })!
    expect(message.questions).toHaveLength(1)
    expect(shownText(message)).toBe(text)
  })
})

it('words not sent yet are under their question again after leaving the chat', () => {
  const [question] = waits(1, 'Kept?', 'Yes').questions!
  const shown = render(<BotQuestions questions={[question!]} onAnswer={async () => false} />)
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Only for' } })
  shown.unmount()
  render(<BotQuestions questions={[question!]} onAnswer={async () => false} />)
  expect(screen.getByRole('textbox')).toHaveValue('Only for')
})

it('Enter sends the words from a keyboard beside a mouse, and Shift+Enter does not', () => {
  installMatchMedia((query) => query === '(pointer: fine)')
  const onAnswer = vi.fn(async () => true)
  render(<BotQuestions questions={waits(2, 'Fine?', 'Yes').questions!} onAnswer={onAnswer} />)
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Not yet' } })
  fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter', shiftKey: true })
  expect(onAnswer).not.toHaveBeenCalled()
  fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' })
  expect(onAnswer).toHaveBeenCalledExactlyOnceWith('q2', { text: 'Not yet' })
})

describe('the list above the message box', () => {
  it('has what the chat asked before what it has not yet, the newest first, each with its likeliest answer', () => {
    const shown = { ...waits(3, 'Shown?', 'Yes'), waiting: undefined }
    expect(waitingItems([waits(1, 'Old?', 'A'), shown, waits(9, 'New?', 'B')]).map(({ words, answer, listed }) => [words, answer, listed]))
      .toEqual([['Shown?', 'Yes', false], ['New?', 'B', true], ['Old?', 'A', true]])
  })

  it('one whose answers this phone can not read is still there, in its opening line', () => {
    const { questions: _questions, ...rest } = waits(1, 'Pick?', 'A')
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
    model.apply(change({ ...up, seq: 7, questions: [{ ...up.questions![0]!, status: 'answered' }] }) as never)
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
    model.apply(change({ ...up, questions: [{ ...up.questions![0]!, status: 'answered' }] }) as never)
    model.put([up])
    expect(now()).toEqual({ messages: ['w1', 'w2'], open: undefined })
  })

  it('does not jump back to an old one that was let go: its place comes with the older messages', async () => {
    const old = { ...waits(3, 'Right?', 'Yes'), waiting: undefined }
    const { model, now } = follow()
    model.apply(page([said(9), said(10)], [waits(3, 'Right?', 'Yes')]) as never)
    model.apply(change({ ...old, questions: [{ ...old.questions![0]!, status: 'withdrawn' }] }) as never)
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
