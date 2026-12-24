// What the person did not hear of a reply read aloud in voice chat, measured from the sound that really played, as on
// the desktop (renderer/voice/unheard). Voice chat tells the computer just before their next words
// (`threads.noteHeard`, `bots.chat.heard`), and the agent decides what is worth saying again.
import type { Token, Tokens } from 'marked'
import { HEARD_PARTS_MAX, heardText, type HeardPart } from '../../connection/heardReply'
import { lexMarkdown } from '../timeline/markdownLexer'

/** How much of a clip came out of the speaker. */
export interface ClipPlayed {
  /** From 0 (never started) to 1 (to its end). */
  share: number
  /** Its length at normal speed, once the phone knows it. */
  seconds?: number
}

/** One sentence of a reply, as the chat shows it. */
export interface SpokenSentence {
  /** Null for what the voice only mentions and the chat shows: code, a large table. It is never told as missed. */
  text: string | null
  /** Its length as read, in characters: its share of the sound. */
  weight: number
  /** How much of `weight` was heard. */
  heard: number
}

/** Text read in one request, and the sound that came for it. */
export interface SpokenPiece {
  text: string
  /** The pause after it. */
  pauseMs: number
  /** Its sentences in order, each with the words of it this piece reads: a long sentence can span two pieces. */
  spans: { sentence: SpokenSentence; text: string | null; weight: number }[]
  /** Its clips so far, by their place in the player. */
  clips: { at: number; bytes: number }[]
  /** All its clips came. */
  whole: boolean
}

/** Stopped this close to a sentence's end it counts as heard, and this close to its start as not heard. */
const TOLERANCE_SECONDS = 0.25
/** How fast a voice reads at normal speed, for a piece whose length is not known yet. */
const CHARS_PER_SECOND = 15
/** What the computer says in place of a code block or a large table ("There is code in the chat."). */
const MENTION_WEIGHT = 30
/** The largest table the computer reads out; it only mentions a larger one. */
const READ_TABLE = { rows: 3, columns: 3, characters: 180 }

/** A dot that ends a list number or a short abbreviation, not a sentence. */
const NOT_AN_END = /(?:^|\s)(?:\d+|[A-Za-z]\.[A-Za-z]|Mr|Mrs|Ms|Dr|St|vs)\.$/

function plain(tokens: readonly Token[] | undefined): string {
  return (tokens ?? []).map((token): string => {
    if (token.type === 'br') return ' '
    if (token.type === 'image' || token.type === 'html') return ''
    if ('tokens' in token && token.tokens?.length) return plain(token.tokens)
    return 'text' in token && typeof token.text === 'string' ? token.text : ''
  }).join('')
}

