import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import type { ChatItem, ComputerSession, QuestionAnswers, SendOptions, ThreadDisplayState } from '../../connection/types'
import { errorMessage } from './useAsync'
import { markThreadOpen } from '../../perf/threadOpen'

export interface ThreadState {
  items: ChatItem[]
  loading: boolean
  error: string | undefined
  /**
   * The error needs the person to act (a message that did not send): it stays until they close it or send again.
   * Any other error is a passing one, shown for a few seconds.
   */
  errorNeedsAction: boolean
  clearError(): void
  /** True while the computer is working on a turn in this thread. */
  active: boolean
  sending: boolean
  /** Turn phase, pending questions and provider failures, when the computer reports them. */
  display: ThreadDisplayState
  /** `handled` answers true for a failure the caller shows itself; it is then not the thread's error. */
  send(text: string, options?: SendOptions, handled?: (cause: unknown) => boolean): Promise<boolean>
  stop(): Promise<void>
  /** Answers pending questions; undefined when this computer cannot take answers from the phone. */
  answer?: (requestId: string, answers: QuestionAnswers) => Promise<void>
  dismiss?: (requestId: string) => Promise<void>
  /**
   * Try now (`resume`) or Cancel on a run a usage limit paused (`display.pause`); throws a message to show when it
   * fails. Undefined when this phone's connection has no way to ask.
   */
  pauseAction?: (action: 'resume' | 'cancel', runId: string) => Promise<void>
  /** Shows the page of messages before the oldest one shown, when `display.earlier` is loadable. */
  loadEarlier?: () => Promise<void>
  /** True while a page of older messages is on its way. */
  loadingEarlier: boolean
  /** Why the thread could not be opened, when nothing of it could be shown; `retry` opens it again. */
  openError?: string
  retry(): void
}

const NO_DISPLAY: ThreadDisplayState = { questions: [] }

/**
 * Why an open failed, in words for the reader. An older computer answered a failed read of a thread
 * with "may have partly happened", which is never true of a read.
 */
function openErrorMessage(cause: unknown): string {
  if ((cause as { code?: unknown } | undefined)?.code === 'outcome_uncertain')
    return 'The computer could not read it. Updating Mousse on the computer may fix this.'
  return errorMessage(cause)
}
/** Why a card does not send an answer again: the first may have reached the computer. */
const ANSWER_NOT_RESENT = 'The answer may already have reached the computer, so it is not sent again from here. Check it or answer on the computer.'
const WORKING_PHASES = new Set(['queued', 'thinking', 'streaming', 'tool_running', 'finalizing'])

/** An older computer refuses the answer methods; say where to answer instead. */
function questionError(cause: unknown): string {
  const code = (cause as { code?: unknown } | undefined)?.code
  if (code === 'forbidden' || code === 'not_found' || code === 'unknown_method')
    return 'This computer does not take answers from the phone yet. Answer on the computer.'
  return errorMessage(cause)
}

/**
 * Subscribes to one thread. A turn counts as active when we have just sent a
 * message (optimistic), when any item is still streaming, or when the session
 * says so. The session is asked again shortly after items settle.
 */
