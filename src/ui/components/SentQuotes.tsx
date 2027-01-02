import { createContext, Fragment, useContext, type ReactNode } from 'react'
import { Reply } from './icons'
import '../theme/quotes.css'
import type { SentQuoteSource } from '../../connection/quoteSources'
import { quoteSource, splitSentMessage } from '../lib/composerQuotes'
import type { QuoteRef } from '../lib/quoteMatch'

/**
 * Scrolls the conversation to the message a quote came from: by its id when known, else by its words, loading older
 * pages when needed; says "Original not found" when it is not there.
 */
export const ShowQuotedContext = createContext<((quote: QuoteRef) => void) | undefined>(undefined)

/** How a view says a quote's words, such as without their marks. What a tap looks for stays the quote as it was sent. */
export const QuoteWordsContext = createContext<(quote: string) => string>((quote) => quote)

/** A quote's name for a screen reader: what it replies to, and what a tap does. */
export function replyLabel(words: string): string {
  return `Replying to: ${words}${/[.!?…:]$/.test(words) ? '' : '.'} Show the quoted message`
}

/** What a quote asks to be shown: its words, the message this phone knows they came from, and the message quoting them. */
function quoteRef(text: string, from: string | undefined, id = quoteSource(text), place?: QuoteRef['place']): QuoteRef {
  return { text, ...(id ? { id } : {}), ...(from ? { from } : {}), ...(place ? { place } : {}) }
}

/**
 * A quote a sent message replied to (the desktop's SentQuotePill), in its place among the message's words: the reply
 * mark and the quoted words, cut to three lines. Tapping it goes to the message it came from (`source` when known).
 */
export function SentQuotePill({ text, messageId, source }: { text: string; messageId?: string; source?: SentQuoteSource }) {
  const show = useContext(ShowQuotedContext)
  const words = useContext(QuoteWordsContext)(text)
  const content = (
    <>
      <Reply size={13} strokeWidth={2} className="m-sent-quote__mark" aria-hidden />
      <span className="m-sent-quote__text">{words}</span>
    </>
  )
  if (show) {
    return (
      <button type="button" className="m-sent-quote" aria-label={replyLabel(words)} onClick={() => show(quoteRef(text, messageId, source?.messageId, source))}>
        {content}
      </button>
    )
  }
  return (
    <span className="m-sent-quote" title={words}>
      <span className="m-sr-only">Replying to: </span>
      {content}
    </span>
  )
}

/**
 * The quote a sent message opens with, as a reply: one line above the message, the reply mark and the quoted words'
 * start. Tapping it goes to the message it came from (`sourceId` when the reply carried it).
 */
export function ReplyChip({ text, messageId, sourceId, className = '' }: { text: string; messageId?: string; sourceId?: string; className?: string }) {
  const show = useContext(ShowQuotedContext)
  const line = useContext(QuoteWordsContext)(text).replace(/\s+/g, ' ').trim()
  const content = (
    <>
      <Reply size={14} strokeWidth={2} className="m-reply-chip__mark" aria-hidden />
      <span className="m-reply-chip__text">{line}</span>
    </>
  )
  if (!show) {
    return (
      <span className={`m-reply-chip ${className}`.trim()} title={text}>
        <span className="m-sr-only">Replying to: </span>
        {content}
      </span>
    )
  }
  return (
    <button
      type="button"
      className={`m-reply-chip ${className}`.trim()}
      aria-label={replyLabel(line)}
      onClick={() => show(quoteRef(text, messageId, sourceId ?? quoteSource(text)))}
    >
      {content}
    </button>
  )
}

/**
 * A sent message's words with each quote it replied to drawn as a pill. The words themselves are what the agent got:
 * every quote as a Markdown quote, in a paragraph of its own (`lib/composerQuotes.ts`). `sourceOf`: where the quote at
 * that place among them was selected, when the message says so.
 */
export function WithSentQuotes({ text, messageId, sourceOf, render }: { text: string; messageId?: string; sourceOf?(quote: number): SentQuoteSource | undefined; render(text: string): ReactNode }) {
  const segments = splitSentMessage(text)
  const placeOf = (index: number) => segments.slice(0, index).filter((segment) => segment.kind === 'quote').length
  if (segments.length === 1 && segments[0]!.kind === 'text') return <>{render(text)}</>
  return (
    <>
      {segments.map((segment, index) => (
        <Fragment key={index}>{segment.kind === 'quote' ? <SentQuotePill text={segment.text} messageId={messageId} source={sourceOf?.(placeOf(index))} /> : render(segment.text)}</Fragment>
      ))}
    </>
  )
}
