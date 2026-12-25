// A thread's open requests for a secret (`secret_request`), for its cards. The list is read when the thread opens,
// whenever a `secret_request` call starts or ends in the transcript, and after an answer settles. A computer that does
// not offer the calls gets no list: the cards then say to answer it on the computer. Nothing here ever holds a value.
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { ComputerSession, ChatItem } from '../../connection/types'
import {
  waitingSecretCalls,
  type SecretAnswerSender,
  type SecretAnswerStatus,
  type SecretChoice,
  type SecretRequestElsewhere,
  type SecretRequestSupport,
  type SecretRequestView,
  type SecretRequestsApi,
} from '../../connection/secretRequests'

export interface SecretRequestsState {
  /** The requests the computer says still wait, newest last. */
  requests: SecretRequestView[]
  /** Whether the computer offers the calls: undefined until known. */
  support?: SecretRequestSupport
  /** `secret_request` calls still waiting in the newest turn, for a computer that takes no answer from a phone. */
  elsewhere: SecretRequestElsewhere[]
  status: Readonly<Record<string, SecretAnswerStatus>>
  /** Answers a request in its own thread (`request.threadId`), never the one on screen now. */
  answer(request: Pick<SecretRequestView, 'requestId' | 'threadId'>, choice: SecretChoice): Promise<void>
}

/** The quiet waits before reading support or the list again after a failure. */
export const SECRET_READ_RETRY_MS = [2_000, 5_000, 15_000, 30_000] as const

const noStatus: Readonly<Record<string, SecretAnswerStatus>> = Object.freeze({})
const noSubscribe = () => () => undefined
const noSnapshot = () => noStatus

/** `threadId`: the thread, or a bot by its `botSecretPlace`. */
export function useSecretRequests(session: Pick<ComputerSession, 'nodeId' | 'secretRequests'> | undefined, threadId: string, items: readonly ChatItem[], sender?: SecretAnswerSender): SecretRequestsState {
  const api = session?.secretRequests
  const [support, setSupport] = useState<SecretRequestSupport | undefined>()
  const [requests, setRequests] = useState<SecretRequestView[]>([])
  const [reads, setReads] = useState(0)
  const elsewhere = useMemo(() => waitingSecretCalls(items), [items])
  // Each waiting call (and each one that stops waiting) is a reason to read the list again.
  const calls = elsewhere.map((call) => call.id).join(',')
  const status = useSyncExternalStore(sender?.subscribe ?? noSubscribe, sender?.snapshot ?? noSnapshot, sender?.snapshot ?? noSnapshot)

  // Whether the computer offers the calls, by session: undefined until a read of it succeeded.
  const supportRef = useRef<{ api?: SecretRequestsApi; found?: SecretRequestSupport }>({})
  const [tick, setTick] = useState(0)
  const failures = useRef(0)

  useEffect(() => {
    supportRef.current = { api }
    failures.current = 0
    setSupport(api ? undefined : session ? { offered: false, useSaved: false } : undefined)
  }, [api, session])

  useEffect(() => { failures.current = 0 }, [threadId])

  // Reads support (while unknown) and the list. A read that fails is tried again quietly after 2, 5, 15 and 30 s, then
  // only on the next reason (a call starts or ends, an answer settles, the thread opens). What is shown stays meanwhile.
  useEffect(() => {
    if (!api) return
    let live = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const failed = () => {
      if (!live) return
      const wait = SECRET_READ_RETRY_MS[failures.current]
      if (wait === undefined) return
      failures.current += 1
      timer = setTimeout(() => setTick((count) => count + 1), wait)
    }
    void (async () => {
      let found = supportRef.current.api === api ? supportRef.current.found : undefined
      if (!found) {
        found = await api.support(threadId).catch(() => undefined)
        if (!live) return
        if (!found) return failed()
        supportRef.current = { api, found }
        setSupport(found)
      }
      if (!found.offered) {
        failures.current = 0
        return
      }
      try {
        const listed = await api.list(threadId)
        if (!live) return
        failures.current = 0
        setRequests(listed.filter((request) => request.threadId === threadId))
      } catch {
        failed()
      }
    })()
    return () => {
      live = false
      if (timer) clearTimeout(timer)
    }
  }, [api, threadId, calls, reads, tick])

  // Another thread or another computer starts empty. The same computer's next session does not: a reconnect reads the
  // list again, and the cards (with what is being typed) stay meanwhile.
  const computer = useRef(session?.nodeId)
  if (session) computer.current = session.nodeId
  const nodeId = computer.current
  useEffect(() => { setRequests([]) }, [threadId, nodeId])

  // The computer says the thread's requests changed (opened, or answered on any device): read them again.
  useEffect(() => api?.watch?.(threadId, () => setReads((count) => count + 1)), [api, threadId])

  useEffect(() => sender?.onSettled((settled) => {
    if (settled.threadId === threadId) setReads((count) => count + 1)
  }), [sender, threadId])

  const answer = useCallback(async (request: Pick<SecretRequestView, 'requestId' | 'threadId'>, choice: SecretChoice): Promise<void> => {
    if (!sender) return
    await sender.send({ threadId: request.threadId, requestId: request.requestId, choice })
  }, [sender])

  return { requests, support, elsewhere, status, answer }
}
