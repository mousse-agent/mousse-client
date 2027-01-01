// What a bot did for a reply, under its time: the steps, a finished command's result, the settings it changed with Undo,
// and a quote in plain words. Also where the chat stands once a message is sent.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseBotMessage, SessionBots, type BotChatMessage, type ComputerBots, type ListBot } from '../../src/connection/bots'
import { BotChat, quoteOf } from '../../src/ui/bots/BotChat'
import { BotSteps } from '../../src/ui/bots/BotSteps'
import { backgroundOnly, chatRows, endedCommand, settingsUndoneText } from '../../src/ui/bots/botChatShape'
import { quotedAs, quoteLine } from '../../src/ui/bots/quoteWords'
import { fakeFollow } from '../../src/ui/dev/fakeFollow'
import { ToastHost } from '../../src/ui/toast/ToastHost'
import { installMatchMedia } from './helpers'

const BOT: ListBot = { id: 'b1', name: 'Pip', description: '', look: { colour: 'amber', accessory: 'none' }, state: 'idle', stateText: '', unread: 0, createdAt: '2026-11-01T00:00:00.000Z' }
const message = (over: Partial<BotChatMessage>): BotChatMessage => ({ seq: 1, id: 'm1', at: '2026-11-12T10:00:00.000Z', author: 'bot', kind: 'text', text: 'Hello', chips: [], ...over })
const computer = (messages: BotChatMessage[], over: Partial<ComputerBots> = {}) => ({
  ...fakeFollow, chat: async () => ({ messages }), send: vi.fn(async (_id: string, text: string) => message({ seq: 99, id: 'sent', author: 'owner', text })), markRead: async () => undefined, ...over,
}) as unknown as ComputerBots
const show = (bots: ComputerBots) => render(<><BotChat bot={BOT} bots={bots} /><ToastHost /></>)

const RUNNING = { type: 'watcher' as const, watcherId: 'w1', title: 'Copy the photos', command: 'rsync -a camera/ photos/', started: true as const }
const ENDED = { type: 'watcher' as const, watcherId: 'w1', title: 'Copy the photos', command: 'rsync -a camera/ photos/', result: { status: 'done', tail: 'Number of files: 214' } }

beforeEach(() => installMatchMedia())

describe('the steps of a reply', () => {
  const reply = message({
    workedMs: 13_000, text: 'The early bus is best.',
    chips: [{ icon: 'web', text: 'searched the web', highlight: 'lake bus' }, { icon: 'think', text: 'started', highlight: 'Packing list', thread: 't1', said: 'Make a short list.' }],
  })

  it('open under the time, in the order they happened, and close again', async () => {
    show(computer([reply]))
    const time = await screen.findByRole('button', { name: 'Worked for 13s' })
    expect([time.textContent, time.getAttribute('aria-expanded')]).toEqual(['13s', 'false'])
    expect(screen.queryByRole('list')).toBeNull()
    fireEvent.click(time)
    const steps = within(screen.getByRole('list')).getAllByRole('listitem')
    expect(steps.map((step) => step.querySelector('.bot-rail__text')!.textContent)).toEqual(['Searched the web lake bus', 'Started Packing list'])
    expect(time.compareDocumentPosition(steps[0]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(time).toHaveAttribute('aria-expanded', 'true')
  })

  it('a step with more to say opens it on a tap; its thread opens from a button of its own', () => {
    const onOpenThread = vi.fn()
    render(<BotSteps chips={reply.chips} onOpenThread={onOpenThread} />)
    expect(screen.queryByRole('button', { name: /Searched the web/ })).toBeNull()
    expect(screen.queryByText('Sent: Make a short list.')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Started Packing list/ }))
    expect(screen.getByText('Sent: Make a short list.')).toBeInTheDocument()
    expect(onOpenThread).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Open' }))
    expect(onOpenThread).toHaveBeenCalledWith('t1')
  })
})

