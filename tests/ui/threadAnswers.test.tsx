import { describe, expect, it, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ChatItem, ComputerSession, ThreadDisplayState } from '../../src/connection/types'
import { useThread } from '../../src/ui/hooks/useThread'

function sessionWith(display: ThreadDisplayState) {
  const answerQuestions = vi.fn(async () => true)
  const session = {
    openThread: async (_threadId: string, onItems: (items: ChatItem[], state?: ThreadDisplayState) => void) => {
      onItems([], display)
      return () => undefined
    },
    isTurnActive: async () => false,
    answerQuestions,
  } as unknown as ComputerSession
  return { session, answerQuestions }
}

describe('answering questions', () => {
  it('sends one answer per request and none to a request the computer no longer waits on', async () => {
    const { session, answerQuestions } = sessionWith({ questions: [{ requestId: 'r1', questions: [{ id: 'approval', prompt: 'Run?', options: [{ id: 'approve', label: 'Approve' }] }] }] })
    const { result } = renderHook(() => useThread(session, 't1'))
    await waitFor(() => expect(result.current.display.questions).toHaveLength(1))

    await act(() => result.current.answer!('gone', { approval: 'approve' }))
    expect(answerQuestions).not.toHaveBeenCalled()
    expect(result.current.error).toBe('These questions were already answered or expired.')

    await act(() => result.current.answer!('r1', { approval: 'approve' }))
    expect(answerQuestions).toHaveBeenCalledTimes(1)
    await act(() => result.current.answer!('r1', { approval: 'approve' }))
    expect(answerQuestions).toHaveBeenCalledTimes(1)
    expect(result.current.error).toMatch(/not sent again from here/)
  })

  it('says a failed answer is not sent again from the card', async () => {
    const { session, answerQuestions } = sessionWith({ questions: [{ requestId: 'r2', questions: [{ id: 'approval', prompt: 'Run?', options: [{ id: 'approve', label: 'Approve' }] }] }] })
    answerQuestions.mockRejectedValueOnce(new Error('The computer did not answer in time.'))
    const { result } = renderHook(() => useThread(session, 't1'))
    await waitFor(() => expect(result.current.display.questions).toHaveLength(1))
    await act(() => result.current.answer!('r2', { approval: 'approve' }))
    expect(result.current.error).toBe('The computer did not answer in time. The answer may already have reached the computer, so it is not sent again from here. Check it or answer on the computer.')
    await act(() => result.current.answer!('r2', { approval: 'approve' }))
    expect(answerQuestions).toHaveBeenCalledTimes(1)
  })
})
