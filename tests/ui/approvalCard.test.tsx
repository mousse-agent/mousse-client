import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { pendingQuestionsOf, toChatItem } from '../../src/connection/timelineItems'
import type { ChatItem, PendingQuestions } from '../../src/connection/types'
import type { FakeMousseConnection } from '../../src/ui/dev/fakeConnection'
import { COMPOSER_QUOTE_EVENT } from '../../src/ui/lib/composerQuotes'
import { SHOWCASE_APPROVAL_THREAD_ID } from '../../src/ui/dev/timelineShowcase'
import { APPROVAL_SETTLE_MS, ApprovalDock } from '../../src/ui/timeline/ApprovalDock'
import { answeredApproval, approvalCode, approvalHeading, approvalNotes, isApprovalRequest, readApprovalPrompt } from '../../src/ui/timeline/approvalPrompt'
import { highlightCode } from '../../src/ui/timeline/highlight'
import { htmlLines } from '../../src/ui/timeline/useHighlight'
import { Timeline } from '../../src/ui/timeline/Timeline'
import { installMatchMedia, renderApp } from './helpers'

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

/** Past the moment in which the panel takes no tap. */
const settled = () => new Promise((resolve) => setTimeout(resolve, APPROVAL_SETTLE_MS + 20))

beforeEach(() => installMatchMedia())
afterEach(cleanup)

