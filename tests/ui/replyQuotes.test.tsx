import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { installMatchMedia, renderApp } from './helpers'
import type { FakeMousseConnection } from '../../src/ui/dev/fakeConnection'
import { expandQuotes, leadingReply, loadDraftQuotes, quoteSourcesOf, quotesOfMessage, registerQuote, resetQuoteRegistry, saveDraftQuotes, splitSentQuotes } from '../../src/ui/lib/composerQuotes'
import { placeReplyButton } from '../../src/ui/components/SelectionReplyButton'
import { ShowQuotedContext, WithSentQuotes } from '../../src/ui/components/SentQuotes'
import { quotedRanges } from '../../src/ui/lib/quotePlace'
import { currentToasts } from '../../src/ui/toast/toastStore'

function memoryStorage(): Storage {
  const entries = new Map<string, string>()
  return {
    get length() { return entries.size },
    key: (index) => [...entries.keys()][index] ?? null,
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => void entries.set(key, String(value)),
    removeItem: (key) => void entries.delete(key),
    clear: () => entries.clear(),
  }
}

const rect = (top: number, left = 20, width = 200, height = 20) => ({ top, bottom: top + height, left, right: left + width, width, height, x: left, y: top, toJSON: () => ({}) })

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage())
  resetQuoteRegistry()
  installMatchMedia()
  // jsdom lays nothing out: a selection sits on one line near the top of a tall view.
  Range.prototype.getClientRects = function getClientRects() { return [rect(100)] as unknown as DOMRectList }
  Range.prototype.getBoundingClientRect = function getBoundingClientRect() { return rect(100) as DOMRect }
  Element.prototype.scrollIntoView = vi.fn()
  const box = Element.prototype.getBoundingClientRect
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    return this.hasAttribute('data-quote-source') ? rect(0, 0, 400, 800) as DOMRect : box.call(this)
  })
})
afterEach(() => {
  window.getSelection()?.removeAllRanges()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** Selects `words` (the `nth` place of them in one run of text) inside `container`, as a long press and the handles would. */
function select(container: HTMLElement, words: string, nth = 0) {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    let at = node.textContent!.indexOf(words)
    for (let left = nth; left > 0 && at >= 0; left -= 1) at = node.textContent!.indexOf(words, at + 1)
    if (at < 0) continue
    const range = document.createRange()
    range.setStart(node, at)
    range.setEnd(node, at + words.length)
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    act(() => { document.dispatchEvent(new Event('selectionchange')) })
    return
  }
  throw new Error(`"${words}" is not on screen`)
}

async function replyToSelection() {
  fireEvent.click(await screen.findByRole('button', { name: 'Reply to the selected text' }))
}

describe('reply quotes in messages', () => {
  it('sends quotes as the desktop does: each a Markdown quote, alone in its paragraph, before the words', () => {
    expect(expandQuotes([{ text: 'first part' }, { text: 'second\npart' }], '  why?  ')).toBe('> first part\n\n> second\n> part\n\nwhy?')
    expect(expandQuotes([{ text: 'only a quote' }], '')).toBe('> only a quote')
  })

  it('reads Markdown quotes from any app as quotes, and a message opening with one as a reply', () => {
    // As the desktop sends a reply to a passage of several lines.
    const sent = '> Here is the plan:\n> 1. Sketch the screen\n>\n> 2. Build it\n\nshow me mocks'
    expect(splitSentQuotes(sent)).toEqual([{ kind: 'quote', text: 'Here is the plan:\n1. Sketch the screen\n\n2. Build it' }, { kind: 'text', text: 'show me mocks' }])
    expect(leadingReply(sent)).toEqual({ quote: 'Here is the plan:\n1. Sketch the screen\n\n2. Build it', body: 'show me mocks' })
    // A quote after the words stays in its place; a message that is only a quote, or has none, is no reply.
    expect(splitSentQuotes('why?\n\n> that part\n\nand this')).toEqual([{ kind: 'text', text: 'why?' }, { kind: 'quote', text: 'that part' }, { kind: 'text', text: 'and this' }])
    expect(leadingReply('why?\n\n> that part')).toBeUndefined()
    expect(leadingReply('> only a quote')).toBeUndefined()
    expect(leadingReply('no quote > here')).toBeUndefined()
    // A paragraph with a line that is not quoted is text, Markdown and all.
    expect(splitSentQuotes('> quoted\nnot quoted\n\nwords')).toEqual([{ kind: 'text', text: '> quoted\nnot quoted\n\nwords' }])
    // A reply's later quotes stay in its words.
    expect(leadingReply('> first\n\n> second\n\nboth')).toEqual({ quote: 'first', body: '> second\n\nboth' })
  })

  it('shows only quotes in double quotes replied with here as pills, and gives a moved-back message its quotes again', () => {
    const sent = '"first part"\n\nwhy?'
    expect(splitSentQuotes(sent, ['first part'])).toEqual([{ kind: 'quote', text: 'first part' }, { kind: 'text', text: 'why?' }])
    // Words in quotes that were never replied to stay text.
    expect(splitSentQuotes('"just quoting"\n\nok', [])).toEqual([{ kind: 'text', text: '"just quoting"\n\nok' }])
    registerQuote({ text: 'first part', sourceId: 'i3' })
    expect(quotesOfMessage(sent)).toEqual({ quotes: [{ text: 'first part', sourceId: 'i3' }], text: 'why?' })
    // A quote after the words can't sit in the strip above them: the message stays plain text.
    expect(quotesOfMessage('why?\n\n"first part"')).toEqual({ quotes: [], text: 'why?\n\n"first part"' })
    expect(leadingReply(sent)).toEqual({ quote: 'first part', body: 'why?' })
    expect(quotesOfMessage('> first part\n\nwhy?')).toEqual({ quotes: [{ text: 'first part', sourceId: 'i3' }], text: 'why?' })
  })
})

describe('the Reply button beside a selection', () => {
  const view = { top: 60, bottom: 700, left: 0, right: 400 }
  it('sits under the selection past the handles, else over it past the system menu, inside the screen', () => {
    expect(placeReplyButton([rect(100), rect(120, 20, 100)], view, 400)).toEqual({ left: 76, top: 170 })
    // Near the bottom of the view (the composer or the keyboard): above the selection's first line.
    expect(placeReplyButton([rect(640)], view, 400)).toEqual({ left: 176, top: 544 })
    // At the right edge it stays on screen.
    expect(placeReplyButton([rect(100, 300, 100)], view, 400)!.left).toBe(304)
    // A conversation that is not shown (a closed pane) offers nothing.
    expect(placeReplyButton([rect(100)], { top: 0, bottom: 0, left: 0, right: 0 }, 400)).toBeUndefined()
    // Scrolled out of the conversation: nothing.
    expect(placeReplyButton([rect(10, 20, 100, 20)], view, 400)).toBeUndefined()
  })
})

describe('the words of a quote in the message they came from', () => {
  const row = (html: string) => {
    const element = document.createElement('article')
    element.innerHTML = html
    return element
  }
  const found = (element: Element, quote: string, place?: { part: number; start: number; end?: number; goesOn?: true }) => quotedRanges(element, quote, place).map((range) => range.toString())

  it('finds them where they were selected, also among the same words elsewhere, and across paragraphs and marks', () => {
    const twice = row('<div class="bot-msg__text"><p>Retry the <b>build</b>, then</p><p>retry the <code>build</code> again.</p></div>')
    const [first] = quotedRanges(twice, 'retry the build')
    expect(first!.startContainer.parentElement!.closest('p')).toBe(twice.querySelector('p'))
    const [second] = quotedRanges(twice, 'retry the build', { part: 0, start: 20 })
    expect(second!.startContainer.parentElement!.closest('p')).toBe(twice.querySelectorAll('p')[1])
    expect(second!.toString()).toBe('retry the build')
    // Selected over two paragraphs, and as an older phone sent it, with its marks.
    expect(found(twice, 'build, then\nretry')).toEqual(['build, thenretry'])
    expect(found(twice, 'the `build` again')).toEqual(['the build again'])
  })

  it('finds exactly what was selected, the marks of Markdown in code too', () => {
    const code = row('<div class="bot-msg__text"><p>init runs, then <code>__init__</code> and <code>a_b</code>.</p></div>')
    const at = code.textContent!.indexOf('__init__')
    expect(found(code, '__init__', { part: 0, start: at, end: at + 8 })).toEqual(['__init__'])
    expect(found(code, 'init', { part: 0, start: at + 2, end: at + 6 })).toEqual(['init'])
    expect(quotedRanges(code, 'init', { part: 0, start: at + 2, end: at + 6 })[0]!.startContainer.parentElement!.tagName).toBe('CODE')
    // Also with no place, and with one that no longer fits.
    expect(found(code, '__init__')).toEqual(['__init__'])
    expect(found(code, '__init__', { part: 0, start: 0, end: 8 })).toEqual(['__init__'])
    // A place that came to hold only the quote's opening is no longer its place.
    expect(found(row('<div class="bot-msg__text"><p>Go  retry now.</p></div>'), 'retry now', { part: 0, start: 3, end: 12 })).toEqual(['retry now'])
    // A "…" of its own is a letter like any other, and one that only says the quote was cut is not.
    const wait = row('<div data-words="0"><p>Wait a moment.</p></div><div data-words="1"><p>So: Wait… then go.</p></div>')
    expect(found(wait, 'Wait…')).toEqual(['Wait…'])
    expect(found(wait, 'Wait…', { part: 1, start: 4, end: 9 })).toEqual(['Wait…'])
    expect(found(wait, 'Wait a mom…')).toEqual(['Wait a mom'])
  })

  it('finds the first line of words selected on into another message where it was selected', () => {
    const element = row('<div class="bot-msg__text"><p>retry later, retry</p></div>')
    const starts = (place?: { part: number; start: number; end?: number; goesOn?: true }) => quotedRanges(element, 'retry\nAnd the next message', place).map((range) => range.startOffset)
    expect(starts({ part: 0, start: 13, end: 18, goesOn: true })).toEqual([13])
    // A place whose end is not known, or no longer fits.
    expect(starts({ part: 0, start: 13 })).toEqual([13])
    expect(starts({ part: 0, start: 12, end: 18, goesOn: true })).toEqual([13])
    expect(starts()).toEqual([0])
  })

  it('finds the lines that are there of words selected on into another message, and none of words that are gone', () => {
    const element = row('<button>Copy the last line</button><div class="bot-msg__text"><p>The last line</p></div>')
    expect(found(element, 'last line\nAnd the next message')).toEqual(['last line'])
    expect(found(element, 'another line')).toEqual([])
    expect(found(element, 'copy')).toEqual([])
  })
})

describe('replying to selected text in a thread', () => {
  async function open() {
    const { connection } = renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'thread', nodeId: 'node-studio', threadId: 't-voices' }] })
    await screen.findByLabelText('Message')
    await screen.findByRole('button', { name: /^Thread settings: / })
    return () => (connection as FakeMousseConnection).lastSession!
  }

  it('attaches the selection above the text box, sends it with the message, and shows it in the sent message', async () => {
    const session = await open()
    const reply = await screen.findByText(/The working tree is clean/)
    select(reply, 'this starts from main')
    await replyToSelection()

    const quotes = screen.getByRole('list', { name: 'Replying to' })
    expect(within(quotes).getByText('this starts from main')).toBeInTheDocument()
    expect(window.getSelection()!.isCollapsed).toBe(true)

    // A second passage joins the first; Remove takes one off.
    select(reply, 'The working tree is clean')
    await replyToSelection()
    expect(within(quotes).getAllByRole('listitem')).toHaveLength(2)
    fireEvent.click(within(quotes).getAllByRole('button', { name: 'Remove quote' })[1]!)
    expect(within(quotes).getAllByRole('listitem')).toHaveLength(1)

    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Which branch is that?' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(session().sent.at(-1)).toMatchObject({ kind: 'send', threadId: 't-voices', text: '> this starts from main\n\nWhich branch is that?' }))
    expect(screen.queryByRole('list', { name: 'Replying to' })).not.toBeInTheDocument()

    // The sent message shows the quote as a reply chip over its words, and tapping it goes back to the quoted reply.
    const chip = await screen.findByRole('button', { name: 'Replying to: this starts from main. Show the quoted message' })
    const row = chip.closest('[data-role="user"]')!
    expect(row.querySelector('.m-tl-user__bubble')).toHaveTextContent(/^Which branch is that\?$/)
    expect(row.querySelector('.m-tl-user__bubble')!.contains(chip)).toBe(false)
    fireEvent.click(chip)
    const quoted = document.querySelector('[data-item-id="i3"]')!
    await waitFor(() => expect(quoted.hasAttribute('data-quote-shown')).toBe(true))
    expect(quoted.scrollIntoView).toHaveBeenCalled()
  })

  it('keeps the same words from two places as two quotes, and tells the agent which is which without showing it', async () => {
    const session = await open()
    // "The working tree is clean, so this starts from main. Tell me what to change next."
    const reply = await screen.findByText(/The working tree is clean/)
    select(reply, 't', 1)
    await replyToSelection()
    select(reply, ' t', 2)
    await replyToSelection()
    // The very same place again is the quote already there.
    select(reply, 't', 1)
    await replyToSelection()
    expect(within(screen.getByRole('list', { name: 'Replying to' })).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['t', 't'])

    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Which?' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(session().sent.at(-1)).toMatchObject({ kind: 'send', text: '> t\n\n> t\n\nWhich?' }))
    expect(session().sent.at(-1)!.options!.quoteNote!.split('\n').filter((line) => line.startsWith('- '))).toEqual([
      '- quote 1 ("t"): message i3, offsets 30–31 in its text as shown, right after "The working tree is clean, so ", right before "his starts from main. Tell me what to change next."',
      '- quote 2 ("t"): message i3, offsets 66–67 in its text as shown, right after "The working tree is clean, so this starts from main. Tell me what ", right before "o change next."',
    ])
    expect(document.body.textContent).not.toMatch(/Mousse references|offsets \d/)
  })

  it('tells the agent the message a whole one replied to is, and keeps places with the draft', async () => {
    const quotes = [{ text: 'Done.', sourceId: 'i3', place: 'whole' as const }, { text: 'clean', sourceId: 'i3', place: { part: 0, start: 20, end: 25, before: 'is ', after: ', so' } }]
    saveDraftQuotes('d', [...quotes, { text: 'typed', sourceId: 'i3', place: { part: 0, start: 9 } as never }])
    // A broken place is dropped, not guessed at.
    const place = { part: 0, start: 20, end: 25 }
    expect(localStorage.getItem('mousse.composer.quotes.d')).not.toMatch(/before|after/)
    expect(loadDraftQuotes('d')).toEqual([quotes[0], { ...quotes[1], place }, { text: 'typed', sourceId: 'i3' }])
    expect(quoteSourcesOf(loadDraftQuotes('d'))).toEqual([{ quote: 0, messageId: 'i3' }, { quote: 1, messageId: 'i3', ...place }])
    localStorage.setItem('mousse.composer.quotes.d', JSON.stringify(quotes))
    expect(loadDraftQuotes('d')[1]?.place).toEqual(place)
    expect(localStorage.getItem('mousse.composer.quotes.d')).not.toMatch(/before|after/)
    // A quote put back by its words alone (a message moved back for editing) has no place.
    registerQuote(quotes[1]!)
    expect(quoteSourcesOf(quotesOfMessage('> clean\n\nwhy?').quotes)).toEqual([])
  })

  it('offers nothing for a selection in the composer or outside the conversation', async () => {
    await open()
    await screen.findByText(/The working tree is clean/)
    select(screen.getByRole('heading', { level: 1, name: /Kokoro/ }), 'Kokoro')
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(screen.queryByRole('button', { name: 'Reply to the selected text' })).not.toBeInTheDocument()
  })

  it('keeps the quote on a message queued while a reply runs', async () => {
    const session = await open()
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Start' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByRole('button', { name: 'Stop' })
    select(await screen.findByText(/The working tree is clean/), 'working tree')
    await replyToSelection()
    // Backspace in an empty box takes the last quote off, as it does a pill on the desktop; the next reply brings it back.
    fireEvent.keyDown(screen.getByLabelText('Message'), { key: 'Backspace' })
    expect(screen.queryByRole('list', { name: 'Replying to' })).not.toBeInTheDocument()
    select(await screen.findByText(/The working tree is clean/), 'working tree')
    await replyToSelection()
    fireEvent.click(screen.getByRole('button', { name: 'Queue message' }))
    await waitFor(() => expect(session().sent.at(-1)).toMatchObject({ kind: 'queue', text: '> working tree' }))
  })
})