describe('a background command', () => {
  it('is read with its result, and with nothing made up when the computer sends less', () => {
    const cards = (sent: unknown) => parseBotMessage({ ...message({}), cards: [sent] })!.cards
    expect(cards({ ...ENDED })).toEqual([ENDED])
    expect(cards({ ...RUNNING, result: { tail: 'no status' } })).toEqual([RUNNING])
  })

  it('is a step once it ended, or where an older computer does not say; one that only started is not', () => {
    const older = { type: 'watcher' as const, watcherId: 'w1', title: 'Copy', command: 'cp' }
    expect([ENDED, RUNNING, older].map(endedCommand)).toEqual([true, false, true])
    const alone = (card: typeof ENDED | typeof RUNNING) => message({ text: 'Background: Copy', plainFrom: 0, cards: [card] })
    expect([alone(RUNNING), alone(ENDED)].map(backgroundOnly)).toEqual([true, false])
  })

  it('shows how it ended, and its command and last words on a tap', async () => {
    show(computer([message({ text: 'All copied.', cards: [ENDED], workedMs: 3000 })]))
    fireEvent.click(await screen.findByRole('button', { name: 'Worked for 3s' }))
    const step = screen.getByRole('button', { name: /Ran in the background Copy the photos/ })
    expect(step).toHaveTextContent('Done')
    expect(screen.queryByLabelText('Last output')).toBeNull()
    fireEvent.click(step)
    expect(screen.getByLabelText('Command')).toHaveTextContent('rsync -a camera/ photos/')
    expect(screen.getByLabelText('Last output')).toHaveTextContent('Number of files: 214')
  })

  it('a reply that only started one has no steps to open', async () => {
    show(computer([message({ text: 'Copying now.', cards: [RUNNING], workedMs: 3000 })]))
    await screen.findByText('Copying now.')
    expect(screen.queryByRole('button', { name: /Worked for|Steps/ })).toBeNull()
  })
})

describe('settings the bot changed', () => {
  const change = (name: string) => ({ name, from: 'On', to: 'Off' })
  const line = (over: object = {}) => parseBotMessage({ ...message({ kind: 'notice', text: 'Text size: 14 → 16' }), systemLine: true, cards: [{ type: 'settings', changes: [{ name: 'Text size', from: '14', to: '16' }], undo: true, ...over }] })!

  it('say what each was and is now, and Undo puts them back', async () => {
    const undoSettings = vi.fn(async () => line({ undo: undefined, undone: true }))
    show(computer([line()], { undoSettings }))
    const note = await screen.findByRole('note', { name: 'Settings changed' })
    expect(note).toHaveTextContent('Text size: 14 → 16')
    fireEvent.click(within(note).getByRole('button', { name: 'Undo the change of Text size' }))
    expect(await within(note).findByText('Undone')).toBeInTheDocument()
    expect(undoSettings).toHaveBeenCalledWith('b1', 'm1')
    expect(within(note).queryByRole('button')).toBeNull()
  })

  it('a failed Undo says why and can be tried again', async () => {
    const undoSettings = vi.fn(async () => { throw new Error('The computer is asleep.') })
    show(computer([line()], { undoSettings }))
    const undo = await screen.findByRole('button', { name: 'Undo the change of Text size' })
    fireEvent.click(undo)
    expect(await screen.findByText('The computer is asleep.')).toBeInTheDocument()
    await waitFor(() => expect(undo).toBeEnabled())
  })

  it('folds a long list, and offers no Undo once it cannot be undone', async () => {
    show(computer([line({ undo: undefined, changes: ['A', 'B', 'C', 'D', 'E'].map(change) })], { undoSettings: vi.fn() }))
    const note = await screen.findByRole('note', { name: 'Settings changed' })
    expect(within(note).getAllByText(/On → Off/)).toHaveLength(3)
    fireEvent.click(within(note).getByRole('button', { name: '2 more' }))
    expect(within(note).getAllByText(/On → Off/)).toHaveLength(5)
    expect(within(note).queryByRole('button')).toBeNull()
  })

  it('says what stayed as it was', () => {
    const changes = [change('A'), change('B')]
    expect([settingsUndoneText({ changes }), settingsUndoneText({ changes, left: ['B'] }), settingsUndoneText({ changes, left: ['A', 'B'] })])
      .toEqual(['Undone', 'Undone, except what changed since: B', 'Not undone: changed since'])
    expect(chatRows([line({ left: ['', 3] })], 'Pip').rows).toMatchObject([{ kind: 'system', settings: { undo: true } }])
  })

  it('asks the computer as a person at this phone', async () => {
    const call = vi.fn(async () => ({ message: { ...line({ undo: undefined, undone: true }) } }))
    expect((await new SessionBots(call).undoSettings('b1', 'm1')).cards).toMatchObject([{ undone: true }])
    expect(call).toHaveBeenCalledWith('bots.settings.undo', { botId: 'b1', messageId: 'm1', window: 'person' }, expect.anything())
  })
})