function sentencesOf(text: string): string[] {
  const found: string[] = []
  let from = 0
  for (const stop of text.matchAll(/[.!?…]["'”’)\]]*\s+|[。！？][”’」』）]*/gu)) {
    const end = stop.index + stop[0].length
    if (NOT_AN_END.test(text.slice(from, end).trimEnd())) continue
    found.push(text.slice(from, end))
    from = end
  }
  found.push(text.slice(from))
  return found.map((sentence) => sentence.replace(/\s+/g, ' ').trim()).filter((sentence) => /[\p{L}\p{N}]/u.test(sentence))
}

/** The sentences of a piece of a reply, as the chat shows them: without marks, link addresses, code or pictures. */
export function spokenSentences(markdown: string): SpokenSentence[] {
  const sentences: SpokenSentence[] = []
  const say = (text: string): void => { for (const sentence of sentencesOf(text)) sentences.push({ text: sentence, weight: sentence.length, heard: 0 }) }
  const mention = (): void => { sentences.push({ text: null, weight: MENTION_WEIGHT, heard: 0 }) }
  const walk = (tokens: readonly Token[]): void => {
    for (const token of tokens) {
      if (token.type === 'code') mention()
      else if (token.type === 'list') for (const item of (token as Tokens.List).items) walk(item.tokens)
      else if (token.type === 'blockquote') walk(token.tokens ?? [])
      else if (token.type === 'table') {
        const { header, rows } = token as Tokens.Table
        const lines = rows.map((row) => row.map((cell) => plain(cell.tokens)).filter(Boolean).join(', '))
        if (rows.length > READ_TABLE.rows || header.length > READ_TABLE.columns || lines.join('').length > READ_TABLE.characters) mention()
        else for (const line of lines) sentences.push({ text: line, weight: line.length || 1, heard: 0 })
      } else if (token.type === 'paragraph' || token.type === 'heading' || token.type === 'text') say(plain([token]))
    }
  }
  walk(lexMarkdown(markdown))
  return sentences
}

/** Bytes of sound for each character read, learned from the pieces whose sound is all here. */
export function bytesPerCharacter(pieces: readonly SpokenPiece[]): number | undefined {
  let bytes = 0
  let characters = 0
  for (const piece of pieces) {
    if (!piece.whole || !piece.clips.length) continue
    bytes += sizeOf(piece)
    characters += weightOf(piece)
  }
  return characters && bytes ? bytes / characters : undefined
}

const sizeOf = (piece: SpokenPiece) => piece.clips.reduce((sum, clip) => sum + clip.bytes, 0)
const weightOf = (piece: SpokenPiece) => piece.spans.reduce((sum, span) => sum + span.weight, 0)

/**
 * Counts what was heard of a piece into its sentences. The computer sends sound without saying which words are in it, so
 * the share of the piece that played is spread over its sentences by their length.
 */
export function countHeard(piece: SpokenPiece, played: readonly ClipPlayed[], bytesPerChar?: number): void {
  const received = sizeOf(piece)
  const weight = weightOf(piece)
  if (!weight) return
  if (piece.whole && !received) {
    // The voice had nothing to say for it: nobody missed it.
    for (const span of piece.spans) span.sentence.weight -= span.weight
    return
  }
  let heardBytes = 0
  let bytesPerSecond: number | undefined
  for (const clip of piece.clips) {
    const { share = 0, seconds } = played[clip.at] ?? {}
    heardBytes += clip.bytes * share
    if (seconds) bytesPerSecond ??= clip.bytes / seconds
  }
  if (!heardBytes) return
  // More of a piece may still come: how much is known only from how the voice read so far.
  const expected = weight * (bytesPerChar ?? (bytesPerSecond ? bytesPerSecond / CHARS_PER_SECOND : 0))
  const total = piece.whole ? received : Math.max(received, expected)
  let position = (heardBytes / total) * weight
  const tolerance = TOLERANCE_SECONDS * (bytesPerSecond ? (weight * bytesPerSecond) / total : CHARS_PER_SECOND)
  const near = (length: number) => Math.min(tolerance, length / 2)
  // Without the piece's last sound, its last sentence was not heard whole.
  const last = piece.spans.at(-1)!.weight
  if (!piece.whole) position = Math.min(position, Math.max(weight - last, weight - near(last) - 1))
  for (const { sentence, weight: length } of piece.spans) {
    const heard = Math.max(0, Math.min(length, position))
    sentence.heard += length - heard <= near(length) ? length : heard <= near(length) ? 0 : heard
    position -= length
  }
}

/** Heard to its end, but for rounding. */
export const heardWhole = (sentence: SpokenSentence): boolean => sentence.heard >= sentence.weight - 1e-6

/**
 * What was not heard of a reply, in order; empty when all of it was. `more`: it is still being written, and what it adds
 * is not read aloud.
 */
export function heardNote(sentences: readonly SpokenSentence[], more = false): HeardPart[] {
  const parts: HeardPart[] = []
  let part: HeardPart | undefined
  let whole: string | undefined
  for (const sentence of sentences) {
    const { text } = sentence
    if (text === null || sentence.weight <= 0) continue
    if (heardWhole(sentence)) {
      whole = text
      part = undefined
      continue
    }
    const cut = sentence.heard > 0
    // A sentence begun after ones that were not heard is another place the voice stopped at.
    if (!part || cut) parts.push((part = whole ? { heard: heardText(whole) } : {}))
    whole = undefined
    if (cut) part.cut = heardText(text)
    else part.missed = heardText(part.missed ? `${part.missed} ${text}` : text)
  }
  if (more) {
    if (part) part.more = true
    else parts.push({ ...(whole ? { heard: heardText(whole) } : {}), more: true })
  }
  return parts.slice(-HEARD_PARTS_MAX)
}
