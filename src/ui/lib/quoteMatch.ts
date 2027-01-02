// Finding the message a reply's quote came from by its words, for a quote that carries no message id (sent by another
// app, or by this phone before it kept the id): the desktop's `findQuotedMessage` (quote-jump.ts), over plain text.
import type { QuotePlace } from '../../connection/quoteSources'
import { splitSentMessage } from './composerQuotes'

/** What a reply chip or quote pill asks to be shown: its words, and where they came from when that is known. */
export interface QuoteRef {
  /** The quoted words. */
  text: string
  /** The message they came from, when the reply carried it or this phone remembers it. */
  id?: string
  /** The message that quotes them: the one they came from is before it. */
  from?: string
  /** Where in it the words were selected, when the message that quotes them says so; `whole` for a reply to all of it. */
  place?: QuotePlace | 'whole'
}

/**
 * Words compared loosely: Markdown's marks and link addresses dropped (selected text quotes what the page showed, a
 * message holds what was written), every run of white space as one space, letter case ignored.
 */
export function looseWords(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[`*_~]+/g, '')
    .replace(/[#>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

/** A person's own words in a message: without the quotes it replied with, so a reply is not taken for its source. */
export function ownWords(text: string): string {
  return splitSentMessage(text).filter((segment) => segment.kind === 'text').map((segment) => segment.text).join('\n\n')
}

/**
 * Whether `quote` is all of a message's words (`own`), or its opening, cut: the message is meant, no words in it. One
 * that ends in a "…" the message has there itself was selected, not cut.
 */
export function quotesWhole(quote: string, own: string): boolean {
  const words = looseWords(quote)
  const all = looseWords(own)
  return words.endsWith('…') && !all.includes(words) ? all.startsWith(words.slice(0, -1).trimEnd()) : all === words
}

/**
 * The index of the message among `messages` (oldest first) whose words (`wordsOf`; a person's `ownWords`) hold `quote`,
 * nearest before index `before` (from the end when missing): the quote whole, else, for a quote of several lines (text
 * selected across messages), its first line. A quote ending in "…" (the opening of a long message, cut) is looked for
 * without it. -1 when none does.
 */
export function findQuoted<T>(messages: readonly T[], wordsOf: (message: T) => string, quote: string, before = messages.length): number {
  const trimmed = quote.trim().replace(/…$/, '')
  const words = looseWords(trimmed)
  if (!words) return -1
  const loose = new Map<number, string>()
  const wordsAt = (index: number) => {
    let found = loose.get(index)
    if (found === undefined) loose.set(index, (found = looseWords(wordsOf(messages[index]!))))
    return found
  }
  const end = Math.min(Math.max(before, 0), messages.length)
  for (let index = end - 1; index >= 0; index -= 1) {
    const own = wordsAt(index)
    if (own.includes(words)) return index
  }
  const lines = trimmed.split('\n').map(looseWords).filter(Boolean)
  if (lines.length < 2) return -1
  for (let index = end - 1; index >= 0; index -= 1) if (wordsAt(index).includes(lines[0]!)) return index
  return -1
}
