/**
 * Reply pills, as the desktop's (`src/renderer/lib/composerQuotes.ts`): text selected in a conversation is replied
 * to with a quote in the composer. On send each quote becomes a Markdown quote (every line starting with `>`), alone in
 * its paragraph, so the agent (and the computer) gets plain message text, exactly as from the desktop. The sent bubble
 * shows those paragraphs as quotes again (`splitSentMessage`), whichever app sent them; a message that opens with one
 * shows it as a one-line reply chip above its words (`leadingReply`).
 *
 * The desktop puts its pills inline at the caret; the phone keeps them in a strip above the text box, in the order
 * they were added, and sends them before the typed words, which is what the desktop sends for pills added to an
 * empty composer. Older phones sent each quote in double quotes instead: those still read as quotes when this phone
 * sent them (its registry knows them).
 */

import { MAX_QUOTE_SOURCES, sentQuoteSource, type QuotePlace, type SentQuoteSource, type SentReplySource } from '../../connection/quoteSources'
import { ensureDraftOrigin } from './composerPrefs'

const STORAGE_KEY = 'mousse.composerQuotes'
const DRAFT_KEY = 'mousse.composer.quotes.'
const MAX_KEPT = 200

/** A quote in the composer: the quoted words and, when known, the timeline item or bot message they came from. */
export interface ComposerQuote {
  text: string
  sourceId?: string
  /** Where in that item its words were selected, or that it is the whole of it. Unknown for a quote put back by its words. */
  place?: QuotePlace | 'whole'
}

/** Quoted words → the item they were quoted from ('' when unknown). Kept across restarts, as drafts are. */
type QuoteRegistry = Map<string, string>

let shared: QuoteRegistry | null = null

function registry(): QuoteRegistry {
  if (shared) return shared
  shared = new Map()
  try {
    const saved = JSON.parse(globalThis.localStorage?.getItem(STORAGE_KEY) ?? '[]') as unknown
    if (Array.isArray(saved)) {
      for (const entry of saved) if (Array.isArray(entry) && typeof entry[0] === 'string') shared.set(entry[0], typeof entry[1] === 'string' ? entry[1] : '')
    }
  } catch {
    // A broken saved list starts empty: quotes in old messages then read as their plain text.
  }
  return shared
}

function persist(): void {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify([...registry()]))
  } catch {
    // Storage full or unavailable: the quote still shows until the app closes.
  }
}

/** Remembers a quote sent from here, so its message shows it as a pill. The newest are kept; the oldest go past the limit. */
export function registerQuote(quote: ComposerQuote): void {
  const known = registry()
  const source = quote.sourceId || known.get(quote.text) || ''
  known.delete(quote.text)
  known.set(quote.text, source)
  while (known.size > MAX_KEPT) known.delete(known.keys().next().value as string)
  persist()
}

/** Where a quote sent from here came from, when known. */
export function quoteSource(text: string): string | undefined {
  return registry().get(text) || undefined
}

/** Forgets every remembered quote (tests). */
export function resetQuoteRegistry(): void {
  shared = null
}

/** Normalises selected words: trimmed, with no blank-line runs (a quote is one paragraph). */
export function quoteTextOf(selected: string): string {
  return selected.replace(/\r\n?/g, '\n').replace(/\n{2,}/g, '\n').trim()
}

/** `text` as a Markdown quote: every line starts with `>`, a blank one with `>` alone (the desktop's `asBlockquote`). */
function asBlockquote(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/^\s*\n|\s+$/g, '')
    .split('\n')
    .map((line) => (line.trim() ? `> ${line}` : '>'))
    .join('\n')
}

/** The message text the agent gets: each quote as a Markdown quote, alone in its paragraph, then the typed words. */
export function expandQuotes(quotes: readonly ComposerQuote[], typed: string): string {
  const parts = quotes.map((quote) => asBlockquote(quote.text)).filter(Boolean)
  const words = typed.trim()
  if (words) parts.push(words)
  return parts.join('\n\n')
}

