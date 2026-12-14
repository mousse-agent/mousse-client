// A page that waits on the person, as a chip leading the rail above the composer (BackgroundRail.tsx): a sign-in, a code
// to type, a check only a person can pass, in the agent's or the bot's browser. Questions, approvals, asks and secrets
// are not chips: they show as cards in the chat with their own buttons. One chip per page, keyed by its thread or bot
// and its tab, so a reminder or a question asked again never adds a second one; it goes once the page is handed back.
import type { BotChatMessage, ListBot } from '../../connection/bots'
import type { ChatItem } from '../../connection/types'

export type NeedsYouKind = 'page'

export interface NeedsYou {
  /** Its thread or bot, and its tab: stable while the same page waits. */
  key: string
  kind: NeedsYouKind
  /** What the page needs, in a few words. */
  title: string
  /** Opens the page full screen, with Take control ready. */
  open(): void
}

/** The chip's action word, in accent beside its title. */
export const NEEDS_YOU_ACTION: Record<NeedsYouKind, string> = { page: 'Open page' }

/** One line of a longer text, for a chip. */
export function firstLine(text: string): string {
  return (text.split('\n').find((line) => line.trim()) ?? '').trim()
}

/** A thread's page chip: one for the thread, while its agent waits on the person in its browser (`pageAsk`). */
export function threadPageNeeds(threadId: string, items: readonly ChatItem[], open: (() => void) | undefined): NeedsYou[] {
  const asks = pageAsk(items)
  return asks && open ? [{ key: `page:thread:${threadId}`, kind: 'page', title: asks, open }] : []
}

/**
 * A bot's page chip: its browser asks the owner to step in (`BotSummary.browser.asks`, from computers that send it).
 * A computer that doesn't send `asks` yet: the bot waits on its owner with a page open in its browser, and no open
 * card in the chat (an ask, a question, an action) says why.
 */
export function botPageNeeds(bot: Pick<ListBot, 'id' | 'state' | 'browser'>, messages: readonly BotChatMessage[], open: (() => void) | undefined): NeedsYou[] {
  const browser = bot.browser
  if (!browser || !open) return []
  const key = `page:bot:${bot.id}:${browser.site}`
  if (browser.asks !== undefined) return browser.asks.trim() ? [{ key, kind: 'page', title: firstLine(browser.asks), open }] : []
  if (bot.state !== 'needs_you') return []
  const cardWaits = messages.some((message) => message.ask?.status === 'open' || message.question?.status === 'open' || message.action?.status === 'open')
  if (cardWaits) return []
  return [{ key, kind: 'page', title: browser.title || browser.site || 'A page needs you', open }]
}

/** A browser tool call's own name: the provider's (`mcp__mousse__browser_request_human`), else the normalized one. */
const browserTool = (item: ChatItem): string | undefined => {
  const name = item.tool?.rawName ?? item.tool?.name ?? item.toolName ?? ''
  const match = /browser_[a-z_]+/.exec(name)
  return match?.[0]
}

/**
 * The agent asked for a person in its browser and waits (`browser_request_human`): its newest browser call is that one,
 * it didn't fail, and the person hasn't written since. Read from the thread itself, so the thread asks the computer for
 * nothing more. The computer's own record (`asks`) ends at the agent's next browser action, which this follows too.
 */
export function pageAsk(items: readonly ChatItem[]): string | undefined {
  for (let at = items.length - 1; at >= 0; at -= 1) {
    const item = items[at]!
    if (item.role === 'user') return undefined
    const tool = browserTool(item)
    if (!tool) continue
    if (tool !== 'browser_request_human' || item.status === 'error' || item.error) return undefined
    const input = item.tool?.input ?? {}
    const words = [input.reason, input.message, input.instructions, input.prompt].find((value): value is string => typeof value === 'string' && value.trim() !== '')
    return firstLine(words ?? '') || 'The agent needs you in its browser'
  }
  return undefined
}
