// Text rules the composer shares with the desktop's: the empty thread's welcome line, the `@` and mid-message `/`
// queries read up to the caret, the edit a pick makes, and tagging another bot in a bot chat.
// Ported from mousse-mobile core/src/composer_text.rs and suggestions.rs, which follow the desktop's renderer.
import type { ReactNode } from 'react'

/** The desktop's welcome lines for an empty thread, by local time of day (emptyThreadHeadline.ts). */
const MORNING = ['Morning. What are we building?', 'Fresh start. What’s first?', 'What are we starting on today?']
const AFTERNOON = ['What should we build?', 'What’s next?', 'What are we working on?']
const EVENING = ['Evening session?', 'What are we making tonight?', 'What’s on for tonight?']
const LATE_NIGHT = ['Up late brainstorming?', 'Night owl mode. What’s the idea?', 'Late one. What are we building?']

/** The desktop's FNV-1a over the seed's UTF-16 units, so one thread gets the same line on every device. */
function hashSeed(seed: string): number {
  let hash = 0x811c9dc5
  for (let index = 0; index < seed.length; index += 1) {
    hash = Math.imul(hash ^ seed.charCodeAt(index), 0x01000193) >>> 0
  }
  return hash
}

/**
 * The empty thread's welcome line: by the local `hour` (morning 5–11, afternoon 12–17, evening 18–22, late night
 * 23–4) and, within that, by `seed` (the thread's id), so one thread keeps its line.
 */
export function welcomeLine(hour: number, seed: string): string {
  const lines = hour >= 5 && hour <= 11 ? MORNING : hour >= 12 && hour <= 17 ? AFTERNOON : hour >= 18 && hour <= 22 ? EVENING : LATE_NIGHT
  return lines[hashSeed(seed) % lines.length]
}

/** Characters a draft needs for the welcome mark to be full. */
export const FULL_MARK_CHARACTERS = 200

/** How full the welcome mark is for a draft of `length` characters, 0 to 1. */
export const markFill = (length: number) => Math.max(0, Math.min(1, length / FULL_MARK_CHARACTERS))

const insideFence = (text: string) => (text.split('```').length - 1) % 2 === 1
const isSpace = (char: string) => /\s/.test(char)

/** Where the run of `accepts` characters that ends `text` starts. */
function runStart(text: string, accepts: (char: string) => boolean): number {
  let start = text.length
  while (start > 0 && accepts(text[start - 1])) start -= 1
  return start
}

/** What may follow `@` in a mention query: brackets, quotes and another `@` end it. */
const mentionChar = (char: string) => !isSpace(char) && !'()[]{}<>"\'`;:,@'.includes(char)
const opensToken = (char: string) => isSpace(char) || '([{\'"'.includes(char)

/** A word being typed at the caret: what follows its `@` or `/`, and where it starts (at that sign). */
export interface CaretQuery {
  query: string
  start: number
}

/**
 * The `@query` that ends `before` (the text before the caret), or undefined. The `@` starts the text or follows
 * whitespace or an opening bracket or quote, so `me@mail.com` stays text; nothing opens inside an unclosed ``` fence.
 */
export function mentionQuery(before: string): CaretQuery | undefined {
  const start = runStart(before, mentionChar)
  if (before[start - 1] !== '@') return undefined
  const at = start - 1
  if (at > 0 && !opensToken(before[at - 1])) return undefined
  if (insideFence(before)) return undefined
  return { query: before.slice(start), start: at }
}

/** What may follow `/` in a mid-message skill query: no `/`, so a path never reads as one. */
const slashChar = (char: string) => !isSpace(char) && !'/()[]{}<>"\'`;,@'.includes(char)

/**
 * The `/query` that ends `before` when it asks for a skill in the middle of a message: the `/` follows whitespace,
 * so `src/re` and `and/or` stay text, and a `/` just after the caret means a path is being edited. A `/` that starts
 * the message is the command list's, not this. Nothing opens inside an unclosed ``` fence.
 */
export function skillSlashQuery(before: string, after: string): CaretQuery | undefined {
  if (after.startsWith('/')) return undefined
  const start = runStart(before, slashChar)
  if (before[start - 1] !== '/') return undefined
  const slash = start - 1
  if (slash === 0 || !isSpace(before[slash - 1])) return undefined
  if (insideFence(before)) return undefined
  return { query: before.slice(start), start: slash }
}

/**
 * Puts `replacement` in place of `text[start, end)` (a caret query's range, so the brackets and punctuation around it
 * stay). A non-empty replacement gets a space after it unless whitespace already follows. Gives the caret after it.
 */
