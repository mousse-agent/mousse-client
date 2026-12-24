import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AnswerSender, ANSWER_QUIET_MS } from '../../src/connection/answerSender'
import { LinkDownError, type ChatItem, type ComputerSession, type PendingQuestions, type QuestionAnswerOutcome, type ThreadDisplayState } from '../../src/connection/types'
import { pendingQuestionsOf } from '../../src/connection/timelineItems'
import { NetError } from '../../src/net/errors'
import { useThread } from '../../src/ui/hooks/useThread'
import { APPROVAL_SETTLE_MS, ApprovalDock } from '../../src/ui/timeline/ApprovalDock'
import { QuestionPrompt } from '../../src/ui/timeline/QuestionPrompt'
import { currentToasts, resetToasts } from '../../src/ui/toast/toastStore'

const approval: PendingQuestions = { requestId: 'r1', questions: [{ id: 'approval', prompt: 'Run a command on the computer?\nnpm test', options: [{ id: 'approve', label: 'Approve' }, { id: 'reject', label: 'Reject' }] }] }

function sessionWith(display: ThreadDisplayState, answerQuestions = vi.fn(async (..._args: unknown[]): Promise<QuestionAnswerOutcome> => ({ ok: true }))) {
  const session = {
    openThread: (_threadId: string, onItems: (items: ChatItem[], state?: ThreadDisplayState) => void) => {
      onItems([], display)
      return () => undefined
    },
    isTurnActive: async () => false,
    send: vi.fn(async () => undefined),
    answerQuestions,
    dismissQuestions: vi.fn(async () => true),
  } as unknown as ComputerSession
  return { session, answerQuestions }
}

afterEach(() => {
  cleanup()
  resetToasts()
  vi.useRealTimers()
})