describe('a provider’s approval request', () => {
  it('is one tap to allow or reject, with what it is for, the command as code and every other argument by name', async () => {
    const answer = vi.fn(async () => undefined)
    render(<ApprovalDock count={2} pending={pendingOf(prompt({ command: COMMAND, description: 'Record the proof', timeout: 600000 }))} onAnswer={answer} onDismiss={vi.fn()} />)
    const card = screen.getByRole('region', { name: 'Approval needed' })
    expect(within(card).getByRole('heading', { name: 'Run this command?' })).toBeInTheDocument()
    expect(within(card).getByText('1 of 2')).toBeInTheDocument()
    const details = within(card).getByLabelText('Details')
    expect(details.firstElementChild!.textContent).toBe(COMMAND)
    // In colour once the highlighter is there, and still the same text.
    await waitFor(() => expect(details.querySelector('.hljs-title')).toHaveTextContent('rg'))
    expect(details.firstElementChild!.textContent).toBe(COMMAND)
    expect(details).toHaveTextContent('timeout: 600000')
    expect(within(card).getAllByText('Record the proof')).toHaveLength(1)
    expect(card.textContent).not.toContain('{"command"')
    expect(within(card).getAllByText(REASON)).toHaveLength(1)
    expect(within(card).queryByRole('textbox')).toBeNull()
    // Its way to refuse is Reject: no Dismiss that would quietly do the same.
    expect(within(card).getAllByRole('button').map((button) => button.textContent)).toEqual(['Reject', 'Allow once'])
    // A tap as it comes up was meant for what was there before.
    fireEvent.click(within(card).getByRole('button', { name: 'Allow once' }))
    expect(answer).not.toHaveBeenCalled()
    await settled()
    fireEvent.click(within(card).getByRole('button', { name: 'Allow once' }))
    await waitFor(() => expect(answer).toHaveBeenCalledWith('r1', { permission: 'allow' }))
  })

  it('sends one answer for a double tap, and offers Dismiss when nothing else refuses', async () => {
    let release: () => void = () => undefined
    const answer = vi.fn(() => new Promise<void>((resolve) => { release = resolve }))
    const dismiss = vi.fn(async () => undefined)
    render(<ApprovalDock count={1} pending={{ requestId: 'q3', questions: [{ id: 'approval', prompt: 'Run a command?\nrm -rf build\nnpm run build', options: [{ id: 'approve', label: 'Approve' }] }] }} onAnswer={answer} onDismiss={dismiss} />)
    expect(screen.getByLabelText('Details').textContent).toBe('rm -rf build\nnpm run build')
    const approve = screen.getByRole('button', { name: 'Approve' })
    await settled()
    fireEvent.click(approve)
    fireEvent.click(approve)
    expect(answer).toHaveBeenCalledTimes(1)
    expect(answer).toHaveBeenCalledWith('q3', { approval: 'approve' })
    release()
    await waitFor(() => expect(approve).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(dismiss).toHaveBeenCalledWith('q3')
  })

  it('leaves the agent’s own questions in the thread, also ones that mention allowing', () => {
    const [question] = pendingQuestionsOf([{ requestId: 'q1', questions: [{ id: 'signup', prompt: 'Allow guests to sign up?', options: [{ id: 'y', label: 'Yes' }, { id: 'n', label: 'No' }] }] }], 't1')!
    const approval = pendingOf(prompt({ command: 'ls' }))
    expect(isApprovalRequest(question!)).toBe(false)
    expect(isApprovalRequest(approval)).toBe(true)
    render(<Timeline items={[]} display={{ questions: [question!, approval] }} active={false} onAnswer={vi.fn()} onDismiss={vi.fn()} />)
    expect(screen.getAllByTestId('question-prompt')).toHaveLength(1)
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

describe('its words', () => {
  it('heads the panel with what would happen, and leaves other words as they came', () => {
    expect([
      'Allow Claude Code to run a command (Bash)?', 'Allow Codex to run this command?', 'Allow the agent to run this command in the background?', 'Allow Claude Code to edit files (Edit)?',
      'Allow Claude Code to use WebFetch?', 'Allow access to the camera?', 'Run it on the computer?',
    ].map(approvalHeading)).toEqual(['Run this command?', 'Run this command?', 'Run this command in the background?', 'Edit this file?', 'Use WebFetch?', 'Allow access to the camera?', 'Run it on the computer?'])
  })

  it('colours only the command, not the folder and reason some agents write after it', () => {
    const codex = readApprovalPrompt('Allow Codex to run this command?\nnpm test\n  --watch\nin /work/app\nNeeds the network')
    expect(approvalCode(codex)).toEqual({ code: 'npm test\n  --watch', language: 'bash', rest: '\nin /work/app\nNeeds the network' })
    expect(approvalCode(readApprovalPrompt('Allow Codex to run this command?\nnpm test\nNeeds the network'))).toEqual({ code: 'npm test\nNeeds the network', rest: '' })
    expect(approvalCode(readApprovalPrompt(prompt({ file_path: '/a.ts' }, 'edit files (Edit)'))).language).toBeUndefined()
    expect(approvalCode(readApprovalPrompt(prompt({ command: 'Get-Item' }, 'run a command (PowerShell)'))).language).toBeUndefined()
  })

  it('never changes a command by colouring it, and keeps each line whole', () => {
    const plain = (html: string) => { const box = document.createElement('div'); box.innerHTML = html; return box.textContent }
    for (const command of [
      COMMAND, 'B=/tmp/x; SHA=$(git rev-parse HEAD) && echo "$SHA <b>&amp;</b>" | tee -a \'o u t\'', 'npm run build \\\n  --workspace app \\\n  src/file.ts',
      'cat <<EOF > f\nhello <i>world</i> --x\nEOF\nrm -rf "$HOME" # gone', 'if true; then cp a b; else mv a b; fi', 'echo "a\n\nb"\n\nls', '`x` $((1+2)) ${A:-b} 2>&1',
    ]) {
      const html = highlightCode(command, 'bash')!
      expect(plain(html)).toBe(command)
      expect(htmlLines(html).map(plain)).toEqual(command.split('\n'))
    }
    expect(highlightCode('B=1; git push --force', 'bash')).toBe('<span class="hljs-variable">B</span>=1; <span class="hljs-title">git</span> push <span class="hljs-attr">--force</span>')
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

describe('in the message box’s place', () => {
  const open = () => renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'thread', nodeId: 'node-studio', threadId: SHOWCASE_APPROVAL_THREAD_ID }] })
  const box = () => document.querySelector<HTMLTextAreaElement>('.m-composer__input')!

  it('allows a command in a running thread: the panel gives way to one line in the same turn, and the box is back', async () => {
    open()
    const dock = await screen.findByTestId('approval-dock')
    expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull()
    await settled()
    fireEvent.click(within(dock).getByRole('button', { name: 'Allow once' }))
    expect(await screen.findByRole('button', { name: /Allowed once/ })).toBeInTheDocument()
    expect(screen.queryByTestId('approval-dock')).toBeNull()
    expect(screen.getByRole('textbox', { name: 'Message' })).toBeInTheDocument()
    expect(document.querySelectorAll('[data-role="user"]')).toHaveLength(1)
  })

  it('goes back to the box to write, keeps the words, and comes back from the bar', async () => {
    open()
    const dock = await screen.findByTestId('approval-dock')
    const same = box()
    fireEvent.click(within(dock).getByRole('button', { name: 'Write a message instead' }))
    expect(box()).toBe(same)
    expect(box()).toHaveFocus()
    fireEvent.change(box(), { target: { value: 'Use the other branch' } })
    fireEvent.click(screen.getByRole('button', { name: /Run this command\?.*Review/ }))
    expect(screen.queryByTestId('approval-bar')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Back to your message' }))
    expect(box()).toBe(same)
    expect(box()).toHaveValue('Use the other branch')
  })

  /** A thread the computer sends requests to while it is open. */
  const live = async () => {
    const { connection } = renderApp({ signedIn: true, routes: [{ name: 'home' }, { name: 'thread', nodeId: 'node-studio', threadId: 't-voices' }] })
    await screen.findByRole('textbox', { name: 'Message' })
    await waitFor(() => expect(screen.queryByRole('status', { name: 'Loading thread' })).not.toBeInTheDocument())
    const fake = (connection as FakeMousseConnection).lastSession! as unknown as { questions: Map<string, PendingQuestions[]>; emit(threadId: string): void }
    const ask = (...ids: string[]) => act(() => {
      fake.questions.set('t-voices', ids.map((requestId) => ({ ...pendingOf(prompt({ command: `echo ${requestId}` })), requestId })))
      fake.emit('t-voices')
    })
    return { ask, answer: vi.spyOn((connection as FakeMousseConnection).lastSession!, 'answerQuestions') }
  }

  it('waits in a bar when it comes while the person types, and takes the place of a draft left alone', async () => {
    const { ask } = await live()
    box().focus()
    fireEvent.change(box(), { target: { value: 'Also check' } })
    ask('one')
    expect(await screen.findByTestId('approval-bar')).toHaveTextContent('Run this command?')
    expect(box()).toHaveFocus()
    expect(screen.queryByTestId('approval-dock')).toBeNull()
    ask()
    await waitFor(() => expect(screen.queryByTestId('approval-bar')).toBeNull())
    act(() => box().blur())
    ask('two')
    expect(await screen.findByRole('button', { name: 'Back to your message' })).toBeInTheDocument()
    expect(box()).toHaveValue('Also check')
  })

  it('shows one of several at a time, and a second tap never answers the next one', async () => {
    const { ask, answer } = await live()
    ask('one', 'two')
    expect(await screen.findByText('1 of 2')).toBeInTheDocument()
    await settled()
    fireEvent.click(screen.getByRole('button', { name: 'Allow once' }))
    await waitFor(() => expect(screen.getByLabelText('Details')).toHaveTextContent('echo two'))
    fireEvent.click(screen.getByRole('button', { name: 'Allow once' }))
    await settled()
    expect(answer.mock.calls.map((call) => call[1])).toEqual(['one'])
  })

  it('gives the box back for words that come from elsewhere in the app', async () => {
    const { ask } = await live()
    ask('one')
    await screen.findByTestId('approval-dock')
    act(() => { window.dispatchEvent(new CustomEvent(COMPOSER_QUOTE_EVENT, { detail: { target: box(), quote: { text: 'the words' } } })) })
    expect(await screen.findByTestId('approval-bar')).toBeInTheDocument()
    expect(screen.getByRole('list', { name: 'Replying to' })).toHaveTextContent('the words')
    await waitFor(() => expect(box()).toHaveFocus())
  })
})
