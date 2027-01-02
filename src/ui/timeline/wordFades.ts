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
  /** How many characters of the block showed. */
  length: number
  steps: Step[]
}
export interface WordFades {
  source: Token[]
  tokens: Token[]
  /** The blocks with words that may still fade, and the last one, by where they are. */
  blocks: Map<number, Fading>
}

const isWords = (token: Token): token is Tokens.Text => token.type === 'text' && typeof (token as Tokens.Text).text === 'string'

/** The block with the words of `steps` marked, and how many characters it shows. `words`: a text token's as they show. */
function mark(block: Token, steps: readonly Step[], now: number, words: (text: string) => string): { drawn: Token; length: number } {
  let length = 0
  const [drawn] = mapTokens([block], (token) => {
    const start = length
    if (token.type === 'codespan') {
      length += (token as Tokens.Codespan).text.length
      const step = steps.filter(({ from }) => from <= start).at(-1)
      return step ? { ...token, fresh: step.at === now } as FadingCode : token
    }
    if (!isWords(token)) return token
    const text = words(token.text)
    length += text.length
    const at = (from: number) => Math.min(Math.max(from - start, 0), text.length)
    return {
      ...token,
      stands: text.slice(0, steps.length ? at(steps[0]!.from) : undefined),
      steps: steps.flatMap((step, index) => {
        const part = text.slice(at(step.from), index + 1 < steps.length ? at(steps[index + 1]!.from) : undefined)
        return part ? [{ from: Math.max(step.from, start), text: part, fresh: step.at === now }] : []
      }),
    } as FadingText
  })
  return { drawn: drawn!, length }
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
      if (before && !still) steps.push({ from: before.length, at: now })
      const marked = mark(source, steps, now, words)
      steps = steps.filter(({ from }) => from < marked.length)
      fading = { source, steps, ...marked }
    } else if (index !== lastContent && !steps.length) continue // Finished, and all its words stand: plain text again.
    blocks.set(index, fading!)
    drawn[index] = fading!.drawn
  }
  return { source: tokens, tokens: drawn, blocks }
}