describe('a quote in plain words', () => {
  const line = (text: string, over: object = {}) => quoteLine({ id: 'q', author: 'bot', text, ...over })

  it('keeps the words and leaves out their Markdown', () => {
    expect(line('**1. Take the bus.** [Timetable](https://example.com/bus): `8:10`')).toBe('1. Take the bus. Timetable: 8:10')
    expect(line('2. Pack for wind & rain')).toBe('2. Pack for wind & rain')
    expect(line('I have 3 * 4 apples')).toBe('I have 3 * 4 apples')
    for (const names of ['__init__.py, my_notes.md', "__init__.py, Mia's notes (2).md", '-draft-.md, __init__.py', `__init__.py, __main__.py, ${'x'.repeat(133)}…`]) expect(line(names)).toBe(names)
    // A sentence that ends in a file's name, or was cut after one, is no list of files.
    expect(line('Read __this__ in notes.md')).toBe('Read this in notes.md')
    expect(line('- _First_, look at notes.md')).toBe('First, look at notes.md')
    expect(line(`See notes.md, **then** [the instructions](https://example.com/${'x'.repeat(110)}…`)).toBe('See notes.md, then the instructions…')
  })

  it('keeps every file’s name as it is when the message it quotes is loaded, whatever the name looks like', () => {
    const files = (names: string[], over: Partial<BotChatMessage> = {}) => message({ author: 'owner', text: '', attachments: names.map((name) => ({ name })), ...over })
    const quoted = (names: string[], over?: Partial<BotChatMessage>) => { const of = files(names, over); return quoteLine(quoteOf(of), quotedAs(of)) }
    for (const names of [['_draft_ (2).pdf'], ['__init__.py', '_draft_ (2).pdf'], ['notes *final*.md', '[v2] plan.docx'], ['1. plan.md'], ['`x`.txt', 'a.png']]) expect(quoted(names)).toBe(names.join(', '))
    // Cut in a name, it is the start of those names.
    expect(quoted(['__init__.py', `_draft_ ${'x'.repeat(200)}.pdf`])).toBe(`__init__.py, _draft_ ${'x'.repeat(138)}…`)
    // Pictures alone are photos, as they show in the message, loaded or not.
    expect([quoted(['IMG 1.jpg']), quoted(['a.png', 'b.webp']), line('IMG_2041.jpg'), line('a.png, b.webp')]).toEqual(['photo', '2 photos', 'photo', '2 photos'])
    // A message with words of its own is quoted by those.
    expect(quoted(['a.pdf'], { text: 'Read **this** first' })).toBe('Read this first')
    expect(quotedAs(message({ text: 'Names\n\n_draft_.pdf', plainFrom: 0, attachments: [{ name: '_draft_.pdf' }] }))).toBe('names')
    // A picture beside an applet is not a picture alone: the computer names both.
    const budget = message({ text: '[Applet: Budget]', plainFrom: 0, attachments: [{ name: 'chart.png' }], applets: [{ appletId: 'a1', revisionId: 'r1', title: 'Budget' } as NonNullable<BotChatMessage['applets']>[number]] })
    expect(quoteLine(quoteOf(budget), quotedAs(budget))).toBe('Applet: Budget · chart.png')
  })

  it('keeps a picture’s name that was written or selected as words', () => {
    for (const text of ['logo.png', 'https://example.com/chart.png', 'a.png, b.png']) {
      expect(quoteLine(quoteOf(message({ text })), quotedAs(message({ text })))).toBe(text)
      expect(quoteLine({ id: 'm1', author: 'bot', text }, 'part')).toBe(text)
    }
    // Words selected are as they show, whatever they look like.
    expect(quoteLine({ id: 'm1', author: 'bot', text: '_draft_ (2).pdf' }, 'part')).toBe('_draft_ (2).pdf')
    // The same quote, before and after its message is loaded.
    const quote = { id: 'm1', author: 'bot' as const, text: 'logo.png' }
    expect([quoteLine(quote), quoteLine(quote, 'words'), quoteLine(quote, 1), quoteLine(quote)]).toEqual(['photo', 'logo.png', 'photo', 'photo'])
  })

  it('shows them so in the chat, in a reply and above the message box', async () => {
    const { container } = show(computer([
      message({ id: 'm1', seq: 1, author: 'owner', text: '', attachments: [{ name: '_draft_ (2).pdf' }] }),
      message({ id: 'm2', seq: 2, text: 'Which one is that?' }),
      message({ id: 'm3', seq: 3, author: 'owner', text: 'The newest.', replyTo: { id: 'm1', author: 'owner', text: '_draft_ (2).pdf' } }),
      message({ id: 'm4', seq: 4, text: 'And this?' }),
      // Its message is not loaded: how the words look decides.
      message({ id: 'm5', seq: 5, author: 'owner', text: 'The old one.', replyTo: { id: 'm0', author: 'owner', text: '_old_ plan' } }),
    ]))
    expect((await screen.findByRole('button', { name: 'Replying to your message: _draft_ (2).pdf' })).textContent).toBe('_draft_ (2).pdf')
    expect(screen.getByRole('button', { name: 'Replying to your message: old plan' })).toBeInTheDocument()
    fireEvent.click(within(container.querySelector<HTMLElement>('[data-message-id="m1"]')!).getByRole('button', { name: 'Reply' }))
    const strip = container.querySelector('.bot-replying')!
    expect(strip).toHaveAttribute('aria-label', 'Replying to your message: _draft_ (2).pdf')
    expect(strip.textContent).toBe('_draft_ (2).pdf')
  })

  it('closes what the cut left open', () => {
    const cut = (start: string) => `${start}${'x'.repeat(159 - start.length)}…`
    expect(line(cut('See [the plan](https://example.com/'))).toBe('See the plan…')
    expect(line(cut('**Bold '))).toBe(`Bold ${'x'.repeat(152)}…`)
  })

  it('names pictures and files that came without words, and a message that is gone', () => {
    expect([line('![](a.png)'), line('![](a.png) ![](b.png)'), line(''), line('Hi', { gone: true })]).toEqual(['photo', '2 photos', 'Files', 'This message was removed.'])
  })
})

