// What waits on the person in a thread or a bot chat, as chips leading the rail above the composer (BackgroundRail.tsx):
// a page to act in, an approval, a secret, a question. Each is one chip, most urgent first, with its one action word;
// a tap goes to it. A chip goes away as soon as what it points at is handled.
import type { ChatItem, PendingQuestions } from '../../connection/types'

export type NeedsYouKind = 'approval' | 'page' | 'secret' | 'question'

export interface NeedsYou {
  /** Stable while the same thing waits. */
  key: string
  kind: NeedsYouKind
  /** What waits, in a few words. */
  title: string
  /** Goes to it: its card, or the page. */
  open(): void
}

/** The chip's action word, in accent beside its title. */
export const NEEDS_YOU_ACTION: Record<NeedsYouKind, string> = {
  page: 'Open page',
  question: 'Answer',
  approval: 'Review',
  secret: 'Enter secret',
}

/**
 * Most urgent first: an approval holds the agent's next step; a page waits on a person typing (a code that expires); a
 * secret, then a question, wait for an answer.
 */
const ORDER: Record<NeedsYouKind, number> = { approval: 0, page: 1, secret: 2, question: 3 }

export function byUrgency(needs: readonly NeedsYou[]): NeedsYou[] {
  return [...needs].sort((a, b) => ORDER[a.kind] - ORDER[b.kind])
}

/** One line of a longer text, for a chip. */
export function firstLine(text: string): string {
  return (text.split('\n').find((line) => line.trim()) ?? '').trim()
}

/** A card waiting in the thread, found by `data-needs`: scrolled into view and its first control focused. */
export function revealCard(id: string, root: ParentNode = document): boolean {
  const escaped = typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(id) : id.replace(/"/g, '\\"')
  const card = root.querySelector<HTMLElement>(`[data-needs="${escaped}"]`)
  if (!card) return false
  focusIn(card)
  return true
}

/** Scrolls an element into view and focuses its first control (or the element itself). */
export function focusIn(element: HTMLElement): void {
  element.scrollIntoView?.({ block: 'center', behavior: 'smooth' })
  const control = element.querySelector<HTMLElement>('input:not([type="hidden"]), textarea, button:not([disabled]), [tabindex]:not([tabindex="-1"])')
  if (control) control.focus({ preventScroll: true })
  else {
    if (!element.hasAttribute('tabindex')) element.setAttribute('tabindex', '-1')
    element.focus({ preventScroll: true })
  }
}

/** A thread's questions and approvals waiting (`display.questions`): approvals are one question with id `approval`. */
export function questionNeeds(pending: readonly PendingQuestions[], reveal: (requestId: string) => void): NeedsYou[] {
  return pending.map((entry) => {
    const approval = entry.questions.length === 1 && entry.questions[0]!.id === 'approval'
    const prompt = firstLine(entry.questions[0]?.prompt ?? '')
    return {
      key: `${approval ? 'approval' : 'question'}:${entry.requestId}`,
      kind: approval ? 'approval' : 'question',
      title: prompt || (approval ? 'Approval needed' : 'A question'),
      open: () => reveal(entry.requestId),
    }
  })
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
