import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { AnswerSender, type AnswerStatus } from '../../connection/answerSender'
import type { ChatItem, ComputerSession, QuestionAnswers, SendOptions, ThreadDisplayState } from '../../connection/types'
import { isLinkDown, isUnreachable, LinkDownError } from '../../connection/types'
import { isOrdinaryThreadSend, THREAD_SEND, type ComputerStore } from '../../connection/computerStore'
import { newId } from '../../net/canonical'
import { answerStillWaits, describeAnswerOutcome, NO_LONGER_WAITING } from '../lib/answerOutcome'
import { showToast } from '../toast/toastStore'
import { errorMessage } from './useAsync'
import { markThreadOpen } from '../../perf/threadOpen'
import { seekEarlier, type SeekResult } from '../lib/seekEarlier'
import { landedSends, SEND_SETTLE_MS, sendOnTheWay, type SendOnTheWay } from '../lib/sendsOnTheWay'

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
  /**
   * Messages sent from here that the thread does not show yet (`sendsOnTheWay.ts`): drawn as the person's at once, so
   * the reply starts under them. A message with pictures or files shows as an outgoing one instead.
   */
  sendsOnTheWay: readonly SendOnTheWay[]
  /** Turn phase, pending questions and provider failures, when the computer reports them. */
  display: ThreadDisplayState
  /** `handled` answers true for a failure the caller shows itself; it is then not the thread's error. */
  send(text: string, options?: SendOptions, handled?: (cause: unknown) => boolean): Promise<boolean>
  stop(): Promise<void>
  /** Answers pending questions; undefined when this computer cannot take answers from the phone. */
  answer?: (requestId: string, answers: QuestionAnswers) => Promise<void>
  dismiss?: (requestId: string) => Promise<void>
  /** Answers on their way, or that did not go through, by request id: what each card says under its choices. */
  answerStatus: Readonly<Record<string, AnswerStatus>>
  /** A message went to the thread (sent, queued or steered): answers to it still being sent are not sent later. */
  stopAnswers(): void
  /**
   * Try now (`resume`) or Cancel on a run a usage limit paused (`display.pause`); throws a message to show when it
   * fails. Undefined when this phone's connection has no way to ask.
   */
  pauseAction?: (action: 'resume' | 'cancel', runId: string) => Promise<void>
  /** Shows the page of messages before the oldest one shown, when `display.earlier` is loadable. */
  loadEarlier?: () => Promise<void>
  /**
   * Reads older pages back to back, in big pages, until the message `id` is among `items`, or `found(items)` holds (a
   * quote tapped on an old reply). Resolves without waiting for anything to be drawn.
   */
  seekEarlier(target: string | ((items: readonly ChatItem[]) => boolean), current?: () => boolean): Promise<SeekResult>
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
export function useThread(session: ComputerSession | undefined, threadId: string, answers?: AnswerSender, connected = true, store?: ComputerStore): ThreadState {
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
  /** Messages on their way, by the thread they were sent to: another thread's never show here. */
  const [onTheWay, setOnTheWay] = useState<ReadonlyArray<SendOnTheWay & { threadId: string }>>([])
  const settleTimers = useRef(new Set<ReturnType<typeof setTimeout>>())
  useEffect(() => () => { for (const timer of settleTimers.current) clearTimeout(timer) }, [])
  const dropOnTheWay = useCallback((key: string) => setOnTheWay((current) => (current.some((entry) => entry.key === key) ? current.filter((entry) => entry.key !== key) : current)), [])
  const [loadingEarlier, setLoadingEarlier] = useState(false)
  const earlierRead = useRef<Promise<void>>()
  /** The items and display state as the session last gave them, ahead of the render that shows them. */
  const held = useRef<{ items: ChatItem[]; display: ThreadDisplayState }>({ items: [], display: NO_DISPLAY })
  const recheck = useRef<ReturnType<typeof setTimeout>>()
  /** Number of items present when the last message was sent. */
  const baseline = useRef<number | null>(null)
  const alive = useRef(true)
  const liveSession = useRef<ComputerSession>()
  liveSession.current = connected ? session : undefined
  /** The computer and thread shown: a change starts empty, a new session for the same ones does not. */
  const scope = useRef<string>()
  const shownThread = useRef(threadId)
  shownThread.current = threadId
  /** Questions the computer is waiting on now. */
  const waiting = useRef<ThreadDisplayState['questions']>([])
  // Answers go through the computer's sender, which outlives this screen; without one (a test, a screen with no store)
  // they go through one of this session's own, which stops with it.
  const ownAnswers = useMemo(() => {
    const answer = session?.answerQuestions?.bind(session)
    if (answers || !answer) return undefined
    return new AnswerSender({ attempt: ({ threadId: thread, requestId, answers: values }, key, { signal, notAfter }) => answer(thread, requestId, values, { key, signal, notAfter }) })
  }, [answers, session])
  useEffect(() => () => ownAnswers?.cancelAll(), [ownAnswers])
  const sender = session?.answerQuestions ? answers ?? ownAnswers : undefined
  const answerStatus = useSyncExternalStore(sender?.subscribe ?? noSubscribe, sender?.snapshot ?? noStatus, sender?.snapshot ?? noStatus)
  // An answer that ended in the background, after its card was told "Not sent yet": another device answered first, or
  // the request closed. The card goes; this says why.
  useEffect(() => sender?.onSettled(({ answer, outcome, told }) => {
    if (told || answer.threadId !== threadId || outcome.ok || answerStillWaits(outcome)) return
    const said = describeAnswerOutcome(outcome)
    if (said) showToast({ key: `answer:${answer.requestId}`, message: said })
  }), [sender, threadId])
  const stopAnswers = useCallback(() => sender?.cancelThread(threadId), [sender, threadId])

  const askActive = useCallback((delay: number) => {
    if (!session || !connected) return
    clearTimeout(recheck.current)
    recheck.current = setTimeout(() => {
      session.isTurnActive(threadId).then((value) => {
        if (alive.current && shownThread.current === threadId && liveSession.current === session) setRemoteActive(value)
      }, () => undefined)
    }, delay)
  }, [session, threadId, connected])

  // A layout effect: a thread the session holds in memory draws on the first frame, with no spinner.
  // Another thread or computer starts empty. A new session for the same thread (a reconnect) keeps what shows.
  useLayoutEffect(() => {
    alive.current = true
    markThreadOpen(threadId, 'route')
    const key = `${session?.nodeId ?? ''}\n${threadId}`
    if (scope.current !== key) {
      scope.current = key
      setLoading(true)
      setError(undefined)
      setOpenError(undefined)
      setItems([])
      held.current = { items: [], display: NO_DISPLAY }
      waiting.current = []
      setDisplay(NO_DISPLAY)
      setRemoteActive(false)
      setPending(false)
      baseline.current = null
      setOnTheWay([])
    }
    return () => { alive.current = false }
  }, [session?.nodeId, threadId])

  useLayoutEffect(() => {
    if (!session || !connected) return
    markThreadOpen(threadId, 'session')
    let cancelled = false
    if (!held.current.items.length) setLoading(true)
    setOpenError(undefined)
    // The release comes at once: leaving while the thread opens, or while it catches up, stops that too.
    const opening = session.openThread(threadId, (next, state) => {
      if (cancelled) return
      if (state?.accessError) {
        store?.withdrawThread(threadId)
        setOpenError(state.accessError)
        setRemoteActive(false)
        setPending(false)
        setOnTheWay((current) => current.filter((entry) => entry.threadId !== threadId))
        baseline.current = null
      } else {
        if ((state?.fromCache || (!next.length && state?.catchingUp)) && held.current.items.length) {
          if (state.catchingUp) setDisplay({ ...held.current.display, catchingUp: true, retry: state.retry })
          return
        }
        if (!state?.fromCache && !state?.catchingUp) store?.allowThread(threadId)
      }
      if (next.length) requestAnimationFrame(() => markThreadOpen(threadId, 'paint'))
      setItems(next)
      held.current = { items: next, display: state ?? held.current.display }
      if (state) { waiting.current = state.questions; setDisplay(state) }
      // A thread with nothing to show yet stays loading while it catches up.
      if (next.length || !state?.catchingUp) setLoading(false)
      // The optimistic flag ends once the computer answers with anything.
      if (baseline.current !== null && next.slice(baseline.current).some((item) => item.role !== 'user')) {
        baseline.current = null
        setPending(false)
      }
      if (!state?.accessError) askActive(300)
      else clearTimeout(recheck.current)
    })
    opening.then(() => {
      if (!cancelled) setLoading(false)
    }, (cause) => {
      if (cancelled) return
      const reconnecting = store && store.view().link !== 'open' && (isUnreachable(cause) || isLinkDown(cause))
      if (!reconnecting) {
        setOpenError(openErrorMessage(cause))
        setItems([])
        held.current = { items: [], display: NO_DISPLAY }
        waiting.current = []
        setDisplay(NO_DISPLAY)
      }
      setLoading(false)
    })
    askActive(0)
    return () => {
      cancelled = true
      clearTimeout(recheck.current)
      opening.release()
    }
  }, [session, threadId, connected, askActive, attempt, store])
  const retry = useCallback(() => setAttempt((value) => value + 1), [])

  const itemCount = useRef(0)
  itemCount.current = items.length
  const sendsOnTheWay = useMemo(() => onTheWay.filter((entry) => entry.threadId === threadId), [onTheWay, threadId])
  // A message on its way goes once the thread shows its copy, and so does any sent to another thread.
  useEffect(() => {
    if (!onTheWay.length) return
    const landed = landedSends(sendsOnTheWay, items)
    if (landed.size || sendsOnTheWay.length !== onTheWay.length)
      setOnTheWay((current) => current.filter((entry) => entry.threadId === threadId && !landed.has(entry.key)))
  }, [items, onTheWay, sendsOnTheWay, threadId])
  const streaming = items.some((item) => item.status === 'streaming')
  const working = display.phase !== undefined && WORKING_PHASES.has(display.phase)
  const active = pending || streaming || remoteActive || working

  const send = useCallback(async (text: string, options?: SendOptions, handled?: (cause: unknown) => boolean) => {
    const trimmed = text.trim()
    if (!session || (!trimmed && !options?.files?.length)) return false
    // A message to the thread moves it on: an answer there that has not gone through yet is not sent later.
    sender?.cancelThread(threadId)
    setSending(true)
    setError(undefined)
    setActionError(undefined)
    setPending(true)
    baseline.current = itemCount.current
    // Words alone show as the person's message at once; one with pictures or files shows as an outgoing message.
    const plain = !options?.images?.length && !options?.files?.length
    const safe = store && isOrdinaryThreadSend(trimmed, options) ? store : undefined
    const key = options?.clientRequestId ?? newId('rpc')
    const shown = plain ? { ...sendOnTheWay(key, trimmed, held.current.items), threadId } : undefined
    if (shown) setOnTheWay((current) => [...current, shown])
    try {
      if (safe) await safe.sendThreadText(threadId, trimmed, { ...options, clientRequestId: key }, false)
      else {
        if (!connected && plain) throw new LinkDownError()
        await session.send(threadId, trimmed, options)
      }
      // The computer took it: its copy takes the row's place as it arrives, or the row goes after a while regardless.
      if (shown) {
        setOnTheWay((current) => current.map((entry) => (entry.key === shown.key ? { ...entry, sent: true } : entry)))
        const timer = setTimeout(() => {
          settleTimers.current.delete(timer)
          dropOnTheWay(shown.key)
        }, SEND_SETTLE_MS)
        settleTimers.current.add(timer)
      }
      return true
    } catch (cause) {
      // Not sent: the words go back to the composer.
      if (shown) dropOnTheWay(shown.key)
      setPending(false)
      baseline.current = null
      if (safe) {
        // The outbox keeps a send that ran out of retries, where it can be tried again with its original key.
        if (isLinkDown(cause) || isUnreachable(cause)) return true
        safe.outbox.forget(THREAD_SEND, key)
      }
      // A failure the caller shows itself (a file the computer refused, on its tile) is not the thread's error.
      if (handled?.(cause)) return false
      const message = errorMessage(cause)
      setError(message)
      setActionError(message)
      return false
    } finally {
      if (alive.current) setSending(false)
    }
  }, [session, threadId, sender, connected, store, dropOnTheWay])

  const stop = useCallback(async () => {
    if (!session) return
    try {
      if (!connected) throw new LinkDownError()
      await session.abort(threadId)
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setPending(false)
      baseline.current = null
      setRemoteActive(false)
      askActive(300)
    }
  }, [session, threadId, connected, askActive])

  const answer = useCallback(async (requestId: string, values: QuestionAnswers) => {
    if (!sender) return
    setError(undefined)
    // Never answer a request the computer no longer waits on.
    if (!waiting.current.some((entry) => entry.requestId === requestId)) {
      showToast({ key: `answer:${requestId}`, message: NO_LONGER_WAITING })
      return
    }
    // Sent again quietly with one key while the computer is busy or out of reach, and taken once. The card says what
    // became of it while the request still waits (`answerStatus`); an answer that came first, or a closed request, is
    // said here, as the card goes.
    const outcome = await sender.send({ threadId, requestId, answers: values })
    if (outcome.ok || answerStillWaits(outcome)) return
    const said = describeAnswerOutcome(outcome)
    if (said) showToast({ key: `answer:${requestId}`, message: said })
  }, [sender, threadId])
  const dismiss = useCallback(async (requestId: string) => {
    if (!session?.dismissQuestions) return
    setError(undefined)
    // Dismissed: an answer to it that has not gone through yet is not sent later.
    sender?.cancel(requestId)
    try {
      if (!connected) throw new LinkDownError()
      await session.dismissQuestions(threadId, requestId)
    } catch (cause) {
      setError(questionError(cause))
    }
  }, [session, threadId, sender, connected])

  const pauseAction = useCallback(async (action: 'resume' | 'cancel', runId: string) => {
    if (!session?.resumePausedRun || !session.cancelPausedRun) return
    if (!connected) throw new LinkDownError()
    await (action === 'resume' ? session.resumePausedRun(threadId, runId) : session.cancelPausedRun(threadId, runId))
    if (shownThread.current === threadId) askActive(300)
  }, [session, threadId, connected, askActive])

  const loadEarlier = useCallback((): Promise<void> => {
    if (!session?.loadEarlier) return Promise.resolve()
    if (earlierRead.current) return earlierRead.current
    setLoadingEarlier(true)
    const read = session.loadEarlier(threadId)
      .catch((cause: unknown) => { if (alive.current && liveSession.current === session) setError(errorMessage(cause)) })
      .finally(() => {
        earlierRead.current = undefined
        if (alive.current) setLoadingEarlier(false)
      })
    earlierRead.current = read
    return read
  }, [session, threadId])

  const seek = useCallback(async (target: string | ((items: readonly ChatItem[]) => boolean), current: () => boolean = () => true): Promise<SeekResult> => {
    const load = connected ? session?.loadEarlier?.bind(session) : undefined
    await earlierRead.current
    const owned = () => alive.current && shownThread.current === threadId && liveSession.current === session && current()
    const found = typeof target === 'string' ? (items: readonly ChatItem[]) => items.some((item) => item.id === target) : target
    return seekEarlier({
      has: () => found(held.current.items),
      loadable: () => !!load && held.current.display.earlier?.loadable === true,
      progress: () => `${held.current.display.earlier?.count ?? 0}\n${held.current.items.find((item) => item.id !== 'local-earlier')?.id ?? ''}`,
      // A read that failed is the thread's error, as a plain read's is (an older computer says where the messages are).
      load: (limit) => load!(threadId, limit ? { limit } : undefined).catch((cause: unknown) => {
        if (owned()) setError(errorMessage(cause))
        throw cause
      }),
      current: owned,
    })
  }, [session, threadId, connected])

  return {
    items,
    loading,
    error,
    errorNeedsAction: !!error && error === actionError,
    clearError,
    active,
    sending,
    sendsOnTheWay,
    display,
    send,
    stop,
    loadingEarlier,
    ...(openError ? { openError } : {}),
    retry,
    ...(session?.loadEarlier && connected ? { loadEarlier } : {}),
    seekEarlier: seek,
    ...(sender ? { answer } : {}),
    answerStatus,
    stopAnswers,
    ...(session?.dismissQuestions ? { dismiss } : {}),
    ...(session?.resumePausedRun && session.cancelPausedRun ? { pauseAction } : {}),
  }
}

const noStatus = (): Readonly<Record<string, AnswerStatus>> => NO_STATUS
const NO_STATUS: Readonly<Record<string, AnswerStatus>> = Object.freeze({})
const noSubscribe = () => () => {}
