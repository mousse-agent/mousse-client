// Find in a bot's chat, ported from mousse/src/renderer/components/bots/useBotChatFind.ts and
// adapted for phone screens: searches loaded messages while loading older history pages, counts
// every occurrence ("3 of 12"), paints them in the text with the CSS Custom Highlight API (the
// current one stronger) and scrolls the current one into view.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import type { BotChatMessage } from '../../connection/bots'
import { paintWords } from '../lib/highlights'
import { actionStatus, actionTitle } from './BotActionCard'
import { shownText, type BotChatRow } from './botChatShape'
import { botMessageFrom } from './botMessages'
import { botGroupTime } from './messageGroups'

/** The searchable words of one bot chat message: what its bubble shows. */
export function botFindText(message: BotChatMessage): string {
  if (message.action) return [actionTitle(message.action), actionStatus(message.action)].filter(Boolean).join('\n\n')
  if (message.actionSentAt) return `Sent · ${botGroupTime(message.actionSentAt)}`
  // Another bot's message shows only what it said, not the "Message from your bot …" header around it.
  const from = message.author === 'bot' ? botMessageFrom(message) : undefined
  if (from) return from.message
  return shownText(message)
}

export interface BotChatFindMatch {
  messageId: string
  /** Its place among all matches, oldest first. */
  index: number
  /** Its place among its message's matches. */
  ordinal: number
}

export function findBotMatches(rows: readonly BotChatRow[], query: string): BotChatFindMatch[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return []
  const matches: BotChatFindMatch[] = []
  let index = 0
  for (const row of rows) {
    if (row.kind !== 'message') continue
    const text = botFindText(row.message).toLowerCase()
    if (!text) continue
    let from = 0
    let ordinal = 0
    while ((from = text.indexOf(needle, from)) >= 0) {
      matches.push({ messageId: row.message.id, index, ordinal })
      index += 1
      ordinal += 1
      from += needle.length
    }
  }
  return matches
}

/** The count beside the field: "3 of 12", "No matches", or "Searching…" while older messages still load. */
export function botFindCount(current: number, total: number, query: string, pending: boolean): string {
  if (!query.trim()) return ''
  if (!total) return pending ? 'Searching…' : 'No matches'
  return `${current + 1} of ${total}${pending ? '…' : ''}`
}

/** The parts of a message's row whose text find paints: its words, never its buttons, quote or steps. */
const SCOPE_SELECTOR = '.bot-msg__text, .bot-you-bubble, .bot-action-card, .bot-question-settled'
const SKIP_SELECTOR = 'button, svg, .bot-reaction, [aria-hidden="true"]'
export const FIND_HIGHLIGHT = 'mousse-bot-find'
export const FIND_HIGHLIGHT_CURRENT = 'mousse-bot-find-current'

/** Every occurrence of `needle` (lowercase) in the text of `article`'s scopes, in reading order. */
export function findRanges(article: Element, needle: string): Range[] {
  const ranges: Range[] = []
  if (!needle) return ranges
  for (const scope of Array.from(article.querySelectorAll(SCOPE_SELECTOR))) {
    if (scope.parentElement?.closest(SCOPE_SELECTOR)) continue
    const segments: Array<{ node: Text; start: number }> = []
    let text = ''
    const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) => {
        const skipped = node.parentElement?.closest(SKIP_SELECTOR)
        return skipped && scope.contains(skipped) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT
      },
    })
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      segments.push({ node: node as Text, start: text.length })
      text += (node as Text).data
    }
    const lower = text.toLowerCase()
    let from = 0
    while ((from = lower.indexOf(needle, from)) >= 0) {
      const end = from + needle.length
      const first = segmentAt(segments, from)
      const last = segmentAt(segments, end - 1)
      if (first && last) {
        const range = document.createRange()
        range.setStart(first.node, from - first.start)
        range.setEnd(last.node, end - last.start)
        ranges.push(range)
      }
      from = end
    }
  }
  return ranges
}

