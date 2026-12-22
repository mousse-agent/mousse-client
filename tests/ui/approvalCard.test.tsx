import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { pendingQuestionsOf, toChatItem } from '../../src/connection/timelineItems'
import type { ChatItem, PendingQuestions } from '../../src/connection/types'
import { SHOWCASE_APPROVAL_THREAD_ID } from '../../src/ui/dev/timelineShowcase'
import { answeredApproval, approvalNotes, isApprovalRequest, readApprovalPrompt } from '../../src/ui/timeline/approvalPrompt'
import { Timeline } from '../../src/ui/timeline/Timeline'
import { renderApp } from './helpers'

const REASON = 'Claude Code asks even in Full access: its own safety check.'
const COMMAND = 'B=/tmp/proof\nrg "FAILED|LIMIT" $B/after.log'
const prompt = (args: unknown, tool = 'run a command (Bash)') => `${REASON}\nAllow Claude Code to ${tool}?\n${JSON.stringify(args)}`

/** As the computer sends it (`UserQuestionService.viewOf`): the id is the provider's, the options say what they mean. */
const wire = (text: string, approval: Record<string, unknown> = { reason: REASON, answerPath: 'live' }) => [{
  requestId: 'r1',
  threadId: 't1',
  questions: [{ id: 'permission', prompt: text, options: [{ id: 'allow', label: 'Allow once', decision: 'allow', scope: 'once' }, { id: 'reject', label: 'Reject', decision: 'reject' }] }],
  approval,
}]
const pendingOf = (text: string, approval?: Record<string, unknown>): PendingQuestions => pendingQuestionsOf(wire(text, approval), 't1')![0]!

afterEach(cleanup)

