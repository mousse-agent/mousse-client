import { describe, expect, it } from 'vitest'
import { HEARD_PARTS_MAX, HEARD_TEXT_MAX } from '../../src/connection/heardReply'
import { bytesPerCharacter, countHeard, heardNote, spokenSentences, type ClipPlayed, type SpokenPiece, type SpokenSentence } from '../../src/ui/speech/heardReply'

const texts = (markdown: string) => spokenSentences(markdown).map((sentence) => sentence.text)

describe('the sentences of a reply', () => {
  it.each<[string, string, Array<string | null>]>([
    ['sentences', 'It works. Does it? Yes!', ['It works.', 'Does it?', 'Yes!']],
    ['marks, links and code spans', '**Done.** See [the docs](https://example.com/a.b), or run `npm test`. Good.', ['Done.', 'See the docs, or run npm test.', 'Good.']],
    ['dots that end nothing', 'Version 3.5 is out, e.g. for Dr. Box. Fine.', ['Version 3.5 is out, e.g. for Dr. Box.', 'Fine.']],
    ['headings and lists', '## The plan\n\n1. Open it\n2. Close it', ['The plan', 'Open it', 'Close it']],
    ['quoted ends', 'She said "Go." Then left.', ['She said "Go."', 'Then left.']],
    ['a script without spaces', '好的。我来看看！', ['好的。', '我来看看！']],
    ['code, which is only mentioned', 'Run this:\n\n```sh\nmake. it. so.\n```\n\nThen wait.', ['Run this:', null, 'Then wait.']],
    ['a large table, which is only mentioned', `|a|b|\n|-|-|\n${'|1|2|\n'.repeat(4)}`, [null]],
    ['pictures and emoji, which are not read', '![a box](box.png)\n\n👍', []],
  ])('reads %s', (_, markdown, expected) => {
    expect(texts(markdown)).toEqual(expected)
  })
})

describe('how much of a reply was heard', () => {
  const REPLY = 'The first box is red. The next box is blue. The third box is pink.'
  function piece(markdown: string, clips: number[], whole = true): SpokenPiece {
    const spans = spokenSentences(markdown).map((sentence) => ({ sentence, text: sentence.text, weight: sentence.weight }))
    return { text: markdown, pauseMs: 0, spans, clips: clips.map((bytes, at) => ({ at, bytes })), whole }
  }
  const heard = (entry: SpokenPiece, played: ClipPlayed[], pace?: number) => {
    countHeard(entry, played, pace)
    return entry.spans.map(({ sentence }) => (sentence.heard >= sentence.weight ? 'whole' : sentence.heard > 0 ? 'cut' : 'none'))
  }

  it('spreads the sound of a piece over its sentences, across its clips', () => {
    expect(heard(piece(REPLY, [6000]), [{ share: 0.5, seconds: 6 }])).toEqual(['whole', 'cut', 'none'])
    expect(heard(piece(REPLY, [3000, 3000]), [{ share: 1, seconds: 3 }, { share: 0.7 }])).toEqual(['whole', 'whole', 'cut'])
    expect(heard(piece(REPLY, [3000, 3000]), [{ share: 1 }, { share: 1 }])).toEqual(['whole', 'whole', 'whole'])
    expect(heard(piece(REPLY, [6000]), [{ share: 0 }])).toEqual(['none', 'none', 'none'])
  })

  it('takes a stop within a quarter second of a sentence’s end as that sentence heard', () => {
    // Six seconds, two for each sentence.
    expect(heard(piece(REPLY, [6000]), [{ share: 1.8 / 6, seconds: 6 }])).toEqual(['whole', 'none', 'none'])
    expect(heard(piece(REPLY, [6000]), [{ share: 1.5 / 6, seconds: 6 }])).toEqual(['cut', 'none', 'none'])
    expect(heard(piece(REPLY, [6000]), [{ share: 2.2 / 6, seconds: 6 }])).toEqual(['whole', 'none', 'none'])
  })

  it('does not take the sound that came so far for the whole of a piece', () => {
    // A third of it came and played: the pace of the pieces before says how much is missing.
    const before = piece(REPLY, [6000])
    expect(heard(piece(REPLY, [2000], false), [{ share: 1, seconds: 2 }], bytesPerCharacter([before]))).toEqual(['whole', 'none', 'none'])
    // With no piece before, a usual reading pace does.
    expect(heard(piece(REPLY, [2000], false), [{ share: 1, seconds: 2 }])).toEqual(['whole', 'cut', 'none'])
    // More sound than expected still leaves its last sentence unfinished.
    expect(heard(piece(REPLY, [9000], false), [{ share: 1, seconds: 9 }], 60)).toEqual(['whole', 'whole', 'cut'])
  })

  it('leaves out what the voice had nothing to say for', () => {
    const silent = piece('Hm.', [])
    countHeard(silent, [])
    expect(heardNote(silent.spans.map((span) => span.sentence))).toEqual([])
    const failed = piece('Hm.', [], false)
    countHeard(failed, [])
    expect(heardNote(failed.spans.map((span) => span.sentence))).toEqual([{ missed: 'Hm.' }])
  })
})

describe('the note', () => {
  const line = (text: string | null, heard: number): SpokenSentence => ({ text, weight: 10, heard: heard * 10 })

  it('has a part for each stretch that was not heard', () => {
    expect(heardNote([line('A.', 1), line('B.', 0.5), line('C.', 0), line('D.', 1), line('E.', 0)])).toEqual([
      { heard: 'A.', cut: 'B.', missed: 'C.' },
      { heard: 'D.', missed: 'E.' },
    ])
    expect(heardNote([line('A.', 1), line('B.', 1)])).toEqual([])
    expect(heardNote([])).toEqual([])
  })

  it('says when more was still to come', () => {
    expect(heardNote([], true)).toEqual([{ more: true }])
    expect(heardNote([line('A.', 1)], true)).toEqual([{ heard: 'A.', more: true }])
    expect(heardNote([line('A.', 0.5)], true)).toEqual([{ cut: 'A.', more: true }])
  })

  it('never counts code as missed', () => {
    expect(heardNote([line('A.', 1), line(null, 0)])).toEqual([])
    expect(heardNote([line('A.', 0.5), line(null, 0), line('B.', 0)])).toEqual([{ cut: 'A.', missed: 'B.' }])
  })

  it('stays inside what a computer takes', () => {
    const many = heardNote(Array.from({ length: 12 }, (_, index) => line(`${index} ${'word '.repeat(200)}`, index % 2)))
    expect(many).toHaveLength(HEARD_PARTS_MAX)
    expect(many.at(-1)!.heard).toMatch(/^9 /)
    for (const part of many) for (const text of [part.heard, part.missed]) if (text) expect(text.length).toBeLessThanOrEqual(HEARD_TEXT_MAX)
    expect(heardNote([line('Two\nlines', 0)])).toEqual([{ missed: 'Two lines' }])
  })
})