describe('answering a thread’s approval or questions', () => {
  it('sends to a request still waiting, and nothing to one the computer no longer waits on', async () => {
    const { session, answerQuestions } = sessionWith({ questions: [approval] })
    const { result } = renderHook(() => useThread(session, 't1'))
    await waitFor(() => expect(result.current.display.questions).toHaveLength(1))

    await act(() => result.current.answer!('gone', { approval: 'approve' }))
    expect(answerQuestions).not.toHaveBeenCalled()
    expect(currentToasts().map((toast) => [toast.message, toast.tone])).toEqual([['This request is no longer waiting. It was answered elsewhere or has expired.', undefined]])

    await act(() => result.current.answer!('r1', { approval: 'approve' }))
    expect(answerQuestions).toHaveBeenCalledTimes(1)
    expect(answerQuestions.mock.calls[0]!.slice(0, 3)).toEqual(['t1', 'r1', { approval: 'approve' }])
    expect(result.current.error).toBeUndefined()
  })

  it('keeps sending an answer the computer could not take, with the same key, and a tap after a failure sends it again', async () => {
    vi.useFakeTimers()
    const { session, answerQuestions } = sessionWith({ questions: [approval] })
    answerQuestions.mockRejectedValueOnce(new NetError('rate_limited')).mockRejectedValueOnce(new LinkDownError())
    const sender = new AnswerSender({ attempt: (answer, key) => session.answerQuestions!(answer.threadId, answer.requestId, answer.answers, { key }) })
    const { result } = renderHook(() => useThread(session, 't1', sender))
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    let answered: Promise<void> | undefined
    act(() => { answered = result.current.answer!('r1', { approval: 'approve' }) })
    expect(result.current.answerStatus.r1).toEqual({ sending: true })
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
    await act(() => answered!)
    expect(answerQuestions).toHaveBeenCalledTimes(3)
    const keys = answerQuestions.mock.calls.map((call) => (call[3] as { key?: string }).key)
    expect(new Set(keys).size).toBe(1)
    expect(result.current.answerStatus).toEqual({})
    expect(result.current.error).toBeUndefined()

    // A refusal: said on the card in red, and a tap sends again (never "already sent").
    answerQuestions.mockRejectedValueOnce(new NetError('bad_request', 'That option is gone.'))
    await act(() => result.current.answer!('r1', { approval: 'reject' }))
    expect(result.current.answerStatus.r1?.outcome).toEqual({ ok: false, reason: 'failed', message: 'That option is gone.' })
    await act(() => result.current.answer!('r1', { approval: 'reject' }))
    expect(answerQuestions).toHaveBeenCalledTimes(5)
    expect(result.current.answerStatus).toEqual({})
  })

  it('stops sending when the request is dismissed or a message goes to the thread', async () => {
    vi.useFakeTimers()
    const { session, answerQuestions } = sessionWith({ questions: [approval, { ...approval, requestId: 'r2' }] })
    answerQuestions.mockRejectedValue(new LinkDownError())
    const sender = new AnswerSender({ attempt: (answer, key) => session.answerQuestions!(answer.threadId, answer.requestId, answer.answers, { key }) })
    const { result } = renderHook(() => useThread(session, 't1', sender))
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    act(() => { void result.current.answer!('r1', { approval: 'approve' }) })
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
    await act(() => result.current.dismiss!('r1'))
    expect(result.current.answerStatus.r1).toBeUndefined()
    act(() => { void result.current.answer!('r2', { approval: 'approve' }) })
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
    await act(async () => { await result.current.send('Skip that, run the build instead') })
    expect(sender.pending()).toBe(0)
    const tries = answerQuestions.mock.calls.length
    await act(async () => { await vi.advanceTimersByTimeAsync(5 * 60_000) })
    expect(answerQuestions.mock.calls.length).toBe(tries)
  })

  it('says why the card went when the answer ends in the background, and stops on a message to the thread', async () => {
    vi.useFakeTimers()
    const { session, answerQuestions } = sessionWith({ questions: [approval, { ...approval, requestId: 'r2' }] })
    answerQuestions.mockRejectedValue(new LinkDownError())
    const sender = new AnswerSender({ attempt: (answer, key) => session.answerQuestions!(answer.threadId, answer.requestId, answer.answers, { key }) })
    const { result } = renderHook(() => useThread(session, 't1', sender))
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    act(() => { void result.current.answer!('r1', { approval: 'approve' }) })
    await act(async () => { await vi.advanceTimersByTimeAsync(ANSWER_QUIET_MS + 1_000) })
    answerQuestions.mockResolvedValueOnce({ ok: false, reason: 'already_answered', decision: 'reject', answeredBy: { kind: 'agent' } })
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000) })
    expect(currentToasts().map((toast) => toast.message)).toEqual(['Already answered: denied from an agent.'])

    // Queued or steered messages stop it too (the composer calls this for every message it sends to the thread).
    act(() => { void result.current.answer!('r2', { approval: 'approve' }) })
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
    act(() => result.current.stopAnswers())
    expect(sender.pending()).toBe(0)
    expect(result.current.answerStatus).toEqual({})
  })

  it('says calmly when another device answered first', async () => {
    const { session } = sessionWith({ questions: [approval] }, vi.fn(async () => ({ ok: false, reason: 'already_answered', decision: 'allow', answeredBy: { kind: 'user', via: 'gui' } }) as QuestionAnswerOutcome))
    const { result } = renderHook(() => useThread(session, 't1'))
    await waitFor(() => expect(result.current.display.questions).toHaveLength(1))
    await act(() => result.current.answer!('r1', { approval: 'reject' }))
    expect(currentToasts().map((toast) => [toast.message, toast.tone])).toEqual([['Already answered: approved from the app.', undefined]])
  })
})

