import { describe, expect, it } from 'vitest'
import { botMention, botTag, expandBotTokens, markFill, mentionQuery, remapBotTokens, replaceRange, skillSlashQuery, taggableBots, visibleLength, welcomeLine } from '../../src/ui/lib/composerText'

describe('welcome line', () => {
  it('picks a line by the hour and keeps one per thread', () => {
    expect(welcomeLine(9, 't-1')).toBe(welcomeLine(9, 't-1'))
    expect(['Morning. What are we building?', 'Fresh start. What’s first?', 'What are we starting on today?']).toContain(welcomeLine(5, 'x'))
    expect(['What should we build?', 'What’s next?', 'What are we working on?']).toContain(welcomeLine(17, 'x'))
    expect(['Evening session?', 'What are we making tonight?', 'What’s on for tonight?']).toContain(welcomeLine(22, 'x'))
    expect(['Up late brainstorming?', 'Night owl mode. What’s the idea?', 'Late one. What are we building?']).toContain(welcomeLine(3, 'x'))
    // The desktop's FNV-1a: an empty seed hashes to the offset basis, 2166136261 % 3 = 1.
    expect(welcomeLine(12, '')).toBe('What’s next?')
  })

  it('fills the mark with the draft, full at 200 characters', () => {
    expect(markFill(0)).toBe(0)
    expect(markFill(100)).toBe(0.5)
    expect(markFill(900)).toBe(1)
  })
})

describe('caret queries', () => {
  it('reads an @ word that starts a word, outside code fences, with where it starts', () => {
    expect(mentionQuery('@')).toEqual({ query: '', start: 0 })
    expect(mentionQuery('look at @src/ui')).toEqual({ query: 'src/ui', start: 8 })
    expect(mentionQuery('see (@Ad')).toEqual({ query: 'Ad', start: 5 })
    expect(mentionQuery('me@mail')).toBeUndefined()
    expect(mentionQuery('@a b')).toBeUndefined()
    expect(mentionQuery('```\n@x')).toBeUndefined()
    expect(mentionQuery('```\ncode\n``` @x')?.query).toBe('x')
  })

  it('reads a mid-message / after a space, never a path', () => {
    expect(skillSlashQuery('please /rev', '')).toEqual({ query: 'rev', start: 7 })
    expect(skillSlashQuery('line\n/', ' rest')?.query).toBe('')
    expect(skillSlashQuery('/rev', '')).toBeUndefined()
    expect(skillSlashQuery('see src/re', '')).toBeUndefined()
    expect(skillSlashQuery('and/or', '')).toBeUndefined()
    expect(skillSlashQuery('open /src', '/ui')).toBeUndefined()
  })

  it('replaces only the query range, so the punctuation around it stays', () => {
    // `see (@Ad|) next`: picking Ada.
    expect(replaceRange('see (@Ad) next', 5, 8, '@Ada')).toEqual({ text: 'see (@Ada ) next', caret: 10 })
    expect(replaceRange('see @sr now', 4, 7, '@src')).toEqual({ text: 'see @src now', caret: 8 })
    // A skill pick removes its word only.
    expect(replaceRange('Please (/rev) now', 8, 12, '')).toEqual({ text: 'Please () now', caret: 8 })
  })

  it('counts what a person sees, an emoji as one', () => {
    expect(visibleLength('😀'.repeat(100))).toBe(100)
    expect(visibleLength('abc')).toBe(3)
  })
})

describe('bot tags', () => {
  const bots = [{ id: 'b1', name: 'Ada' }, { id: 'b2', name: 'Ada Two' }, { id: 'b3', name: 'Pip' }, { id: 'b4', name: 'Lada' }]

  it('lists names that start with the word first', () => {
    expect(taggableBots(bots, 'ad').map((bot) => bot.name)).toEqual(['Ada', 'Ada Two', 'Lada'])
    expect(taggableBots(bots, '')).toHaveLength(4)
  })

  it('writes the desktop tag with a cleaned name', () => {
    expect(botTag({ id: 'b9', name: ' [We\\ird]\nname ' })).toBe('[@We ird name](mousse://bot/b9)')
    expect(botMention('  ')).toBe('@bot')
  })

  it('tags only the picked occurrence, by its own bot id', () => {
    // Two bots both named Ada; the second @Ada was typed, not picked.
    const text = '@Ada refers to @Ada and @Ada'
    const tokens = [{ id: 'first', name: 'Ada', start: 0, end: 4 }, { id: 'other', name: 'Ada', start: 24, end: 28 }]
    expect(expandBotTokens(text, tokens)).toBe('[@Ada](mousse://bot/first) refers to @Ada and [@Ada](mousse://bot/other)')
    // A word run on after the name is no longer the tag.
    expect(expandBotTokens('@Adam', [{ id: 'x', name: 'Ada', start: 0, end: 4 }])).toBe('@Adam')
  })

  it('moves tokens with edits around them and drops one whose word changed', () => {
    const token = { id: 'b1', name: 'Ada', start: 4, end: 8 }
    expect(remapBotTokens('Ask @Ada now', 'Please ask @Ada now', [token])).toEqual([{ ...token, start: 11, end: 15 }])
    expect(remapBotTokens('Ask @Ada now', 'Ask @Ada now!', [token])).toEqual([token])
    expect(remapBotTokens('Ask @Ada now', 'Ask @Adx now', [token])).toEqual([])
    expect(remapBotTokens('Ask @Ada now', '', [token])).toEqual([])
  })
})