describe('replying to selected text in a bot chat', () => {
  // The bot chat is a lazy chunk; load it before the test so its first compile does not eat the findBy timeout.
  beforeAll(() => import('../../src/ui/bots/BotChat'))

  it('sends the quote in the message and shows it in the bubble', async () => {
    const { connection } = renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'bot', nodeId: 'node-studio', botId: 'bot-inbox' }] })
    const log = await screen.findByRole('log', { name: /messages$/ })
    await waitFor(() => expect(log.querySelector('.bot-msg__text')).not.toBeNull())
    const texts = [...log.querySelectorAll('.bot-msg__text')].flatMap((element) => {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
      const found: string[] = []
      for (let node = walker.nextNode(); node; node = walker.nextNode()) found.push(node.textContent ?? '')
      return found
    })
    const passage = texts.find((text) => text.trim().length > 12)!.trim().slice(0, 12).trim()
    select(log, passage)
    // The same bar as in a thread: Reply, Read aloud (with the computer's voice), Copy and Select all.
    // On a busy computer this chat takes more than a second to draw.
    const actions = await screen.findByRole('toolbar', { name: 'Selected text' }, { timeout: 10_000 })
    expect(within(actions).getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual(['Reply to the selected text', 'Read the selected text aloud', 'Copy the selected text', 'Select all of the message'])
    await replyToSelection()
    expect(within(screen.getByRole('list', { name: 'Replying to' })).getByText(passage)).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Tell me more' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    const bots = (connection as FakeMousseConnection).lastSession!.bots
    await waitFor(() => expect(bots.sent.at(-1)).toMatchObject({ botId: 'bot-inbox', text: `> ${passage}\n\nTell me more` }))
    expect(await within(log).findByRole('button', { name: `Replying to: ${passage}. Show the quoted message` })).toBeInTheDocument()
    // Where the words were selected goes beside them, and the message names it.
    const [quote] = bots.sent.at(-1)!.quotes!
    expect(quote).toMatchObject({ quote: 0, part: 0, end: quote!.start + passage.length })
    const words = log.querySelector(`[data-message-id="${quote!.messageId}"] .bot-msg__text`)!.textContent!
    expect(words.slice(quote!.start, quote!.end)).toBe(passage)
  }, 30_000)

  it('leads each of two quotes with the same words back to its own message', async () => {
    const shown: string[] = []
    const say = (quote: number, messageId: string) => ({ quote, messageId, part: 0, start: 0, end: 15 })
    const sources = [say(0, 'm7'), say(1, 'm9')]
    render(
      <ShowQuotedContext.Provider value={(quote) => shown.push(quote.id ?? 'by its words')}>
        <WithSentQuotes text={'> retry the build\n\nthis one, or\n\n> retry the build\n\nor\n\n> retry the build'} messageId="m12" sourceOf={(quote) => sources[quote]} render={(part) => part} />
      </ShowQuotedContext.Provider>,
    )
    for (const pill of screen.getAllByRole('button', { name: /^Replying to: retry the build/ })) fireEvent.click(pill)
    expect(shown).toEqual(['m7', 'm9', 'by its words'])
  })
})

