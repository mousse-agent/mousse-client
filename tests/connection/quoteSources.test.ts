import { describe, expect, it } from 'vitest'
import { contextAfter, contextBefore, quoteSourcesNote, sameQuotes, sentQuoteSource, splitQuoteNote, withQuoteNote } from '../../src/connection/quoteSources'
import { parseUserContent } from '../../src/connection/timelineItems'

const place = { part: 0, start: 37, end: 52, before: 'On the laptop, ', after: ' with a clean folder.' }
const NOTE = quoteSourcesNote(['retry the build'], [{ quote: 0, messageId: 'm7', ...place }])

describe('the note that tells the agent where a message’s quotes are from', () => {
  it('reads as the desktop writes it, one line for each quote with a known place', () => {
    // Two quotes with the same words, one with no known place, and a whole message.
    expect(quoteSourcesNote(['retry the build', 'retry the build', 'typed by hand', 'Done.'], [
      { quote: 0, messageId: 'm7', ...place },
      { quote: 1, messageId: 'm9', part: 2, start: 0, end: 15, before: '', after: '' },
      { quote: 3, messageId: 'm4' },
    ])).toBe([
      '[Mousse references data="%5B%5D"]',
      'Where the quotes in this message were selected. Its sender does not see this note. thread_read shows a message by its id.',
      '- quote 1 ("retry the build"): message m7, offsets 37–52 in its text as shown, right after "On the laptop, ", right before " with a clean folder."',
      '- quote 2 ("retry the build"): message m9, offsets 0–15 in its text as shown (part 2), at its start, at its end',
      '- quote 4 ("Done."): the whole of message m4',
      '[/Mousse references]',
    ].join('\n'))
    expect(quoteSourcesNote(['typed by hand'], [])).toBe('')
    // Selected on into the next message.
    expect(quoteSourcesNote(['the disk. Then retry'], [{ quote: 0, messageId: 'm7', part: 0, start: 6, end: 21, before: 'First ', after: '', goesOn: true }])).toContain(
      'message m7, offsets 6–21 in its text as shown, right after "First ", to its end, where the quote goes on into what comes after it\n')
  })

  it('never shows: a sent message has its words alone, a queued one its words and files', () => {
    const words = '> retry the build\n\nwhy this one?'
    expect(parseUserContent(withQuoteNote(words, NOTE))).toEqual({ text: words, files: [], references: [] })
    const files = '[Attached files: log.txt (/tmp/log.txt)]'
    // The computer adds the files line after the note; an edit puts the note before it, where the line is looked for.
    for (const content of [`${withQuoteNote(words, NOTE)}\n\n${files}`, withQuoteNote(`${words}\n\n${files}`, NOTE)]) {
      expect(content.endsWith(files)).toBe(true)
      expect(splitQuoteNote(content)).toEqual({ content: `${words}\n\n${files}`, note: NOTE })
    }
    expect(splitQuoteNote(words)).toEqual({ content: words, note: '' })
  })

  it('goes with a message only while its quotes stay the same, and never makes it too long', () => {
    expect(sameQuotes('> a\n\nwhy?', '> a\n\nwhy not?')).toBe(true)
    expect(sameQuotes('> a\n\nwhy?', '> b\n\nwhy?')).toBe(false)
    expect(sameQuotes('> a\n\n> a\n\nwhy?', '> a\n\nwhy?')).toBe(false)
    const long = 'x'.repeat(512 * 1024 - 20)
    expect(withQuoteNote(long, NOTE)).toBe(long)
  })

  it('cuts the words around a quote without splitting an emoji', () => {
    expect(contextBefore(`${'a'.repeat(10)}🚀${'b'.repeat(79)}`)).toBe(`…${'b'.repeat(79)}`)
    expect(contextAfter(`${'b'.repeat(79)}🚀 and more`)).toBe(`${'b'.repeat(79)}…`)
  })

  it('takes only a well-formed source from a computer', () => {
    expect(sentQuoteSource({ quote: 1, messageId: 'm7', ...place, extra: 1 })).toEqual({ quote: 1, messageId: 'm7', ...place })
    for (const bad of [null, 'm7', { quote: 0 }, { quote: -1, messageId: 'm7', ...place }, { quote: 0, messageId: '', ...place }, { quote: 0, messageId: 'm7', ...place, end: 37 }]) expect(sentQuoteSource(bad)).toBeUndefined()
  })
})
