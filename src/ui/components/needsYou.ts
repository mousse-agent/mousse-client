// A page that waits on the person, as a row of the bar above the message box (BoxBar.tsx): a sign-in, a code to type, a
// check only a person can pass, in the bot's browser. Questions, approvals, asks, secrets and what a thread's agent
// needs in its browser are not among them: they show as cards in the chat. One row per page, keyed by its bot and its
// tab, so a reminder or a question asked again never adds a second one; it goes once the page is handed back.
import { asksOwner, type BotChatMessage, type ListBot } from '../../connection/bots'

export type NeedsYouKind = 'page'

export interface NeedsYou {
  /** Its bot and its tab: stable while the same page waits. */
  key: string
  kind: NeedsYouKind
  /** What the page needs, in a few words. */
  title: string
  /** Opens the page full screen, with Take control ready. */
  open(): void
}

/** What a tap on the row does, at the end of its words. */
export const NEEDS_YOU_ACTION: Record<NeedsYouKind, string> = { page: 'Open page' }

/** One line of a longer text, for a row. */
export function firstLine(text: string): string {
  return (text.split('\n').find((line) => line.trim()) ?? '').trim()
}

/**
 * A bot's page row: its browser asks the owner to step in (`BotSummary.browser.asks`, from computers that send it).
 * A computer that doesn't send `asks` yet: the bot waits on its owner with a page open in its browser, and no open
 * card in the chat (an ask, a question, an action) says why.
 */
export function botPageNeeds(bot: Pick<ListBot, 'id' | 'state' | 'browser'>, messages: readonly BotChatMessage[], open: (() => void) | undefined): NeedsYou[] {
  const browser = bot.browser
  if (!browser || !open) return []
  const key = `page:bot:${bot.id}:${browser.site}`
  if (browser.asks !== undefined) return browser.asks.trim() ? [{ key, kind: 'page', title: firstLine(browser.asks), open }] : []
  if (bot.state !== 'needs_you') return []
  const cardWaits = messages.some((message) => message.ask?.status === 'open' || asksOwner(message) || message.action?.status === 'open')
  if (cardWaits) return []
  return [{ key, kind: 'page', title: browser.title || browser.site || 'A page needs you', open }]
}
