// The words of a reply that fade in: cut between characters as a person sees them, wherever the text that came ended.
import { describe, expect, it } from 'vitest'
import type { Token } from 'marked'
import { decode, keepWritten } from '../../src/ui/timeline/Markdown'
import { lexMarkdown } from '../../src/ui/timeline/markdownLexer'
import { mapTokens } from '../../src/ui/timeline/mapTokens'
import { fadeWords, type FadingText, type WordFades } from '../../src/ui/timeline/wordFades'

/** Draws `texts` one after the other, `every` ms apart. What each text token is drawn as at the end: its pieces, and which are new. */
function draws(texts: string[], { every = 30, hold = false } = {}) {
  let last: WordFades | undefined
  for (const [index, text] of texts.entries()) {
    const tokens = keepWritten(last?.source, lexMarkdown(text))
    last = fadeWords(tokens, tokens.length - 1, last, { still: false, hold, now: index * every, words: decode })
  }
  const pieces: Array<{ text: string; fresh?: boolean }> = []
  mapTokens(last!.tokens as Token[], (token) => {
    if ('steps' in token) for (const piece of [{ text: (token as FadingText).stands }, ...(token as FadingText).steps]) if (piece.text) pieces.push({ text: piece.text, ...('fresh' in piece ? { fresh: piece.fresh } : {}) })
    return token
  })
  return pieces
}
const letters = (text: string) => [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)].map(({ segment }) => segment)

describe('the words that fade in', () => {
  it('are cut between characters, never inside one', () => {
    for (const character of ['\u{1F600}', '\u{1F469}\u200D\u{1F4BB}', '\u{1F1EE}\u{1F1F3}', '\u{1F44D}\u{1F3FD}', 'e\u0301', '\u2764\uFE0F', '1\uFE0F\u20E3', '\u0915\u094D\u0937\u093F']) {
      const shown = `ab${character}${character}c`
      for (let end = 1; end < character.length * 2 + 3; end += 1) {
        // What came first ended anywhere, inside a character too, with a mark open around it or not.
        for (const open of ['', '**', 'x **']) {
          const texts = [`${open}${shown.slice(0, end)}`, `${open}${shown}${open && '**'} and`]
          const pieces = draws(texts).map(({ text }) => text)
          const whole = `${open.replace('**', '')}${shown} and`
          expect(pieces.join('')).toBe(whole)
          expect(pieces.flatMap(letters), JSON.stringify(texts)).toEqual(letters(whole))
        }
      }
    }
  })

  it('are those that came, also as the mark around words before them closes', () => {
    expect(draws(['one **bo', 'one **bold** and `co', 'one **bold** and `code` then'])).toEqual([
      { text: 'one ' }, { text: 'bo' }, { text: 'ld', fresh: false }, { text: ' and ', fresh: false }, { text: ' then', fresh: true },
    ])
  })

  it('leave a finished block plain again, but not while words are selected', () => {
    const texts = ['Welcome', 'Welcome\n\nHere', 'Welcome\n\nHere are']
    expect(draws(texts, { every: 400 }).map(({ text }) => text)).toEqual(['Here', ' are'])
    expect(draws(texts, { every: 400, hold: true }).map(({ text }) => text)).toEqual(['Welcome', 'Here', ' are'])
  })
})