describe('a provider’s approval request', () => {
  it('is one tap to allow or reject, with the command as code and every other argument by name', async () => {
    const answer = vi.fn(async () => undefined)
    render(<Timeline items={[]} display={{ questions: [pendingOf(prompt({ command: COMMAND, description: 'Record the proof', timeout: 600000 }))] }} active={false} onAnswer={answer} onDismiss={vi.fn()} />)
    const card = screen.getByRole('region', { name: 'Approval needed' })
    expect(within(card).getByText('Allow Claude Code to run a command (Bash)?')).toBeInTheDocument()
    const details = within(card).getByLabelText('Details')
    expect(details.firstElementChild!.textContent).toBe(COMMAND)
    expect(details).toHaveTextContent('description: Record the proof')
    expect(details).toHaveTextContent('timeout: 600000')
    expect(card.textContent).not.toContain('{"command"')
    expect(within(card).getAllByText(REASON)).toHaveLength(1)
    // No form: nothing to pick first, to type or to send, and no Dismiss that would quietly refuse it.
    expect(within(card).queryByRole('textbox')).toBeNull()
    expect(within(card).getAllByRole('button').map((button) => button.textContent)).toEqual(['Allow once', 'Reject'])
    fireEvent.click(within(card).getByRole('button', { name: 'Allow once' }))
    await waitFor(() => expect(answer).toHaveBeenCalledWith('r1', { permission: 'allow' }))
  })

  it('leaves the agent’s own questions as they were, also ones that mention allowing', () => {
    const [question] = pendingQuestionsOf([{ requestId: 'q1', questions: [{ id: 'signup', prompt: 'Allow guests to sign up?', options: [{ id: 'y', label: 'Yes' }, { id: 'n', label: 'No' }] }] }], 't1')!
    expect(isApprovalRequest(question!)).toBe(false)
    expect(isApprovalRequest(pendingOf(prompt({ command: 'ls' })))).toBe(true)
    render(<Timeline items={[]} display={{ questions: [question!] }} active={false} onAnswer={vi.fn()} onDismiss={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Dismiss' })).toBeInTheDocument()
    expect(screen.getByRole('textbox')).toBeInTheDocument()
  })

  it('says what answering does after the agent’s process ended', () => {
    const text = 'Allow Codex to run this command?\nnpm test\nin /work/app\nNeeds the network'
    const notes = (approval: Record<string, unknown>) => approvalNotes(pendingOf(text, approval), readApprovalPrompt(text))
    expect(notes({ answerPath: 'continue', uncertain: true, uncertainTools: ['Bash'] })).toEqual(["The agent's process ended; Bash may already have run. Answering continues the thread."])
    // The reason stands in the request's own text already.
    expect(notes({ answerPath: 'live', reason: 'Needs the network' })).toEqual([])
  })
})

describe('readApprovalPrompt', () => {
  it('keeps text that is not arguments exactly as it came', () => {
    expect(readApprovalPrompt('Allow Codex to run this command?\n{ npm test; }\nin /work')).toEqual({ title: 'Allow Codex to run this command?', main: '{ npm test; }\nin /work', fields: [] })
    expect(readApprovalPrompt('Allow Mousse to do it?')).toEqual({ title: 'Allow Mousse to do it?', fields: [] })
    expect(readApprovalPrompt('Allow x?\n{}').main).toBe('{}')
  })

  it('shows every argument of an edit, also an empty one and a nested one', () => {
    const read = readApprovalPrompt(prompt({ file_path: '/a.ts', old_string: 'x\ny', new_string: '', opts: { all: true } }, 'edit files (Edit)'))
    expect(read).toMatchObject({ main: '/a.ts', argument: true, reason: REASON })
    expect(read.fields).toEqual([{ name: 'old_string', value: 'x\ny' }, { name: 'new_string', value: '' }, { name: 'opts', value: '{\n  "all": true\n}' }])
  })

  it('reads a request the computer cut short anywhere, and says so', () => {
    const whole = JSON.stringify({ command: 'echo "é\u0001 \\ done"\nls', timeout: 5, list: [{ a: 1 }, 'b'] })
    const command = (JSON.parse(whole) as { command: string }).command
    for (let length = '{"command":"e'.length; length < whole.length; length += 1) {
      const read = readApprovalPrompt(`Allow it?\n${whole.slice(0, length)}`)
      expect(read.cut, whole.slice(0, length)).toBe(true)
      expect(command.startsWith(read.main!), whole.slice(0, length)).toBe(true)
    }
    const text = `Allow it?\n${whole.slice(0, 20)}`
    expect(approvalNotes(pendingOf(text, { answerPath: 'live' }), readApprovalPrompt(text))).toEqual(['This request is cut short here. Read all of it on the computer.'])
  })
})

describe('what the person answered', () => {
  const answered = (questionAnswers: unknown, extra: Record<string, unknown> = {}): ChatItem =>
    toChatItem({ id: 'a1', role: 'user', content: 'Q: …\nA: …', timestamp: '2026-12-22T08:10:00.000Z', questionAnswers, ...extra })!
  const user: ChatItem = { id: 'u1', role: 'user', kind: 'message', text: 'Post the proof', createdAt: 1, status: 'done' }
  const reply: ChatItem = { id: 'r1', role: 'assistant', kind: 'message', text: 'On it.', createdAt: 2, status: 'done' }

  it('is one line in the agent’s turn, not a message of theirs, and opens to the whole request', () => {
    render(<Timeline items={[user, reply, answered([{ prompt: prompt({ command: COMMAND, timeout: 5 }), chosen: ['Allow once'] }])]} display={{ questions: [], phase: 'tool_running', turnStartedAt: Date.now() }} active />)
    const row = screen.getByTestId('tool-answers')
    expect(within(row).getByRole('button', { name: /Allowed once/ })).toHaveTextContent('Allowed onceB=/tmp/proof rg "FAILED|LIMIT" $B/after.log')
    expect(document.querySelectorAll('[data-role="user"]')).toHaveLength(1)
    // The turn goes on under one Working line.
    expect(screen.getAllByText(/^Working/)).toHaveLength(1)
    fireEvent.click(within(row).getByRole('button', { name: /Allowed once/ }))
    expect(within(row).getByLabelText('Details').firstElementChild!.textContent).toBe(COMMAND)
  })

  it('names a question and its answer, and counts several', () => {
    const { rerender } = render(<Timeline items={[user, answered([{ prompt: 'Which colour?\nPick one.', chosen: ['Blue'], reply: 'but\nlighter' }])]} display={{ questions: [] }} active={false} />)
    expect(screen.getByTestId('tool-answers')).toHaveTextContent('Which colour?· Blue, but lighter')
    rerender(<Timeline items={[user, answered([{ prompt: 'One?', chosen: ['A'] }, { prompt: 'Two?', chosen: [] }])]} display={{ questions: [] }} active={false} />)
    fireEvent.click(screen.getByRole('button', { name: 'Answered 2 questions' }))
    expect(screen.getByText('No answer')).toBeInTheDocument()
  })

  it('keeps the pictures sent with an answer', () => {
    const item = answered([{ prompt: 'How does it look?', chosen: [], images: [0] }], { images: [{ name: 'shot.png', mimeType: 'image/png', data: 'iVBORw0KGgo=' }] })
    render(<Timeline items={[user, item]} display={{ questions: [] }} active={false} />)
    expect(screen.getByTestId('tool-answers')).toHaveTextContent('1 image')
    fireEvent.click(screen.getByRole('button', { name: /How does it look/ }))
    expect(screen.getByRole('region', { name: 'Attachment' })).toBeInTheDocument()
  })

  it('stays a message from an older computer, which sends only the text', () => {
    expect(answered(undefined)).toMatchObject({ role: 'user', kind: 'message' })
    expect(answered([])).toMatchObject({ role: 'user', kind: 'message' })
  })

  it('tells an approval from a question by its answer', () => {
    expect(answeredApproval({ prompt: 'Allow guests to sign up?', chosen: ['Yes'] })).toBeUndefined()
    expect(answeredApproval({ prompt: 'Ship it?', chosen: [], reply: 'Reject' })).toBeUndefined()
    expect(answeredApproval({ prompt: 'Allow Codex to run this command?\nnpm test', chosen: ['Reject'] })).toMatchObject({ decision: 'Rejected', subject: 'npm test', code: true })
    expect(answeredApproval({ prompt: 'Allow Codex to edit a.ts?\nNeeds it', chosen: ['Allow once'] })).toMatchObject({ decision: 'Allowed once', subject: 'Allow Codex to edit a.ts?', code: false })
  })
})

it('allows a command in a running thread: the card gives way to one line in the same turn', async () => {
  renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'thread', nodeId: 'node-studio', threadId: SHOWCASE_APPROVAL_THREAD_ID }] })
  const card = await screen.findByRole('region', { name: 'Approval needed' })
  fireEvent.click(within(card).getByRole('button', { name: 'Allow once' }))
  expect(await screen.findByRole('button', { name: /Allowed once/ })).toBeInTheDocument()
  expect(screen.queryByTestId('question-prompt')).toBeNull()
  expect(document.querySelectorAll('[data-role="user"]')).toHaveLength(1)
})
