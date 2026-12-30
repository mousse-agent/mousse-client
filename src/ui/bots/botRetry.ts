// Failed chat turn Retry (#1630), ported from mousse/src/renderer/components/bots/botRetry.ts.
import type { BotChatMessage } from '../../connection/bots'
import { MAX_QUOTE_SOURCES, type SentQuoteSource } from '../../connection/quoteSources'
import { splitSentQuotes } from '../lib/composerQuotes'

const MAX_REMOTE_BOT_TEXT = 32 * 1024

const quotesIn = (text: string) => splitSentQuotes(text).flatMap((segment) => (segment.kind === 'quote' ? [segment.text] : []))

/** What Retry on a failed chat turn sends again: the owner's words and optional reply target. */
export interface BotRetry {
  text: string
  replyTo?: string
  /** Where its quotes were selected. */
  quotes?: SentQuoteSource[]
}

/**
 * What Retry on the bot's failed message `failed` sends again, or null when it offers no Retry: the line has a way out
 * of its own (sign in, open providers, resume, pick a model), it is not a failed turn of the chat (work's failures have
 * no message of the owner's in their turn), or the owner already wrote after it.
 */
export function botRetryOf(messages: readonly BotChatMessage[], failed: BotChatMessage): BotRetry | null {
  if (failed.author !== 'bot' || failed.kind !== 'error' || !failed.error || failed.error.action || !failed.activationId) return null
  if (messages.some((message) => message.author === 'owner' && message.seq > failed.seq)) return null
  const asked = messages.filter((message) => message.author === 'owner' && message.activationId === failed.activationId && message.seq < failed.seq)
  if (!asked.length) return null
  const text = asked.map((message) => message.text.trim()).filter(Boolean).join('\n\n').slice(0, MAX_REMOTE_BOT_TEXT)
  if (!text) return null
  const replyTo = asked[0]!.replyTo?.id
  // Each message's quotes are counted on from those of the messages before it. One a length limit cut has other words
  // than its place, or none.
  const sent = quotesIn(text)
  let counted = 0
  const quotes = asked.flatMap((message) => {
    const from = counted
    const said = quotesIn(message.text)
    counted += said.length
    return (message.quotes ?? []).flatMap((source) => (said[source.quote] !== undefined && sent[source.quote + from] === said[source.quote] ? [{ ...source, quote: source.quote + from }] : []))
  }).slice(0, MAX_QUOTE_SOURCES)
  return { text, ...(replyTo ? { replyTo } : {}), ...(quotes.length ? { quotes } : {}) }
}
