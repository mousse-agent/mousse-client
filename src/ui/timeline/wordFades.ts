// The words of a reply being written fade in as they show. Only the few that still fade are elements of their own, one
// for the words of each step; once they stand they are plain text again, and a block that is finished is left alone. A
// block that is new fades in whole (timeline.css), its first words with it.
import type { Token, Tokens } from 'marked'
import { mapTokens } from './mapTokens'

/** How long words take to fade in (timeline.css). */
export const WORD_FADE_MS = 300

/** A text token of the block being written: the words that stand, then each step's that may still fade, by where they start. */
export type FadingText = Tokens.Text & { stands: string; steps: Array<{ from: number; text: string; fresh: boolean }> }
/** A code span that came with a step: it fades whole. */
export type FadingCode = Tokens.Codespan & { fresh: boolean }

interface Step { from: number; at: number }
interface Fading {
  source: Token
  /** `source` with its words marked. The same object while nothing in it changed, so it is not drawn again. */
  drawn: Token
  /** The text it shows, code spans and all. */
  shown: string
  steps: Step[]
}
export interface WordFades {
  source: Token[]
  tokens: Token[]
  /** The blocks with words that may still fade, and the last one, by where they are. */
  blocks: Map<number, Fading>
}

/** What each token in `block` shows, in the order `mapTokens` reads them: nothing for one that is not words or code. */
function textsOf(block: Token, words: (text: string) => string): string[] {
  const texts: string[] = []
  mapTokens([block], (token) => {
    texts.push(token.type === 'text' ? words((token as Tokens.Text).text) : token.type === 'codespan' ? (token as Tokens.Codespan).text : '')
    return token
  })
  return texts
}

/** `block` with the words of `steps` marked. */
function mark(block: Token, texts: readonly string[], steps: readonly Step[], now: number): Token {
  let start = 0
  let read = 0
  const [drawn] = mapTokens([block], (token) => {
    const text = texts[read++]!
    const first = start
    start += text.length
    if (token.type === 'codespan') {
      const step = steps.filter(({ from }) => from <= first).at(-1)
      return step ? { ...token, fresh: step.at === now } as FadingCode : token
    }
    if (token.type !== 'text') return token
    const at = (from: number) => Math.min(Math.max(from - first, 0), text.length)
    return {
      ...token,
      stands: text.slice(0, steps.length ? at(steps[0]!.from) : undefined),
      steps: steps.flatMap((step, index) => {
        const part = text.slice(at(step.from), index + 1 < steps.length ? at(steps[index + 1]!.from) : undefined)
        return part ? [{ from: Math.max(step.from, first), text: part, fresh: step.at === now }] : []
      }),
    } as FadingText
  })
  return drawn!
}

/** Where place `at` of `before` is in `shown`, which has lost marks that only now turn out to be syntax (`**` that closes). */
function placeIn(shown: string, before: string, at: number): number {
  let place = 0
  for (let index = 0; index < at; index++) if (before[index] === shown[place]) place += 1
  return place
}

let letters: Intl.Segmenter | undefined
/** The first place from `at` on that is not inside a character: an emoji, a flag or a letter with its accents can be several. */
function between(text: string, at: number): number {
  // None of what goes on with a character is before the accents (U+0300).
  if (at >= text.length || text.charCodeAt(at) < 0x300) return at
  letters ??= new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  const { index, segment } = letters.segment(text).containing(at)!
  return index === at ? at : index + segment.length
}

/**
 * `tokens` with the words marked that came since `last`. `still`: they were there before the reader, and show at once.
 * `hold`: the reader is selecting words, so those on screen stay the elements they are.
 */
export function fadeWords(tokens: Token[], lastContent: number, last: WordFades | undefined, { still, hold, now, words }: { still: boolean; hold: boolean; now: number; words(text: string): string }): WordFades {
  const blocks = new Map<number, Fading>()
  const drawn = [...tokens]
  for (const index of new Set([...(last?.blocks.keys() ?? []), lastContent])) {
    const source = tokens[index]
    if (!source) continue
    const before = last?.blocks.get(index)
    let steps = (before?.steps ?? []).filter(({ at }) => hold || now - at < WORD_FADE_MS)
    let fading = before
    if (before?.source !== source) {
      const texts = textsOf(source, words)
      const shown = texts.join('')
      if (before) {
        if (!still) steps.push({ from: before.shown.length, at: now })
        const grew = shown.startsWith(before.shown)
        steps = steps.map(({ from, at }) => ({ from: between(shown, grew ? from : placeIn(shown, before.shown, from)), at })).filter(({ from }) => from < shown.length)
      }
      fading = { source, drawn: mark(source, texts, steps, now), shown, steps }
    } else if (index !== lastContent && !steps.length && !hold) continue // Finished, and all its words stand: plain text again.
    blocks.set(index, fading!)
    drawn[index] = fading!.drawn
  }
  return { source: tokens, tokens: drawn, blocks }
}