describe('the approval card', () => {
  it('says "Sending…", then calmly that it has not gone yet, and shows a refusal in red', async () => {
    vi.useFakeTimers()
    let reject: (error: unknown) => void = () => undefined
    const sender = new AnswerSender({ attempt: () => new Promise((_resolve, fail) => { reject = fail }) })
    const onAnswer = async (requestId: string, answers: Record<string, string | string[]>) => { await sender.send({ threadId: 't1', requestId, answers }) }
    const view = () => <ApprovalDock count={1} pending={approval} onAnswer={onAnswer} onWrite={() => undefined} status={sender.snapshot().r1} computerName="animatrix-k" />
    const { rerender } = render(view())
    sender.subscribe(() => rerender(view()))
    vi.advanceTimersByTime(APPROVAL_SETTLE_MS)

    fireEvent.click(screen.getByRole('button', { name: 'Approve' }))
    expect(screen.getByRole('status')).toHaveTextContent('Sending…')
    expect(screen.getByRole('button', { name: 'Approve' })).toBeDisabled()
    // The way to a message stays open: sending one stops the answer still being sent.
    expect(screen.getByRole('button', { name: 'Write a message instead' })).toBeEnabled()

    await act(async () => { reject(new LinkDownError()) })
    await act(async () => { await vi.advanceTimersByTimeAsync(ANSWER_QUIET_MS) })
    expect(screen.getByRole('status')).toHaveTextContent('Not sent yet: animatrix-k is offline. Mousse keeps trying and sends it once.')
    expect(screen.queryByRole('alert')).toBeNull()
    // Tapping again tries at once.
    expect(screen.getByRole('button', { name: 'Approve' })).toBeEnabled()
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }))
    expect(screen.getByRole('status')).toHaveTextContent('Sending…')

    await act(async () => { reject(new NetError('bad_request', 'That option is gone. Pick another.')) })
    expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t send your answer: That option is gone. Try again.')
  })

  it('a step in the browser is a card that opens the page and says it is done', () => {
    const [step] = pendingQuestionsOf([{ requestId: 'b1', threadId: 't1', wait: false, questions: [{ id: 'step', prompt: 'Sign in to the example portal', options: [{ id: 'done', label: 'Done' }], browser: { tabId: 'tab-1' } }] }], 't1')!
    const onAnswer = vi.fn(async () => undefined)
    const onDismiss = vi.fn(async () => undefined)
    const open = vi.fn()
    render(<QuestionPrompt pending={step!} onAnswer={onAnswer} onDismiss={onDismiss} onOpenBrowser={open} computerName="animatrix-k" />)
    expect(screen.getByText('Your turn in the browser')).toBeVisible()
    expect(screen.getByText('Sign in to the example portal')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Open page' }))
    expect(open).toHaveBeenCalledOnce()
    expect(onAnswer).not.toHaveBeenCalled()
    // No choices to pick first, and a second tap sends nothing.
    expect(screen.queryByRole('radio')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    fireEvent.click(screen.getByRole('button', { name: /Done|Sending/ }))
    expect(onAnswer).toHaveBeenCalledOnce()
    expect(onAnswer).toHaveBeenCalledWith('b1', { step: 'done' })
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(onDismiss).toHaveBeenCalledWith('b1')
  })

  it('a workflow step is allowed or refused with two buttons, and one that asks takes an answer or is stopped', async () => {
    const read = (question: Record<string, unknown>) => pendingQuestionsOf([{ requestId: 'w1', threadId: 't1', wait: false, questions: [{ id: 'step', ...question }] }], 't1')![0]!
    const onAnswer = vi.fn(async () => undefined)
    const onDismiss = vi.fn(async () => undefined)
    const allow = read({ prompt: 'Workflow “N” wants to run a script (step s).', options: [{ id: 'allow', label: 'Allow' }, { id: 'refuse', label: 'Refuse' }], workflow: 'allow' })
    const { rerender } = render(<QuestionPrompt key="allow" pending={allow} onAnswer={onAnswer} onDismiss={onDismiss} />)
    expect(screen.getByText('A workflow waits for you')).toBeVisible()
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(['Refuse', 'Allow'])
    expect(screen.queryByRole('textbox')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Refuse' }))
    expect(onAnswer).toHaveBeenLastCalledWith('w1', { step: 'refuse' })

    const ask = read({ prompt: 'Workflow “N” asks (step q): Which?', options: [{ id: '0', label: 'May' }, { id: '1', label: 'June' }], workflow: 'ask' })
    rerender(<QuestionPrompt key="ask" pending={ask} onAnswer={onAnswer} onDismiss={onDismiss} />)
    expect(screen.queryByRole('textbox')).toBeNull()
    fireEvent.click(screen.getByRole('radio', { name: /June/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(onAnswer).toHaveBeenLastCalledWith('w1', { step: '1' })

    rerender(<QuestionPrompt key="text" pending={{ ...ask, questions: [{ ...ask.questions[0]!, options: [] }] }} onAnswer={onAnswer} onDismiss={onDismiss} />)
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'July' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(onAnswer).toHaveBeenLastCalledWith('w1', { step: 'July' })
    // The answer on its way settles first.
    await act(async () => undefined)
    fireEvent.click(screen.getByRole('button', { name: 'Stop workflow' }))
    expect(onDismiss).toHaveBeenCalledWith('w1')
  })

  it('says "Sending…" on Send for questions', () => {
    const question: PendingQuestions = { requestId: 'q1', questions: [{ id: 'pick', prompt: 'Which one?', options: [{ id: 'a', label: 'Alpha' }] }] }
    render(<QuestionPrompt pending={question} onAnswer={async () => undefined} status={{ sending: true }} computerName="animatrix-k" />)
    expect(screen.getByRole('button', { name: /Sending…/ })).toBeDisabled()
  })
})
