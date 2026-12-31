import type { ChatItem } from '../../connection/types'
import { formatResetAt } from './pausedRun'

/**
 * A provider's usage limit is a wait, not a failure: the computer pauses the run and carries on after the reset, so
 * the phone shows one calm line saying when, never a red error, and never retries anything itself.
 */

/** Texts older computers send for a usage limit before they label it `provider_usage_limit`. */
const LEGACY_LIMIT = /rate_limit_error|would exceed your account's rate limit|usage limit/i

/** Whether a failed request was a provider's usage limit, by its code or, from older computers, its text. */
export function isUsageLimitError(error: { message?: string; code?: string } | undefined): boolean {
  if (!error) return false
  if (error.code === 'provider_usage_limit') return true
  if (error.code && error.code !== 'provider_rate_limited' && !error.code.startsWith('provider_')) return false
  return LEGACY_LIMIT.test(error.message ?? '')
}

/** "Usage limit reached. Paused until 3:40 PM.", or without a time when the reset is unknown or only guessed. */
export function usageLimitLine(error: { resetsAt?: number; estimated?: boolean } | undefined, now = Date.now()): string {
  const at = error?.resetsAt
  if (at === undefined || error?.estimated || at <= now) return 'Usage limit reached.'
  return `Usage limit reached. Paused until ${formatResetAt(at, now)}.`
}

/** A reply that says nothing but that it hit a usage limit. */
function limitOnly(item: ChatItem): boolean {
  return item.role !== 'user' && isUsageLimitError(item.error) && !item.text.trim() && !item.parts?.length && !item.handedFiles?.length
}

/**
 * Usage-limit replies in a row (an older computer's retries, each failing the same way) as one: the newest stays.
 * Anything else between them, the person's own messages included, keeps them apart. While the run's paused notice
 * shows (`paused`), it says it for them, so a usage-limit reply at the end goes.
 */
export function collapseUsageLimits(items: ChatItem[], paused = false): ChatItem[] {
  let dropped = false
  const kept = items.filter((item, index) => {
    const next = items[index + 1]
    const drop = limitOnly(item) && (next ? limitOnly(next) : paused)
    dropped ||= drop
    return !drop
  })
  return dropped ? kept : items
}

/** Whether a bot's error is a usage limit: the computer's "Paused until 14:00 (your Claude usage limit)", or an older one's text. */
export function isBotUsageLimit(error: { text: string } | undefined): boolean {
  if (!error) return false
  return /^Paused\b.*usage limit/i.test(error.text) || isUsageLimitError({ message: error.text })
}

/** What a bot's usage-limit line says: the computer's own words when it names the reset, else a plain line. */
export function botUsageLimitText(error: { text: string }): string {
  return /^Paused\b/.test(error.text) ? error.text : 'Usage limit reached.'
}

type BotLimitMessage = { id: string; author: string; text: string; error?: { text: string; action?: { kind: string } }; cards?: readonly unknown[]; attachments?: readonly unknown[]; applets?: readonly unknown[]; questions?: unknown; ask?: unknown; action?: unknown; reminder?: unknown }

/** The only things a usage-limit line may offer: resume or retry once it resets. Anything else (sign in, pick a model) is the person's to act on. */
const LIMIT_ACTIONS = new Set(['resume', 'retry'])

/** A bot message that says only that a run hit a usage limit. */
function botLimitOnly(message: BotLimitMessage | undefined): boolean {
  // Anything else it carries (a question to answer, an applet, cards, files) keeps it in the chat.
  if (!message || message.author === 'owner' || !isBotUsageLimit(message.error)) return false
  if (message.error!.action && !LIMIT_ACTIONS.has(message.error!.action.kind)) return false
  if (message.questions || message.ask || message.action || message.reminder || message.applets?.length || message.cards?.length || message.attachments?.length) return false
  return !message.text.trim() || message.text.trim() === message.error!.text.trim()
}

/**
 * Bot messages that say only that a run hit a usage limit, several in a row, as one: the newest stays. While the bot
 * is paused, its pause line under the chat (`pauseLine`, that message's id) says it, so those before it go too.
 */
export function collapseBotLimits<T extends BotLimitMessage>(messages: readonly T[], pauseLine?: string): readonly T[] {
  const kept = messages.filter((message, index) => {
    if (!botLimitOnly(message)) return true
    for (let next = index + 1; next < messages.length && botLimitOnly(messages[next]); next++) {
      if (!pauseLine || messages[next]!.id === pauseLine) return false
    }
    return message.id !== pauseLine
  })
  return kept.length === messages.length ? messages : kept
}
