import { describe, expect, it } from 'vitest'
import { diffLines } from '../../src/ui/lib/lineDiff'

const shape = (hunks: ReturnType<typeof diffLines>) => hunks?.map((hunk) => hunk.lines.map((line) => `${line.kind}${line.text}`))

describe('a line diff', () => {
  it('finds a changed line with its context and numbers', () => {
    const hunks = diffLines('a\nb\nc\nd\ne\nf\ng\nh\n', 'a\nb\nc\nd\nE\nf\ng\nh\n', 2)
    expect(shape(hunks)).toEqual([[' c', ' d', '-e', '+E', ' f', ' g']])
    expect(hunks![0]).toMatchObject({ oldStart: 3, newStart: 3 })
  })

  it('keeps far changes apart and joins near ones', () => {
    const before = Array.from({ length: 20 }, (_, i) => `l${i}`).join('\n')
    const after = before.replace('l1\n', 'x1\n').replace('l3\n', 'x3\n').replace('l18', 'x18')
    const hunks = diffLines(before, after, 1)
    expect(hunks).toHaveLength(2)
    expect(shape(hunks)![0]).toEqual([' l0', '-l1', '+x1', ' l2', '-l3', '+x3', ' l4'])
    expect(hunks![1]).toMatchObject({ oldStart: 18, newStart: 18 })
  })

  it('shows a new file as added lines, and insertions and deletions in the middle', () => {
    expect(shape(diffLines('', 'one\ntwo\n'))).toEqual([['+one', '+two']])
    expect(shape(diffLines('a\nb\nc\n', 'a\nx\ny\nc\n'))).toEqual([[' a', '-b', '+x', '+y', ' c']])
    expect(shape(diffLines('a\nb\nc\nd\n', 'a\nd\n'))).toEqual([[' a', '-b', '-c', ' d']])
    expect(diffLines('same\n', 'same\n')).toEqual([])
  })

  it('gives up on a change too large to compare', () => {
    const before = Array.from({ length: 50 }, (_, i) => `a${i}`).join('\n')
    const after = Array.from({ length: 50 }, (_, i) => `b${i}`).join('\n')
    expect(diffLines(before, after, 3, 20)).toBeUndefined()
  })
})
