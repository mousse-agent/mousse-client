import { describe, expect, it } from 'vitest'
// The desktop's tests (tests/mms/groups/groupQuestions.test.ts) for what the phone reads and writes; the bot's own side
// (asking again, its own words) stays on the desktop.
import { groupAnswerText, groupQuestionOf, groupQuestionText, groupSettlementText, readGroupAnswer, readGroupQuestion, readGroupSettlement } from '../../src/ui/groups/groupQuestions'

const question = { question: 'Which colour?', choices: [{ label: 'Blue' }, { label: 'Red', detail: 'As "last" year' }], other: true }

describe('Group question messages', () => {
  it('are plain words for an app that does not know them, and read back as written', () => {
    const text = groupQuestionText(question, 'Sure.\n\nOne thing:')
    expect(text).toBe('Sure.\n\nOne thing:\n\nWhich colour?\n1. Blue\n2. Red\n   As "last" year\nTo answer, mention me with one of these or your own words.')
    expect(readGroupQuestion(text)).toEqual({ question, lead: 'Sure.\n\nOne thing:' })
    const answer = { question: 'Which colour?', answer: 'Teal\n\nplease' }
    expect(groupAnswerText(answer)).toBe('> Which colour?\n\nTeal\n\nplease')
    expect(readGroupAnswer(groupAnswerText(answer))).toEqual(answer)
    const settled = (by?: { name?: string; answer: string }) => groupSettlementText({ question: 'Which colour?', by })
    expect(settled({ name: 'Ben', answer: 'Blue' })).toBe('> Which colour?\n\nAnswered by Ben: Blue')
    for (const [text, words] of [[settled({ name: 'Ben', answer: 'Blue' }), 'Answered by Ben: Blue'], [settled({ answer: 'Blue' }), 'Answered: Blue'], [settled(), 'Closed without an answer.']])
      expect(readGroupSettlement(text!)).toEqual({ question: 'Which colour?', words })
    // On one line, whatever the name or the answer holds.
    expect(readGroupSettlement(settled({ name: ' B\nen ', answer: `a\n\n${'😀'.repeat(900)}` }))!.words).toMatch(/^Answered by B en: a 😀+…$/u)
  })

  it.each([
    ['many lines and blank ones', { question: 'Which\n\ncolour?', choices: [{ label: 'Light\nblue', detail: 'a\n\nb' }], other: false }],
    ['labels that differ only in a dash', { question: 'When \u2013 roughly?', choices: [{ label: 'A \u2013 B', detail: 'or \u2013 C' }, { label: 'A - B', detail: '3. D' }], other: false }],
    ['five choices, each with a detail', { question: 'Which?', choices: ['A', 'B', 'C', 'D', 'E'].map((label) => ({ label, detail: `1. ${label}` })), other: true }],
    ['lines that look like its own', { question: '1. Blue', choices: [{ label: '2. Red' }, { label: '> Which?', detail: 'x: y' }], other: true }],
    ['only own words', { question: '> What is it called?', choices: [], other: true }]
  ])('read back with %s', (_name, asks) => {
    const kept = groupQuestionOf(asks)
    expect(kept.choices).toHaveLength(asks.choices.length)
    for (const lead of ['', 'Sure.', '> Which?\n\nAnswered: x']) expect(readGroupQuestion(groupQuestionText(kept, lead))).toEqual({ question: kept, lead })
    expect(readGroupSettlement(groupQuestionText(kept))).toBeUndefined()
  })

  it.each([
    ['another number', (t: string) => t.replace('1. Blue', '2. Blue')],
    ['a choice twice', (t: string) => t.replace('Red', 'Blue')],
    ['two details', (t: string) => t.replace('   As', '   Or\n   As')],
    ['a detail before any choice', (t: string) => t.replace('1. Blue', '   Blue\n1. Blue')],
    ['text after it', (t: string) => `${t} Thanks!`],
    ['another last line', (t: string) => t.replace('To answer', 'Please')],
    ['no question', (t: string) => t.split('\n').slice(1).join('\n')]
  ])('are only words with %s', (_name, change) => {
    expect(readGroupQuestion(change(groupQuestionText(question)))).toBeUndefined()
  })

})

it('is still read as a question once a forgotten password was taken out of it', () => {
  const cut = (text: string) => text.replaceAll('hunter2', '[removed at your request]').replaceAll('letmein', '[removed at your request]')
  const label = (text: string) => ({ label: cut(text), detail: cut(`${'d'.repeat(110)} hunter2`) })
  const made = groupQuestionOf({
    question: cut(`${'q'.repeat(590)} hunter2`),
    choices: [label('Use this account with hunter2'), label('hunter2'), label('letmein'), { label: 'Neither 🙂' }],
    other: false
  })
  expect(made.choices.map((choice) => choice.label)).toEqual(['Use this account with [removed at your…', '[removed at your request]', 'Neither 🙂'])
  expect(readGroupQuestion(groupQuestionText(made))?.question).toEqual(made)
  // Made again from the bot's record, it is the same question.
  expect(groupQuestionOf(made)).toEqual(made)
})
