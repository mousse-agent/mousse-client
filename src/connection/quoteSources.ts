// Where the quotes of a sent message were selected, told to the agent and never shown: the desktop's
// `src/shared/quoteSources.ts`. A quote is only its words, so two of the same words read the same; the message they are
// in, their place in it and the words around them say which one is meant. A quote with no known place (put back from a
// sent message, or typed by hand) is told nothing of, never a guess.
import { splitAppendedFiles, withAppendedFiles } from './attachedFilesMarker'

/** Words selected in a message: UTF-16 offsets in one of its text parts, as the page shows that text (not its Markdown). */
export interface QuotePlace {
  /** Which of the message's text parts; a bot's message has one. */
  part: number
  start: number
  end: number
  /** The words shown just before and after, cut to `QUOTE_CONTEXT_CHARS`; empty where the text starts or ends. */
  before?: string
  after?: string
  /** The quote was selected on past this text: only its first words are here. */
  goesOn?: true
}

/** The place of the quote at `quote` (from 0) of a message's quotes, as `bots.chat.send` takes it. */
export interface SentQuoteSource extends QuotePlace {
  quote: number
  messageId: string
}

/** A whole message replied to: the quote at `quote` is its words. */
export interface SentReplySource {
  quote: number
  messageId: string
}

/** A source of a bot message's quote, as its computer sends it. */
export function sentQuoteSource(value: unknown): SentQuoteSource | undefined {
  const { quote, messageId, part, start, end, before, after, goesOn } = (value ?? {}) as Partial<Record<keyof SentQuoteSource, unknown>>
  const counts = (entry: unknown): entry is number => typeof entry === 'number' && Number.isSafeInteger(entry) && entry >= 0
  if (typeof messageId !== 'string' || !messageId || !counts(quote) || !counts(part) || !counts(start) || !counts(end) || end <= start) return undefined
  return { quote, messageId, part, start, end, ...(typeof before === 'string' ? { before } : {}), ...(typeof after === 'string' ? { after } : {}), ...(goesOn === true ? { goesOn } : {}) }
}

const QUOTE_CONTEXT_CHARS = 80
/** The most quotes of one message whose places are sent. */
export const MAX_QUOTE_SOURCES = 50
const PREVIEW_CHARS = 60
/** The longest message a computer takes (`MMS_PROTOCOL_MAX_TEXT_LENGTH`): the note never makes one too long. */
const MAX_MESSAGE_CHARS = 512 * 1024

const flat = (text: string) => text.replace(/\s+/g, ' ')
/** Whether a cut at `at` would split a character of two code units, such as an emoji. */
const splits = (text: string, at: number) => /[\udc00-\udfff]/.test(text[at] ?? '')
/** The first `max` characters of `text`, with "…" where it is cut. */
const opening = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, splits(text, max) ? max - 1 : max)}…`)

/** The end of `text`, as the words before a quote. */
export function contextBefore(text: string): string {
  const words = flat(text).trimStart()
  const from = words.length - QUOTE_CONTEXT_CHARS
  return from <= 0 ? words : `…${words.slice(splits(words, from) ? from + 1 : from)}`
}

/** The start of `text`, as the words after a quote. */
export const contextAfter = (text: string): string => opening(flat(text).trimEnd(), QUOTE_CONTEXT_CHARS)

/** What the agent is told of one quote, on one line: words and context are JSON strings, so none reads as Mousse's. */
function quoteSourceLine(source: SentQuoteSource | SentReplySource, words: string): string {
  const named = `- quote ${source.quote + 1} (${JSON.stringify(opening(flat(words).trim(), PREVIEW_CHARS))})`
  if (!('start' in source)) return `${named}: the whole of message ${source.messageId}`
  const { before, after } = source
  return `${named}: ${[
    `message ${source.messageId}`,
    `offsets ${source.start}–${source.end} in its text as shown${source.part ? ` (part ${source.part})` : ''}`,
    before === undefined ? '' : before ? `right after ${JSON.stringify(before)}` : 'at its start',
    source.goesOn ? 'to its end, where the quote goes on into what comes after it' : after === undefined ? '' : after ? `right before ${JSON.stringify(after)}` : 'at its end',
  ].filter(Boolean).join(', ')}`
}

// A block of references with none in it: every app hides one, and draws nothing for it (`parseUserContent`).
const NOTE_START = '[Mousse references data="%5B%5D"]\nWhere the quotes in this message were selected. Its sender does not see this note. '
const NOTE_END = '\n[/Mousse references]'

/** The note after a thread message's words that tells the agent where its `quotes` are from; empty with nothing to tell. */
export function quoteSourcesNote(quotes: readonly string[], sources: ReadonlyArray<SentQuoteSource | SentReplySource>): string {
  const lines = sources.flatMap((source) => (quotes[source.quote] === undefined ? [] : [quoteSourceLine(source, quotes[source.quote]!)]))
  return lines.length ? `${NOTE_START}thread_read shows a message by its id.\n${lines.join('\n')}${NOTE_END}` : ''
}

/** A queued message's content without the note, and the note ('' without one): what shows and is edited is the rest. */
export function splitQuoteNote(content: string): { content: string; note: string } {
  const start = content.indexOf(NOTE_START)
  const end = start < 0 ? -1 : content.indexOf(NOTE_END, start)
  if (end < 0) return { content, note: '' }
  const after = end + NOTE_END.length
  return { content: `${content.slice(0, start).trimEnd()}${content.slice(after)}`, note: content.slice(start, after) }
}

/** A message's quote paragraphs as written: the note counts them, so it holds only while they stay the same. */
const quotesIn = (text: string) => text.split(/\n{2,}/).filter((part) => part.trim() && part.split('\n').every((line) => line.startsWith('>'))).join('\n\n')
export const sameQuotes = (one: string, other: string): boolean => quotesIn(one.trim()) === quotesIn(other.trim())

/** `content` with the note back after its words; the line naming its files stays last, where it is looked for. */
export function withQuoteNote(content: string, note: string | undefined): string {
  if (!note || content.length + note.length + 4 > MAX_MESSAGE_CHARS) return content
  const { text, line } = splitAppendedFiles(content)
  return withAppendedFiles(`${text}\n\n${note}`, line)
}