export function useThread(session: ComputerSession | undefined, threadId: string): ThreadState {
  const [items, setItems] = useState<ChatItem[]>([])
  const [display, setDisplay] = useState<ThreadDisplayState>(NO_DISPLAY)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string>()
  // The message of the error that needs action: a send that failed. Any later error is a passing one.
  const [actionError, setActionError] = useState<string>()
  const clearError = useCallback(() => setError(undefined), [])
  const [openError, setOpenError] = useState<string>()
  /** Bumped by `retry` to open the thread again. */
  const [attempt, setAttempt] = useState(0)
  const [remoteActive, setRemoteActive] = useState(false)
  const [pending, setPending] = useState(false)
  const [sending, setSending] = useState(false)
  const [loadingEarlier, setLoadingEarlier] = useState(false)
  const earlierRead = useRef<Promise<void>>()
  const recheck = useRef<ReturnType<typeof setTimeout>>()
  /** Number of items present when the last message was sent. */
  const baseline = useRef<number | null>(null)
  const alive = useRef(true)
  /** The thread shown now; work started for an earlier thread checks it before touching state. */
  const shownThread = useRef(threadId)
  shownThread.current = threadId
  /** Questions the computer is waiting on now, and those this phone already sent an answer to. */
  const waiting = useRef<ThreadDisplayState['questions']>([])
  const answeredHere = useRef(new Set<string>())

  const askActive = useCallback((delay: number) => {
    if (!session) return
    clearTimeout(recheck.current)
    recheck.current = setTimeout(() => {
      session.isTurnActive(threadId).then((value) => { if (alive.current && shownThread.current === threadId) setRemoteActive(value) }, () => undefined)
    }, delay)
  }, [session, threadId])

  // A layout effect: a thread the session holds in memory draws on the first frame, with no spinner.
  useLayoutEffect(() => {
    alive.current = true
    markThreadOpen(threadId, 'route')
    if (!session) return
    markThreadOpen(threadId, 'session')
    let cancelled = false
    setLoading(true)
    setError(undefined)
    setOpenError(undefined)
    setItems([])
    waiting.current = []
    setDisplay(NO_DISPLAY)
    // The release comes at once: leaving while the thread opens, or while it catches up, stops that too.
    const opening = session.openThread(threadId, (next, state) => {
      if (cancelled) return
      if (next.length) requestAnimationFrame(() => markThreadOpen(threadId, 'paint'))
      setItems(next)
      if (state) { waiting.current = state.questions; setDisplay(state) }
      // A thread with nothing to show yet stays loading while it catches up.
      if (next.length || !state?.catchingUp) setLoading(false)
      // The optimistic flag ends once the computer answers with anything.
      if (baseline.current !== null && next.slice(baseline.current).some((item) => item.role !== 'user')) {
        baseline.current = null
        setPending(false)
      }
      askActive(300)
    })
    opening.then(() => {
      if (!cancelled) setLoading(false)
    }, (cause) => { if (!cancelled) { setOpenError(openErrorMessage(cause)); setLoading(false) } })
    askActive(0)
    return () => {
      cancelled = true
      alive.current = false
      clearTimeout(recheck.current)
      opening.release()
    }
  }, [session, threadId, askActive, attempt])
  const retry = useCallback(() => setAttempt((value) => value + 1), [])

  const itemCount = useRef(0)
  itemCount.current = items.length
  const streaming = items.some((item) => item.status === 'streaming')
  const working = display.phase !== undefined && WORKING_PHASES.has(display.phase)
  const active = pending || streaming || remoteActive || working

  const send = useCallback(async (text: string, options?: SendOptions, handled?: (cause: unknown) => boolean) => {
    const trimmed = text.trim()
    if (!session || (!trimmed && !options?.files?.length)) return false
    setSending(true)
    setError(undefined)
    setActionError(undefined)
    setPending(true)
    baseline.current = itemCount.current
    try {
      await session.send(threadId, trimmed, options)
      return true
    } catch (cause) {
      setPending(false)
      baseline.current = null
      // A failure the caller shows itself (a file the computer refused, on its tile) is not the thread's error.
      if (handled?.(cause)) return false
      const message = errorMessage(cause)
      setError(message)
      setActionError(message)
      return false
    } finally {
      if (alive.current) setSending(false)
    }
  }, [session, threadId])

  const stop = useCallback(async () => {
    if (!session) return
    try {
      await session.abort(threadId)
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setPending(false)
      baseline.current = null
      setRemoteActive(false)
      askActive(300)
    }
  }, [session, threadId, askActive])

  const answer = useCallback(async (requestId: string, answers: QuestionAnswers) => {
    if (!session?.answerQuestions) return
    setError(undefined)
    // Like the phone apps: never answer a request the computer no longer waits on, nor one answered from here.
    if (!waiting.current.some((entry) => entry.requestId === requestId)) {
      setError('These questions were already answered or expired.')
      return
    }
    if (answeredHere.current.has(requestId)) {
      setError(ANSWER_NOT_RESENT)
      return
    }
    answeredHere.current.add(requestId)
    try {
      if (!(await session.answerQuestions(threadId, requestId, answers))) setError('These questions were already answered or expired.')
    } catch (cause) {
      // It may have reached the computer, so this card never sends it again (a second answer could act twice).
      const message = questionError(cause)
      setError(message.includes('Answer on the computer') ? message : `${message} ${ANSWER_NOT_RESENT}`)
    }
  }, [session, threadId])
  const dismiss = useCallback(async (requestId: string) => {
    if (!session?.dismissQuestions) return
    setError(undefined)
    try {
      await session.dismissQuestions(threadId, requestId)
    } catch (cause) {
      setError(questionError(cause))
    }
  }, [session, threadId])

  const pauseAction = useCallback(async (action: 'resume' | 'cancel', runId: string) => {
    if (!session?.resumePausedRun || !session.cancelPausedRun) return
    await (action === 'resume' ? session.resumePausedRun(threadId, runId) : session.cancelPausedRun(threadId, runId))
    if (shownThread.current === threadId) askActive(300)
  }, [session, threadId, askActive])

  const loadEarlier = useCallback((): Promise<void> => {
    if (!session?.loadEarlier) return Promise.resolve()
    if (earlierRead.current) return earlierRead.current
    setLoadingEarlier(true)
    const read = session.loadEarlier(threadId)
      .catch((cause: unknown) => { if (alive.current) setError(errorMessage(cause)) })
      .finally(() => {
        earlierRead.current = undefined
        if (alive.current) setLoadingEarlier(false)
      })
    earlierRead.current = read
    return read
  }, [session, threadId])

  return {
    items,
    loading,
    error,
    errorNeedsAction: !!error && error === actionError,
    clearError,
    active,
    sending,
    display,
    send,
    stop,
    loadingEarlier,
    ...(openError ? { openError } : {}),
    retry,
    ...(session?.loadEarlier ? { loadEarlier } : {}),
    ...(session?.answerQuestions ? { answer } : {}),
    ...(session?.dismissQuestions ? { dismiss } : {}),
    ...(session?.resumePausedRun && session.cancelPausedRun ? { pauseAction } : {}),
  }
}