function segmentAt(segments: ReadonlyArray<{ node: Text; start: number }>, offset: number) {
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const segment = segments[index]!
    if (segment.start <= offset && offset < segment.start + segment.node.data.length) return segment
  }
  return undefined
}

function paint(all: Range[], current: Range | undefined): void {
  paintWords(FIND_HIGHLIGHT, all.filter((range) => range !== current))
  paintWords(FIND_HIGHLIGHT_CURRENT, current && [current])
}

const clearPaint = () => paint([], undefined)

/** Space kept between the current match and the edges of the transcript's visible part. */
const EDGE = 24

/**
 * Scrolls `scroller` so `box` sits in the middle of its visible part (below whatever floats over its top, as its
 * scroll-padding-top says), unless it is in view already.
 */
export function scrollBoxIntoView(scroller: HTMLElement, box: { top: number; bottom: number }): void {
  const view = scroller.getBoundingClientRect()
  const top = view.top + (parseFloat(getComputedStyle(scroller).scrollPaddingTop) || 0)
  const bottom = view.bottom
  if (bottom <= top) return
  if (box.top >= top + EDGE && box.bottom <= bottom - EDGE) return
  const delta = (box.top + box.bottom) / 2 - (top + bottom) / 2
  scroller.scrollTop += delta
}

/** Scrolls `scroller` to words in it that are out of view: long ones to their start, and across in a wide table or code. */
export function bringWordsInView(words: readonly Range[], scroller: HTMLElement): void {
  // (A DOM without layout, as in tests, has no boxes for ranges: what holds the words stands in.)
  const boxOf = (range: Range) => (typeof range.getBoundingClientRect === 'function' ? range : range.startContainer.parentElement!).getBoundingClientRect()
  for (let holder = words[0]!.startContainer.parentElement; holder && holder !== scroller; holder = holder.parentElement) {
    if (holder.scrollWidth <= holder.clientWidth) continue
    const box = boxOf(words[0]!)
    const sight = holder.getBoundingClientRect()
    if (box.left < sight.left || box.right > sight.right) holder.scrollLeft += box.left - sight.left - EDGE
  }
  const { top } = boxOf(words[0]!)
  scrollBoxIntoView(scroller, { top, bottom: Math.min(boxOf(words.at(-1)!).bottom, top + scroller.clientHeight / 2) })
}

export interface BotChatFindState {
  open: boolean
  query: string
  matches: BotChatFindMatch[]
  current: number
  currentMessageId?: string
  loadingHistory: boolean
  /** What the count beside the field says. */
  count: string
  openFind(): void
  closeFind(): void
  setQuery(value: string): void
  next(): void
  prev(): void
}

