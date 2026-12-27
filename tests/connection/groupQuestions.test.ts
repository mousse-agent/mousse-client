import { describe, expect, it } from 'vitest'
// Questions and settlements as the desktop wrote them into past messages (its tests/mms/groups/groupQuestions.test.ts).
import { groupQuestionText, readGroupQuestion, readGroupSettlement } from '../../src/ui/groups/groupQuestions'

const question = { question: 'Which colour?', choices: [{ label: 'Blue' }, { label: 'Red', detail: 'As "last" year' }], other: true }

describe('Group question messages', () => {
  it('are read back as the desktop wrote them', () => {
    const text = 'Sure.\n\nOne thing:\n\nWhich colour?\n1. Blue\n2. Red\n   As "last" year\nTo answer, mention me with one of these or your own words.'
    expect(readGroupQuestion(text)).toEqual({ question, lead: 'Sure.\n\nOne thing:' })
    for (const words of ['Answered by Ben: Blue', 'Answered: Blue', 'Closed without an answer.'])
      expect(readGroupSettlement(`> Which colour?\n\n${words}`)).toEqual({ question: 'Which colour?', words })
    // A person's answer quotes the question too, and settles nothing.
    expect(readGroupSettlement('> Which colour?\n\nBlue')).toBeUndefined()
  })

  it.each([
    ['labels that differ only in a dash', { question: 'When \u2013 roughly?', choices: [{ label: 'A \u2013 B', detail: 'or \u2013 C' }, { label: 'A - B', detail: '3. D' }], other: false }],
    ['five choices, each with a detail', { question: 'Which?', choices: ['A', 'B', 'C', 'D', 'E'].map((label) => ({ label, detail: `1. ${label}` })), other: true }],
    ['lines that look like its own', { question: '1. Blue', choices: [{ label: '2. Red' }, { label: '> Which?', detail: 'x: y' }], other: true }],
    ['only own words', { question: '> What is it called?', choices: [], other: true }]
  ])('read back with %s', (_name, asks) => {
    for (const lead of ['', 'Sure.', '> Which?\n\nAnswered: x']) expect(readGroupQuestion(groupQuestionText(asks, lead))).toEqual({ question: asks, lead })
    expect(readGroupSettlement(groupQuestionText(asks))).toBeUndefined()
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
