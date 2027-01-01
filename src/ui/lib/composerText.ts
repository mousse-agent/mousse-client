// Text rules the composer shares with the desktop's: the empty thread's welcome line, the `@` and mid-message `/`
// queries read up to the caret, the edit a pick makes, and tagging another bot in a bot chat.
// Ported from mousse-mobile core/src/composer_text.rs and suggestions.rs, which follow the desktop's renderer.
import type { ReactNode } from 'react'
import { bareLinkLength, bareLinkStart, parseMousseLink, WORD_CHAR, type MousseLink } from './mousseLinks'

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

/** Somebody a Group's message can name: a person, a bot or everyone. */
export interface Nameable extends TaggableBot {
  /** Not there yet: a pick asks to add them, and leaves the text as it is until they are (`ComposerNames.arrived`). */
  adds?(at: { start: number; words: string }): void
}

/** The most rows of the list. Typing on is quicker than scrolling. */
const MOST_NAMES = 50
/** Longer than anybody types to find a name. */
const LONGEST_NAME = 80
const plain = (words: string) => words.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

/** The `@` that ends `before` with a name being typed after it. A name can have spaces, unlike what `mentionQuery` finds. */
export function nameQuery(before: string): CaretQuery | undefined {
  const start = before.lastIndexOf('@')
  if (start < 0 || before.length - start > LONGEST_NAME || (start > 0 && !opensToken(before[start - 1])) || insideFence(before)) return undefined
  return { query: before.slice(start + 1), start }
}

/**
 * The names for what is typed after the `@`: those that begin with it, then those with a later word that does, then those
 * that only hold it. Alike, they keep their order. With a space in it, it is a name only while one begins with it.
 */
export function likeliestNames(names: readonly Nameable[], query: string): Nameable[] {
  const wanted = plain(query)
  const fit = (name: string) => {
    const at = name.indexOf(wanted)
    return at <= 0 ? at : /\s/.test(query) ? -1 : name.split(/[\s_-]+/).some((word) => word.startsWith(wanted)) ? 1 : 2
  }
  return names.map((one) => ({ one, fit: fit(plain(one.name)) })).filter((row) => row.fit >= 0).sort((a, b) => a.fit - b.fit).slice(0, MOST_NAMES).map((row) => row.one)
}

/** Whose whole name ends `before`, in any letters, as long as nobody else has it. */
export function wholeName(before: string, names: () => readonly Nameable[]): BotToken | undefined {
  const typed = nameQuery(before)
  if (!typed?.query) return undefined
  const [one, ...others] = names().filter(({ name, adds }) => !adds && name.toLowerCase() === typed.query.toLowerCase())
  return one && !others.length ? { id: one.id, name: one.name, start: typed.start, end: before.length } : undefined
}

/**
 * Who was named just now, by typing their whole name and going on. What ends the name is new and its `@` is not, so a
 * pasted name names nobody. A phone's keyboard may put in the end of the name and the space in one go.
 */
export function nameTyped(previous: string, next: string, caret: number, names: () => readonly Nameable[]): BotToken | undefined {
  const from = changeBetween(previous, next, caret).prefix
  const end = runStart(next.slice(0, caret), (char) => isSpace(char) || '.,;:!?)]}'.includes(char))
  const one = end < caret && end >= from ? wholeName(next.slice(0, end), names) : undefined
  return one && one.start < from ? one : undefined
}

/** A bot's name as a tag shows it: no brackets, backslashes or line breaks, at most 60 characters, `bot` when empty. */
function tagName(name: string): string {
  const joined = name.replace(/[[\]\\\r\n]/g, ' ').split(/\s+/).filter(Boolean).join(' ')
  const cut = [...joined].slice(0, 60).join('').trim()
  return cut || 'bot'
}

/** The desktop's tag for another bot in a message: `[@Name](mousse://bot/<id>)` (src/shared/botLink.ts). */
export const botTag = (bot: TaggableBot) => `[@${tagName(bot.name)}](mousse://bot/${bot.id})`

/** The word the composer shows for a picked name: `@Name`. A Group's message goes with it, so it is the whole name. */
export const botMention = (name: string) => `@${name.trim() || 'bot'}`

/** The most of a thread's title a draft shows: what fits one line of the message box of a narrow phone, beside its buttons. */
const THREAD_TITLE_CHARS = 18

/** How a thread's chip starts in the draft: an invisible mark, then a blank the width of its icon, kept on one line. */
export const THREAD_CHIP_HEAD = '\u2068\u2003\u2060'

/**
 * The characters that stand in the draft for a thread's link until the message goes, as in the desktop's composer
 * (composerThreadChips.ts): the thread's title between two invisible marks, with a blank for the icon the composer
 * draws there. The marks are no whitespace, so trimming the draft leaves them, and the chip stays on one line.
 */
