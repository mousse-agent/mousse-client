import { describe, expect, it } from 'vitest'
import { emojiGroups, emojiSearch, MAX_RECENT, recentAfter } from '../../src/ui/lib/emoji'

describe('emoji catalog', () => {
  it('has named groups with no repeated emoji', () => {
    const groups = emojiGroups()
    expect(groups.map((group) => group.id)).toEqual(['smileys', 'people', 'nature', 'food', 'activities', 'travel', 'objects', 'symbols'])
    const all = groups.flatMap((group) => group.items)
    expect(all.every((item) => item.emoji && item.name && !item.name.includes('|'))).toBe(true)
    expect(new Set(all.map((item) => item.emoji)).size).toBe(all.length)
  })

  it('finds by whole words first, then starts, then inside a word; every typed word must match', () => {
    expect(emojiSearch('cat')[0].name).toBe('grinning cat')
    expect(emojiSearch('heart').map((item) => item.name)).toContain('red heart')
    expect(emojiSearch('thumbs up')[0].emoji).toBe('👍')
    expect(emojiSearch('zzzqqq')).toEqual([])
    expect(emojiSearch('   ')).toEqual([])
    expect(emojiSearch('face', 3)).toHaveLength(3)
  })

  it('puts a pick first in the recents and drops blanks, repeats and the overflow', () => {
    expect(recentAfter(['😀', '👍'], '👍')).toEqual(['👍', '😀'])
    expect(recentAfter([' ', '😀', '😀'], '🎉')).toEqual(['🎉', '😀'])
    const many = Array.from({ length: 40 }, (_, index) => String.fromCodePoint(0x1f600 + index))
    expect(recentAfter(many, '🎉')).toHaveLength(MAX_RECENT)
  })
})