export function useBotChatFind({
  botId,
  rows,
  hasMore,
  loadOlder,
  scroller,
  reveal,
}: {
  botId: string
  rows: readonly BotChatRow[]
  hasMore: boolean
  loadOlder(): Promise<boolean>
  /** The transcript's scrolling element, which holds each message's row (`article[data-message-id]`). */
  scroller: RefObject<HTMLElement | null>
  /** Loads a message when it is older than what is held and resolves its drawn row; the chat stops following its end. */
  reveal(messageId: string): Promise<HTMLElement | null>
}): BotChatFindState {
  const [open, setOpen] = useState(false)
  const [query, setQueryState] = useState('')
  // The current match by what it is, not by its number: older pages coming in renumber every match.
  const [active, setActive] = useState<{ messageId: string; ordinal: number }>()
  const [loadingHistory, setLoadingHistory] = useState(false)
  const latest = useRef({ reveal, loadOlder })
  latest.current = { reveal, loadOlder }

  useEffect(() => {
    setOpen(false)
    setQueryState('')
    setActive(undefined)
  }, [botId])

  const matches = useMemo(() => (open ? findBotMatches(rows, query) : []), [open, rows, query])
  const found = active ? matches.findIndex((match) => match.messageId === active.messageId && match.ordinal === active.ordinal) : -1
  // A new search starts at the newest match, nearest the end of the chat where the owner reads.
  const current = found >= 0 ? found : Math.max(0, matches.length - 1)
  const currentMatch = matches[current]

  // Pin the starting match, so newer messages or older pages arriving never move it.
  useEffect(() => {
    if (open && found < 0 && currentMatch) setActive({ messageId: currentMatch.messageId, ordinal: currentMatch.ordinal })
  }, [open, found, currentMatch])

  // Load older pages while the find bar is open so older messages are searchable too.
  useEffect(() => {
    if (!open || !hasMore) return
    let stopped = false
    setLoadingHistory(true)
    void (async () => {
      try {
        for (let pages = 0; !stopped && pages < 40; pages += 1) {
          const loaded = await latest.current.loadOlder()
          if (!loaded) break
        }
      } finally {
        if (!stopped) setLoadingHistory(false)
      }
    })()
    return () => {
      stopped = true
      setLoadingHistory(false)
    }
  }, [open, hasMore, botId])

  // Paint every occurrence in the drawn rows, the current one stronger, after each render that can change them.
  const needle = open ? query.trim().toLowerCase() : ''
  const currentRange = useRef<Range | undefined>(undefined)
  useLayoutEffect(() => {
    const root = scroller.current
    currentRange.current = undefined
    if (!root || !needle || !matches.length) {
      clearPaint()
      return
    }
    const ids = new Set(matches.map((match) => match.messageId))
    const all: Range[] = []
    for (const article of Array.from(root.querySelectorAll<HTMLElement>('article.bot-msg[data-message-id]'))) {
      const id = article.dataset.messageId!
      if (!ids.has(id)) continue
      const ranges = findRanges(article, needle)
      all.push(...ranges)
      if (currentMatch?.messageId === id) currentRange.current = ranges[currentMatch.ordinal] ?? ranges[0]
    }
    paint(all, currentRange.current)
  })
  useEffect(() => clearPaint, [])

  // Bring the current match into view when it changes (a new search, Next, Previous), not when other rows change.
  const target = open && currentMatch ? `${query}\u0000${currentMatch.messageId}\u0000${currentMatch.ordinal}` : ''
  useEffect(() => {
    if (!target || !currentMatch) return
    let live = true
    void latest.current.reveal(currentMatch.messageId).then((article) => {
      const root = scroller.current
      if (!live || !article || !root) return
      const range = findRanges(article, needle)[currentMatch.ordinal]
      // (A DOM without layout, as in tests, has no boxes for ranges: the row stands in.)
      const box = typeof range?.getBoundingClientRect === 'function' ? range.getBoundingClientRect() : undefined
      scrollBoxIntoView(root, box && box.height > 0 ? box : article.getBoundingClientRect())
    })
    return () => { live = false }
    // `target` names the match; its row is read when it lands.
  }, [target])

  const setQuery = useCallback((value: string) => {
    setQueryState(value)
    setActive(undefined)
  }, [])

  const openFind = useCallback(() => {
    setOpen(true)
  }, [])

  const closeFind = useCallback(() => {
    setOpen(false)
    setQueryState('')
    setActive(undefined)
    clearPaint()
  }, [])

  const jump = useCallback((step: number) => {
    if (!matches.length) return
    const next = matches[(current + step + matches.length) % matches.length]!
    setActive({ messageId: next.messageId, ordinal: next.ordinal })
  }, [matches, current])

  const next = useCallback(() => jump(1), [jump])
  const prev = useCallback(() => jump(-1), [jump])
  const pending = loadingHistory && hasMore

  return {
    open,
    query,
    matches,
    current,
    currentMessageId: currentMatch?.messageId,
    loadingHistory: pending,
    count: botFindCount(current, matches.length, query, pending),
    openFind,
    closeFind,
    setQuery,
    next,
    prev,
  }
}