export function threadMention(title: string): string {
  const flat = title.replace(/[\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, '').split(/\s+/).filter(Boolean).join(' ')
  const characters = [...flat]
  const short = characters.length > THREAD_TITLE_CHARS ? `${characters.slice(0, THREAD_TITLE_CHARS - 1).join('').trimEnd()}…` : flat || 'Thread'
  return `${THREAD_CHIP_HEAD}\u00a0${short.replace(/ /g, '\u00a0').replace(/-/g, '\u2011')}\u00a0\u2069`
}

/** Somebody picked from the `@` list, where the `@Name` stands in the draft; or a thread, where its chip stands for its link. */
export interface BotToken {
  /** The bot's id, that of whom a Group's message names, or the thread's whole link. */
  id: string
  name: string
  start: number
  end: number
  thread?: true
  /** A thread whose title this phone did not know yet: its chip says Thread until it does. */
  unnamed?: true
}

/** What the token reads in the draft. */
const tokenWords = (token: BotToken) => (token.thread ? threadMention(token.name) : botMention(token.name))

/** Whether `text[start, end)` still reads as the token. */
const tokenHolds = (text: string, token: BotToken) => text.slice(token.start, token.end) === tokenWords(token)

/**
 * Where `previous` changed into `next`: `previous[prefix, changedEnd)` was replaced, and the text grew by `delta`. The
 * `caret` after the change says which of two letters that are the same it was: "@Sam @Lee" without its first name is "@Lee".
 */
function changeBetween(previous: string, next: string, caret = next.length): { prefix: number; changedEnd: number; delta: number } {
  const most = Math.min(previous.length, caret - Math.max(0, next.length - previous.length))
  let prefix = 0
  while (prefix < most && previous[prefix] === next[prefix]) prefix += 1
  let suffix = 0
  while (suffix < previous.length - prefix && suffix < next.length - prefix && previous[previous.length - 1 - suffix] === next[next.length - 1 - suffix]) suffix += 1
  return { prefix, changedEnd: previous.length - suffix, delta: next.length - previous.length }
}

/**
 * The tokens after the draft changed from `previous` to `next`: those before or after the changed part move with it,
 * and one the change touches (or that no longer reads as it did) goes, as a deleted chip does on the desktop.
 */
export function remapBotTokens(previous: string, next: string, tokens: readonly BotToken[], caret?: number): BotToken[] {
  if (previous === next) return tokens.filter((token) => tokenHolds(next, token))
  const { prefix, changedEnd, delta } = changeBetween(previous, next, caret)
  return tokens.flatMap((token) => {
    const moved = token.end <= prefix ? token : token.start >= changedEnd ? { ...token, start: token.start + delta, end: token.end + delta } : undefined
    return moved && tokenHolds(next, moved) ? [moved] : []
  })
}

/**
 * The message as it goes: each picked bot's `@Name` that still stands on its own as a word becomes the desktop's tag
 * for that bot's id, and each thread's chip its link. Anything else, another `@Name` with the same text included,
 * stays as typed.
 */
export function expandBotTokens(text: string, tokens: readonly BotToken[]): string {
  const linked = withThreadLinks(text, tokens)
  let out = linked.text
  for (const token of linked.tokens.sort((a, b) => b.start - a.start)) {
    if (standsAlone(out, token)) out = out.slice(0, token.start) + botTag(token) + out.slice(token.end)
  }
  return out
}

/** What would run on into a link right before it. */
const RUNS_ON = /[\p{L}\p{N}_:/-]/u

/**
 * `text` with each thread's link in place of its chip, set apart from words typed right against it, and the picked
 * bots where they stand then. Words that leave the box (kept as a draft, sent, copied) go like this, so a link is never
 * lost with the tokens.
 */
export function withThreadLinks(text: string, tokens: readonly BotToken[]): { text: string; tokens: BotToken[] } {
  let out = text
  let bots = tokens.filter((token) => !token.thread)
  for (const token of tokens.filter((entry) => entry.thread && tokenHolds(text, entry)).sort((a, b) => b.start - a.start)) {
    const before = out.slice(0, token.start)
    const after = out.slice(token.end)
    const next = `${before}${WORD_CHAR.test(before.slice(-1)) ? ' ' : ''}${token.id}${RUNS_ON.test(after.slice(0, 1)) ? ' ' : ''}${after}`
    const grown = next.length - out.length
    bots = bots.map((bot) => (bot.start >= token.end ? { ...bot, start: bot.start + grown, end: bot.end + grown } : bot))
    out = next
  }
  return { text: out, tokens: bots }
}

/** A thread's whole id. A shorter one may be a link still being typed. */
const WHOLE_THREAD_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

/**
 * The draft with each thread's link as its chip, or undefined when nothing changes. The chip has the thread's title
 * (`titleOf`); a whole link to a thread this phone can't name says Thread, and gets its title once it is known. A link
 * in code or in a Markdown link's target stays. At the draft's end a space follows, so typing goes on.
 */
export function nameThreadLinks(text: string, tokens: readonly BotToken[], titleOf: (link: MousseLink) => string | undefined): { text: string; tokens: BotToken[] } | undefined {
  let out = text
  let held = [...tokens]
  for (const token of tokens.filter((entry) => entry.unnamed && tokenHolds(text, entry)).sort((a, b) => b.start - a.start)) {
    const link = parseMousseLink(token.id)
    const title = link && titleOf(link)
    if (!title) continue
    const next = `${out.slice(0, token.start)}${threadMention(title)}${out.slice(token.end)}`
    const named: BotToken = { id: token.id, name: title, start: token.start, end: token.start + threadMention(title).length, thread: true }
    held = [...remapBotTokens(out, next, held.filter((entry) => entry !== token)), named]
    out = next
  }
  for (let from = 0; ;) {
    const found = bareLinkStart(out.slice(from), out[from - 1])
    if (found < 0) break
    const start = from + found
    const end = start + bareLinkLength(out, start)
    const link = parseMousseLink(out.slice(start, end))
    from = end
    // A title may hold a link of its own.
    if (held.some((token) => token.start < end && token.end > start)) continue
    const literal = out.slice(0, start).endsWith('](') || (out.slice(0, start).split('`').length - 1) % 2 === 1
    if (link?.kind !== 'thread' || literal) continue
    const known = titleOf(link)
    if (!known && !WHOLE_THREAD_ID.test(link.id)) continue
    const title = known || 'Thread'
    const token: BotToken = { id: link.href, name: title, start, end: start + threadMention(title).length, thread: true, ...(known ? {} : { unnamed: true as const }) }
    const next = `${out.slice(0, start)}${threadMention(title)}${out.slice(end) || ' '}`
    held = [...remapBotTokens(out, next, held), token]
    out = next
    from = token.end
  }
  return out === text ? undefined : { text: out, tokens: held }
}

/**
 * A deletion that cuts into a thread's chip takes all of it, as Backspace after a chip does on the desktop: the
 * draft then, and its caret. Undefined for any other change.
 */
export function withoutCutThreads(previous: string, next: string, tokens: readonly BotToken[]): { text: string; caret: number } | undefined {
  const { prefix, changedEnd, delta } = changeBetween(previous, next)
  if (changedEnd - prefix !== -delta) return undefined
  const cut = tokens.filter((token) => token.thread && token.start < changedEnd && token.end > prefix)
  if (!cut.length) return undefined
  const start = Math.min(prefix, ...cut.map((token) => token.start))
  const end = Math.max(changedEnd, ...cut.map((token) => token.end))
  return { text: previous.slice(0, start) + previous.slice(end), caret: start }
}

/**
 * Where a caret put inside a thread's chip goes, as words typed there would break the link: past it when an arrow key
 * stepped in from one side (`before` is where the caret was), else to the nearer side. Undefined outside a chip.
 */
export function caretOffChip(at: number, before: number, tokens: readonly BotToken[]): number | undefined {
  const chip = tokens.find((token) => token.thread && token.start < at && at < token.end)
  if (!chip) return undefined
  if (before === chip.end && at === chip.end - 1) return chip.start
  if (before === chip.start && at === chip.start + 1) return chip.end
  return at - chip.start < chip.end - at ? chip.start : chip.end
}

/** Whether the token still reads `@Name` in `text`, as a word of its own. */
function standsAlone(text: string, token: BotToken): boolean {
  if (!tokenHolds(text, token)) return false
  const previous = text[token.start - 1]
  const next = text[token.end]
  return (previous === undefined || opensToken(previous))
    && (next === undefined || !/[\p{L}\p{N}\p{M}_-]/u.test(next))
}

/** Those picked whom `text` still names, each once, for a message that carries their ids beside its words. */
export const namedBots = (text: string, tokens: readonly BotToken[]): string[] =>
  [...new Set(tokens.filter((token) => !token.thread && standsAlone(text, token)).map((token) => token.id))]

/** Characters as a person counts them (an emoji is one), for the welcome mark. */
export function visibleLength(text: string): number {
  if (typeof Intl !== 'undefined' && 'Segmenter' in Intl) {
    let count = 0
    for (const _ of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)) count += 1
    return count
  }
  return [...text].length
}