export function replaceRange(text: string, start: number, end: number, replacement: string): { text: string; caret: number } {
  const rest = text.slice(end)
  const inserted = replacement && !/^\s/.test(rest) ? `${replacement} ` : replacement
  return { text: text.slice(0, start) + inserted + rest, caret: start + inserted.length }
}

/** A bot the `@` list of a bot chat can tag. */
export interface TaggableBot {
  id: string
  name: string
  /** Its face in the `@` list, in place of the bot icon. */
  face?: ReactNode
  /** Whose it is, to tell bots of one name apart. */
  detail?: string
}

/** The bots for `@query`: names that start with it first, then names that hold it, at most eight. */
export function taggableBots(bots: readonly TaggableBot[], query: string): TaggableBot[] {
  const wanted = query.trim().toLowerCase()
  const holding = bots.filter((bot) => bot.name.toLowerCase().includes(wanted))
  const starts = holding.filter((bot) => bot.name.toLowerCase().startsWith(wanted))
  return [...starts, ...holding.filter((bot) => !bot.name.toLowerCase().startsWith(wanted))].slice(0, 8)
}

/** A bot's name as a tag shows it: no brackets, backslashes or line breaks, at most 60 characters, `bot` when empty. */
function tagName(name: string): string {
  const joined = name.replace(/[[\]\\\r\n]/g, ' ').split(/\s+/).filter(Boolean).join(' ')
  const cut = [...joined].slice(0, 60).join('').trim()
  return cut || 'bot'
}

/** The desktop's tag for another bot in a message: `[@Name](mousse://bot/<id>)` (src/shared/botLink.ts). */
export const botTag = (bot: TaggableBot) => `[@${tagName(bot.name)}](mousse://bot/${bot.id})`

/** The word the composer shows for a tagged bot until the message goes: `@Name`. */
export const botMention = (name: string) => `@${tagName(name)}`

/** A bot picked from the `@` list, where its `@Name` stands in the draft. */
export interface BotToken {
  id: string
  name: string
  start: number
  end: number
}

/** Whether `text[start, end)` still reads `@Name` for the token. */
const tokenHolds = (text: string, token: BotToken) => token.end - token.start === botMention(token.name).length && text.slice(token.start, token.end) === botMention(token.name)

/**
 * The tokens after the draft changed from `previous` to `next`: those before or after the changed part move with it,
 * and one the change touches (or that no longer reads `@Name`) goes, as a deleted chip does on the desktop.
 */
export function remapBotTokens(previous: string, next: string, tokens: readonly BotToken[]): BotToken[] {
  if (previous === next) return tokens.filter((token) => tokenHolds(next, token))
  let prefix = 0
  while (prefix < previous.length && prefix < next.length && previous[prefix] === next[prefix]) prefix += 1
  let suffix = 0
  while (suffix < previous.length - prefix && suffix < next.length - prefix && previous[previous.length - 1 - suffix] === next[next.length - 1 - suffix]) suffix += 1
  const changedEnd = previous.length - suffix
  const delta = next.length - previous.length
  return tokens.flatMap((token) => {
    const moved = token.end <= prefix ? token : token.start >= changedEnd ? { ...token, start: token.start + delta, end: token.end + delta } : undefined
    return moved && tokenHolds(next, moved) ? [moved] : []
  })
}

/**
 * The message as it goes: each picked bot's `@Name` that still stands on its own as a word becomes the desktop's tag
 * for that bot's id. Anything else, another `@Name` with the same text included, stays as typed.
 */
export function expandBotTokens(text: string, tokens: readonly BotToken[]): string {
  let out = text
  for (const token of [...tokens].sort((a, b) => b.start - a.start)) {
    if (standsAlone(out, token)) out = out.slice(0, token.start) + botTag(token) + out.slice(token.end)
  }
  return out
}

/** Whether the token still reads `@Name` in `text`, as a word of its own. */
function standsAlone(text: string, token: BotToken): boolean {
  if (!tokenHolds(text, token)) return false
  const previous = text[token.start - 1]
  const next = text[token.end]
  return (previous === undefined || opensToken(previous))
    && (next === undefined || isSpace(next) || '.,;:!?)]}\'"'.includes(next))
}

/** The picked bots `text` still names, each once, for a message that carries their ids beside its words. */
export const namedBots = (text: string, tokens: readonly BotToken[]): string[] =>
  [...new Set(tokens.filter((token) => standsAlone(text, token)).map((token) => token.id))]

/** Characters as a person counts them (an emoji is one), for the welcome mark. */
export function visibleLength(text: string): number {
  if (typeof Intl !== 'undefined' && 'Segmenter' in Intl) {
    let count = 0
    for (const _ of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)) count += 1
    return count
  }
  return [...text].length
}