/** A draft its screen keeps as one text: its quotes, then the words just as they are typed. `quotesOfMessage` takes it apart. */
export function draftWithQuotes(quotes: readonly ComposerQuote[], typed: string): string {
  return quotes.length ? `${expandQuotes(quotes, '')}\n\n${typed.trimStart()}` : typed
}

/** Where the quotes of a message sent now are from, for its agent (`SentQuoteSource`): the known ones only, never a guess. */
export function quoteSourcesOf(quotes: readonly ComposerQuote[]): Array<SentQuoteSource | SentReplySource> {
  return quotes.flatMap(({ sourceId, place }, quote) => {
    if (!sourceId || !place) return []
    return [place === 'whole' ? { quote, messageId: sourceId } : { quote, messageId: sourceId, ...place }]
  }).slice(0, MAX_QUOTE_SOURCES)
}

/** Whether two quotes are the same words of the same place: picked twice, they are one quote. */
export function sameQuote(one: ComposerQuote, other: ComposerQuote): boolean {
  const at = ({ sourceId, place }: ComposerQuote) => (typeof place === 'object' ? `${sourceId} ${place.part} ${place.start}` : sourceId)
  return one.text === other.text && at(one) === at(other)
}

export type SentSegment = { kind: 'text'; text: string } | { kind: 'quote'; text: string }

interface QuoteSpan { index: number; end: number; text: string }

/**
 * Where `text` has quotes: each paragraph whose every line starts with `>` (as `expandQuotes` and the desktop write a
 * quote), and each paragraph that is one of `legacy` in double quotes (as older phones wrote the quotes they replied
 * with). Words that only look like a quote, but were never replied to here, stay text. In order, none overlapping.
 */
function quoteSpans(text: string, legacy: Iterable<string>): QuoteSpan[] {
  const spans: QuoteSpan[] = []
  const startsParagraph = (at: number) => at === 0 || text.startsWith('\n\n', at - 2)
  const endsParagraph = (end: number) => end === text.length || text.startsWith('\n\n', end)
  if (text.includes('>')) {
    for (let start = 0; start < text.length; ) {
      const found = text.indexOf('\n\n', start)
      const end = found < 0 ? text.length : found
      const lines = text.slice(start, end).split('\n')
      if (lines.every((line) => line.startsWith('>'))) {
        const quoted = lines.map((line) => line.slice(1).replace(/^ /, '')).join('\n').trim()
        if (quoted) spans.push({ index: start, end, text: quoted })
      }
      start = end + 2
      while (text[start] === '\n') start += 1
    }
  }
  if (text.includes('"')) {
    for (const quote of new Set(legacy)) {
      if (!quote) continue
      const wrapped = `"${quote}"`
      for (let at = text.indexOf(wrapped); at >= 0; at = text.indexOf(wrapped, at + 1)) {
        const end = at + wrapped.length
        if (startsParagraph(at) && endsParagraph(end)) spans.push({ index: at, end, text: quote })
      }
    }
  }
  spans.sort((a, b) => a.index - b.index || b.end - a.end)
  const kept: QuoteSpan[] = []
  for (const span of spans) if (!kept.length || span.index >= kept[kept.length - 1]!.end) kept.push(span)
  return kept
}

/**
 * A sent message's text in parts: each quote paragraph (`quoteSpans`) is a quote part, so the bubble can show it as a
 * pill; the blank lines around it go. The desktop's `splitSentQuotes`.
 */
export function splitSentQuotes(text: string, legacy: Iterable<string> = []): SentSegment[] {
  const spans = quoteSpans(text, legacy)
  if (!spans.length) return [{ kind: 'text', text }]
  const segments: SentSegment[] = []
  let from = 0
  for (const span of spans) {
    let before = text.slice(from, span.index).replace(/\n\n$/, '')
    if (from > 0) before = before.replace(/^\n\n/, '')
    if (before) segments.push({ kind: 'text', text: before })
    segments.push({ kind: 'quote', text: span.text })
    from = span.end
  }
  const rest = text.slice(from).replace(/^\n\n/, '')
  if (rest) segments.push({ kind: 'text', text: rest })
  return segments
}