describe('where the chat stands once a message is sent', () => {
  afterEach(() => vi.restoreAllMocks())

  async function sentFrom(up: number) {
    show(computer([message({ text: 'Earlier' })]))
    await screen.findByText('Earlier')
    const scroller = document.querySelector<HTMLElement>('.m-thread__scroll')!
    const view = { top: 2500 }
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, get: () => 3000 })
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 500 })
    Object.defineProperty(scroller, 'scrollTop', { configurable: true, get: () => view.top, set: (value: number) => { view.top = Math.max(0, Math.min(value, 2500)) } })
    fireEvent.scroll(scroller)
    fireEvent.touchStart(scroller, { touches: [{ clientX: 0, clientY: 100 }] })
    fireEvent.touchMove(scroller, { touches: [{ clientX: 0, clientY: 100 + up }] })
    scroller.scrollTop = 2500 - up
    fireEvent.scroll(scroller)
    fireEvent.touchEnd(scroller, { touches: [] })
    const box = screen.getByRole('textbox', { name: /Message/ })
    fireEvent.change(box, { target: { value: 'And back?' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send' })) })
    await screen.findByText('And back?')
    return scroller.scrollTop
  }

  it('someone who reads further up keeps their place', async () => { expect(await sentFrom(600)).toBe(1900) })
  it('a chat at its end, or just above it, goes to the end', async () => {
    expect(await sentFrom(30)).toBe(2500)
  })
})