describe('replies in a bot chat', () => {
  beforeAll(() => import('../../src/ui/bots/BotChat'))
  // The demo chat with replies (src/ui/dev/replyDemo.ts): Pip's plan is two pages back, then three replies at the end.
  beforeEach(() => { window.history.replaceState(null, '', '/?replies') })
  afterEach(() => { window.history.replaceState(null, '', '/') })

  async function open() {
    renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'bot', nodeId: 'node-studio', botId: 'bot-inbox' }] })
    const log = await screen.findByRole('log', { name: /messages$/ })
    await waitFor(() => expect(log.querySelector('[data-message-id="r-parcel"]')).not.toBeNull())
    return log
  }

  it('jumps to the displayed selection even when the same message replies to another row', async () => {
    const log = await open()
    const other = log.querySelector<HTMLElement>('[data-message-id="r-receipts"]')!
    const source = log.querySelector<HTMLElement>('[data-message-id="r-mocks-answer"]')!
    select(source, 'two ways')
    await replyToSelection()
    fireEvent.click(within(other).getByRole('button', { name: 'Reply' }))
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Which one?' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    const row = await waitFor(() => {
      const sent = within(log).getByText('Which one?').closest<HTMLElement>('[data-message-id]')!
      expect(sent).not.toHaveClass('is-pending')
      return sent
    })
    fireEvent.click(within(row).getByRole('button', { name: /Replying to.*two ways/ }))
    await waitFor(() => expect(source).toHaveAttribute('data-quote-shown'))
    expect(other).not.toHaveAttribute('data-quote-shown')
  })

  it('lights only the quoted words, in the very message they were selected in, with the fold around them open', async () => {
    const highlights = new Map<string, Range[]>()
    vi.stubGlobal('CSS', { escape: (value: string) => value, highlights })
    vi.stubGlobal('Highlight', function Highlight(...ranges: Range[]) { return ranges })
    const revealed = vi.fn()
    document.addEventListener('mousse-fold-reveal', revealed)
    const log = await open()
    fireEvent.click(within(log).getByRole('button', { name: /^Replying to: the bank sent a statement/ }))
    await waitFor(() => expect(highlights.get('mousse-quote')).toBeDefined(), { timeout: 4000 })
    const [words] = highlights.get('mousse-quote')!
    const message = log.querySelector('[data-message-id="r-day-13"]')!
    expect(words!.toString()).toBe('the bank sent a statement')
    expect(message.contains(words!.startContainer)).toBe(true)
    expect(message).not.toHaveAttribute('data-quote-shown')
    expect(message.querySelector('.m-fold')!.contains(revealed.mock.calls[0]![0].target as Node)).toBe(true)
    document.removeEventListener('mousse-fold-reveal', revealed)
    // They go out by themselves.
    await waitFor(() => expect([...highlights.keys()].filter((name) => name.startsWith('mousse-quote'))).toEqual([]), { timeout: 4000 })
  })

  it('shows a reply sent as a Markdown quote as one line over its words, and a tap reads back to the message it quotes', async () => {
    const log = await open()
    const chip = within(log).getByRole('button', { name: /^Replying to: Here’s how I’ll sort your inbox each morning: 1\. Read the mail/ })
    const row = chip.closest('[data-message-id="r-mocks"]')!
    expect(row.querySelector('.bot-you-bubble')).toHaveTextContent(/^show me mocks$/)
    expect(row.querySelector('.bot-you-bubble blockquote')).toBeNull()
    expect(log.querySelector('[data-message-id="r-plan"]')).toBeNull()
    fireEvent.click(chip)
    await waitFor(() => expect(log.querySelector('[data-message-id="r-plan"]')?.hasAttribute('data-quote-shown')).toBe(true), { timeout: 4000 })
    expect(log.querySelector('[data-message-id="r-plan"]')!.scrollIntoView).toHaveBeenCalled()
  })

  it('goes to the message a reply carries by its id, and says "Original not found" for a quote no message has', async () => {
    const log = await open()
    fireEvent.click(within(log).getByRole('button', { name: /^Replying to Pip's message: Here’s how I’ll sort/ }))
    await waitFor(() => expect(log.querySelector('[data-message-id="r-plan"]')?.hasAttribute('data-quote-shown')).toBe(true), { timeout: 4000 })
    fireEvent.click(within(log).getByRole('button', { name: 'Replying to: Your parcel from the post office is waiting at the front desk. Show the quoted message' }))
    await waitFor(() => expect(currentToasts()[0]?.message).toBe('Original not found'), { timeout: 4000 })
  })
})
