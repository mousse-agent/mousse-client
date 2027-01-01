import { describe, expect, it } from 'vitest'
import { botMention, botTag, caretOffChip, expandBotTokens, likeliestNames, markFill, mentionQuery, namedBots, nameQuery, nameThreadLinks, nameTyped, remapBotTokens, replaceRange, skillSlashQuery, taggableBots, threadMention, visibleLength, welcomeLine, withoutCutThreads, withThreadLinks } from '../../src/ui/lib/composerText'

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

describe('names of a Group', () => {
  const names = ['Sam', 'Anna Berg', 'José', 'Rosa Diaz', 'Lisa', 'Scout'].map((name) => ({ id: name, name, ...(name === 'Scout' ? { adds: () => {} } : {}) }))

  it('finds the @ a name is typed after, with spaces in it', () => {
    expect(nameQuery('Hi @Anna B')).toEqual({ query: 'Anna B', start: 3 })
    for (const none of ['me@mail.com x', 'Hi Anna', '```\n@Anna', `@${'a'.repeat(80)}`]) expect(nameQuery(none), none).toBeUndefined()
  })

  it('has first who begins with what is typed, then a later word, then who only holds it, each in the order given', () => {
    const found = (query: string) => likeliestNames(names, query).map(({ name }) => name)
    expect(found('')).toEqual(names.map(({ name }) => name))
    expect(found('s')).toEqual(['Sam', 'Scout', 'José', 'Rosa Diaz', 'Lisa'])
    expect(found('b')).toEqual(['Anna Berg'])
    expect(found('di')).toEqual(['Rosa Diaz'])
    expect(found('jose')).toEqual(['José'])
    // Past a space it is a name only while one begins with it.
    expect(found('anna b')).toEqual(['Anna Berg'])
    expect([found('a b'), found('sam '), found(' ')]).toEqual([[], [], []])
    expect(likeliestNames(Array.from({ length: 70 }, (_, n) => ({ id: `${n}`, name: `Sam ${n}` })), 'sam')).toHaveLength(50)
  })

  const typed = (previous: string, next: string, caret = next.length) => nameTyped(previous, next, caret, () => names)
  it.each<[string, string, string, number?]>([
    ['Hi @sam', 'Hi @sam ', 'Sam'],
    ['Hi @Sam', 'Hi @Sam,', 'Sam'],
    ['(@Sam', '(@Sam)', 'Sam'],
    ['@anna berg', '@anna berg\n', 'Anna Berg'],
    // The end of the name, with the space, from the keyboard's own suggestions.
    ['@Sa', '@Sam ', 'Sam'],
    ['@', '@Sam ', 'Sam'],
    ['@Sam now', '@Sam  now', 'Sam', 5],
  ])('names a person by the whole name: %j, then %j', (previous, next, name, caret) => {
    expect(typed(previous, next, caret)).toEqual({ id: name, name, start: next.indexOf('@'), end: next.indexOf('@') + name.length + 1 })
  })
  it.each<[string, string, string]>([
    ['a bot that is not there yet', '@Scout', '@Scout '],
    ['a pasted name', 'Hi ', 'Hi @Sam '],
    ['part of a name', '@Anna', '@Anna '],
    ['more than a name', '@Samu', '@Samu '],
    ['words that were there', '@Sam ', '@Sam  '],
    ['a name that goes on', '@Sa', '@Sam'],
    ['an address', 'me@Sam', 'me@Sam '],
    ['the space before a deleted word', '@Sam x', '@Sam '],
  ])('does not name anybody by %s', (_, previous, next) => { expect(typed(previous, next)).toBeUndefined() })
  it('names nobody by a name that two have', () => {
    expect(nameTyped('@Sam', '@Sam ', 5, () => [...names, { id: 'other', name: 'sam' }])).toBeUndefined()
  })
  it('keeps the second of two names when the first is cut out', () => {
    const lee = { id: 'Lee', name: 'Lee', start: 5, end: 9 }
    expect(remapBotTokens('@Sam @Lee', '@Lee', [{ id: 'Sam', name: 'Sam', start: 0, end: 4 }, lee], 0)).toEqual([{ ...lee, start: 0, end: 4 }])
  })
  it('names whoever is named also with an emoji or a dash after the name', () => {
    const sam = [{ id: 'Sam', name: 'Sam', start: 0, end: 4 }]
    expect([namedBots('@Sam👍', sam), namedBots('@Sam…', sam), namedBots('@Samuel', sam), namedBots('@Sam-x', sam)]).toEqual([['Sam'], ['Sam'], [], []])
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

describe('thread names in the text', () => {
  const A = 'mousse://thread/cmp_aaaaaaaaaaaaaaaaaaaaaaaaaa:t-1'
  const titles: Record<string, string> = { 't-1': 'Relay reconnect', 't-2': 'Landing page' }
  const name = (text: string, tokens: Parameters<typeof nameThreadLinks>[1] = []) => nameThreadLinks(text, tokens, (link) => titles[link.id])
  /** The draft as it shows, and as it goes. */
  const both = (text: string) => { const named = name(text)!; return [named.text, expandBotTokens(named.text, named.tokens)] }

  const RELAY = threadMention('Relay reconnect')
  const LANDING = threadMention('Landing page')

  it('shows a link as its thread’s chip and sends the same link', () => {
    expect(both(`look at ${A} and mousse://thread/t-2, please`)).toEqual([`look at ${RELAY} and ${LANDING}, please`, `look at ${A} and mousse://thread/t-2, please`])
    // A space follows a link that ends the draft, so typing goes on after the name.
    expect(both(A)).toEqual([`${RELAY} `, `${A} `])
    expect(both(`${A}\nmousse://thread/t-2\n`)[0]).toBe(`${RELAY}\n${LANDING}\n`)
  })

  it('leaves unknown threads, bots, code and Markdown targets as written', () => {
    for (const text of ['mousse://thread/t-9', 'mousse://bot/t-1', `run \`${A}\``, `\`\`\`\n${A}`, `[it](${A})`, 'no link']) expect(name(text)).toBeUndefined()
  })

  it('keeps a link apart from words typed right against its name', () => {
    const { text, tokens } = name(A)!
    const joined = `see${text.trimEnd()}now`
    expect(expandBotTokens(joined, [{ ...tokens[0]!, start: 3, end: 3 + threadMention('Relay reconnect').length }])).toBe(`see ${A} now`)
  })

  it('cuts a long title, and never reads a link inside a title', () => {
    expect(threadMention('x'.repeat(60))).toContain(`${'x'.repeat(17)}…`)
    // No spaces or hyphens to wrap at, and nothing trimming the draft would take.
    expect(threadMention('  two\n li-nes ')).toBe('\u2068\u2003\u2060\u00a0two\u00a0li\u2011nes\u00a0\u2069')
    expect(threadMention('a').trim()).toBe(threadMention('a'))
    const own = nameThreadLinks('mousse://thread/t-2 ', [], () => 'mousse://thread/t-2')!
    expect(own.text).toBe(`${threadMention('mousse://thread/t-2')} `)
    expect(nameThreadLinks(own.text, own.tokens, () => 'mousse://thread/t-2')).toBeUndefined()
    expect(expandBotTokens(own.text, own.tokens)).toBe('mousse://thread/t-2 ')
  })

  it('keeps picked bots in place beside threads', () => {
    const bot = { id: 'b1', name: 'Ada', start: A.length + 5, end: A.length + 9 }
    const text = `${A} for @Ada`
    expect(text.slice(bot.start, bot.end)).toBe('@Ada')
    const named = name(text, [bot])!
    expect(named.text).toBe(`${RELAY} for @Ada`)
    expect(expandBotTokens(named.text, named.tokens)).toBe(`${A} for [@Ada](mousse://bot/b1)`)
    expect(withThreadLinks(named.text, named.tokens)).toEqual({ text, tokens: [bot] })
    expect(namedBots(named.text, named.tokens)).toEqual(['b1'])
  })

  it('deletes a name whole', () => {
    const { text, tokens } = name(`see ${A} now`)!
    expect(text).toBe(`see ${RELAY} now`)
    // Backspace right after the chip, and a selection that ends inside it.
    expect(withoutCutThreads(text, `see ${RELAY.slice(0, -1)} now`, tokens)).toEqual({ text: 'see  now', caret: 4 })
    expect(withoutCutThreads(text, `s${RELAY.slice(6)} now`, tokens)).toEqual({ text: 's now', caret: 1 })
    // Other edits stay as they are.
    expect(withoutCutThreads(text, `see ${RELAY} no`, tokens)).toBeUndefined()
  })

  it('says Thread for a whole link it can’t name, and its title once that is known', () => {
    const far = 'mousse://thread/cmp_aaaaaaaaaaaaaaaaaaaaaaaaaa:251f71e5-e051-4d6b-bc2c-a9e1b16d776b'
    const { text, tokens } = name(`see ${far} and ${A}`)!
    expect(text).toBe(`see ${threadMention('Thread')} and ${RELAY} `)
    expect(expandBotTokens(text, tokens)).toBe(`see ${far} and ${A} `)
    expect(name(text, tokens)).toBeUndefined()
    const named = nameThreadLinks(text, tokens, () => 'Plan the release')!
    expect(named.text).toBe(`see ${threadMention('Plan the release')} and ${RELAY} `)
    expect(expandBotTokens(named.text, named.tokens)).toBe(`see ${far} and ${A} `)
    // One still being typed stays as typed.
    expect(name(far.slice(0, -1))).toBeUndefined()
  })

  it('keeps the caret out of a chip', () => {
    const { tokens } = name(`see ${A} now`)!
    const [start, end] = [tokens[0]!.start, tokens[0]!.end]
    expect([start, end, 1].map((at) => caretOffChip(at, 0, tokens))).toEqual([undefined, undefined, undefined])
    // A tap goes to the nearer side, an arrow key across.
    expect([caretOffChip(start + 2, 0, tokens), caretOffChip(end - 2, 0, tokens)]).toEqual([start, end])
    expect([caretOffChip(end - 1, end, tokens), caretOffChip(start + 1, start, tokens)]).toEqual([start, end])
  })
})