const mayQuote = (text: string) => text.includes('>') || text.includes('"')
const legacyOf = (text: string) => (text.includes('"') ? registry().keys() : [])

/** `splitSentQuotes`, with the quotes this phone replied with when it sent them in double quotes. */
export function splitSentMessage(text: string): SentSegment[] {
  if (!mayQuote(text)) return [{ kind: 'text', text }]
  return splitSentQuotes(text, legacyOf(text))
}

/**
 * A sent message that opens with a quote, as a reply: the quoted words, shown as a one-line chip above the message,
 * and the rest of the text, its body (which may hold more quotes, shown in place). Undefined when it opens with words,
 * or is nothing but the quote (that shows as a quote in the bubble).
 */
export function leadingReply(text: string): { quote: string; body: string } | undefined {
  if (!mayQuote(text)) return undefined
  const first = quoteSpans(text, legacyOf(text))[0]
  if (!first || text.slice(0, first.index).trim()) return undefined
  const body = text.slice(first.end).replace(/^\s*\n/, '')
  return body.trim() ? { quote: first.text, body } : undefined
}

/**
 * A message moved back into the composer (a queued message to edit, a failed send): the known quotes it starts with
 * go back to the strip, the rest is the text. A message with a quote after its words stays plain text.
 */
export function quotesOfMessage(text: string): { quotes: ComposerQuote[]; text: string } {
  const segments = splitSentMessage(text)
  const quotes: ComposerQuote[] = []
  let index = 0
  for (; index < segments.length && segments[index]!.kind === 'quote'; index += 1) {
    const words = segments[index]!.text
    const sourceId = quoteSource(words)
    quotes.push({ text: words, ...(sourceId ? { sourceId } : {}) })
  }
  const rest = segments.slice(index)
  if (!quotes.length || rest.some((segment) => segment.kind === 'quote')) return { quotes: [], text }
  return { quotes, text: rest.map((segment) => segment.text).join('') }
}

// Persist the place, never adjacent words. Remove those words from preview drafts on first read too.
const draftField = (field: string, value: unknown) => field === 'before' || field === 'after' ? undefined : value

/** The quotes of an unsent draft, kept per draft key beside its text. */
export function loadDraftQuotes(key: string): ComposerQuote[] {
  try {
    const raw = globalThis.localStorage?.getItem(DRAFT_KEY + key) ?? '[]'
    const saved = JSON.parse(raw, draftField) as unknown
    if (/"(?:before|after)":/.test(raw)) {
      try { globalThis.localStorage?.setItem(DRAFT_KEY + key, JSON.stringify(saved)) } catch { /* The draft is still readable when storage is full. */ }
    }
    if (!Array.isArray(saved)) return []
    return saved.flatMap((entry) => {
      const { text, sourceId, place } = (entry ?? {}) as Partial<ComposerQuote>
      if (typeof text !== 'string') return []
      const known = place === 'whole' || (typeof place === 'object' && sentQuoteSource({ quote: 0, messageId: sourceId, ...place }))
      return [{ text, ...(typeof sourceId === 'string' ? { sourceId } : {}), ...(known ? { place } : {}) }]
    })
  } catch {
    return []
  }
}

/** `origin`: the computer a bot's draft is written for, saved beside it before the quotes (`ensureDraftOrigin`). */
export function saveDraftQuotes(key: string, quotes: readonly ComposerQuote[], origin?: string): void {
  if (quotes.length && origin && !ensureDraftOrigin(key, origin)) return
  try {
    if (quotes.length) globalThis.localStorage?.setItem(DRAFT_KEY + key, JSON.stringify(quotes, draftField))
    else globalThis.localStorage?.removeItem(DRAFT_KEY + key)
  } catch {
    // Storage unavailable: the quotes stay until the composer closes.
  }
}

/** Asks the composer of the conversation a selection is in to take a quote. */
export const COMPOSER_QUOTE_EVENT = 'mousse:composer-quote'

export interface ComposerQuoteDetail {
  target: HTMLTextAreaElement
  quote: ComposerQuote
}
