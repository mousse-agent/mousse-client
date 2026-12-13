// A thread's open requests for a secret (`secret_request`), for its cards. The list is read when the thread opens,
// whenever a `secret_request` call starts or ends in the transcript, and after an answer settles. A computer that does
// not offer the calls gets no list: the cards then say to answer it on the computer. Nothing here ever holds a value.
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import type { ComputerSession, ChatItem } from '../../connection/types'
import {
  waitingSecretCalls,
  type SecretAnswerSender,
  type SecretAnswerStatus,
  type SecretChoice,
  type SecretRequestElsewhere,
  type SecretRequestSupport,
  type SecretRequestView,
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

const noStatus: Readonly<Record<string, SecretAnswerStatus>> = Object.freeze({})
const noSubscribe = () => () => undefined
const noSnapshot = () => noStatus

export function useSecretRequests(session: ComputerSession | undefined, threadId: string, items: readonly ChatItem[], sender?: SecretAnswerSender): SecretRequestsState {
  const api = session?.secretRequests
  const [support, setSupport] = useState<SecretRequestSupport | undefined>()
  const [requests, setRequests] = useState<SecretRequestView[]>([])
  const [reads, setReads] = useState(0)
  const elsewhere = useMemo(() => waitingSecretCalls(items), [items])
  // Each waiting call (and each one that stops waiting) is a reason to read the list again.
  const calls = elsewhere.map((call) => call.id).join(',')
  const status = useSyncExternalStore(sender?.subscribe ?? noSubscribe, sender?.snapshot ?? noSnapshot, sender?.snapshot ?? noSnapshot)

  useEffect(() => {
    let live = true
    setSupport(undefined)
    if (!api) {
      setSupport(session ? { offered: false, useSaved: false } : undefined)
      return
    }
    void api.support().then((found) => { if (live) setSupport(found) })
    return () => { live = false }
  }, [api, session])

  useEffect(() => {
    if (!api || !support?.offered) return
    let live = true
    api.list(threadId).then(
      (found) => { if (live) setRequests(found.filter((request) => request.threadId === threadId)) },
      // A list that can't be read keeps what is on screen; the next change reads it again.
      () => undefined,
    )
    return () => { live = false }
  }, [api, support, threadId, calls, reads])

  useEffect(() => { setRequests([]) }, [threadId, api])

  useEffect(() => sender?.onSettled((settled) => {
    if (settled.threadId === threadId) setReads((count) => count + 1)
  }), [sender, threadId])

  const answer = useCallback(async (request: Pick<SecretRequestView, 'requestId' | 'threadId'>, choice: SecretChoice): Promise<void> => {
    if (!sender) return
    await sender.send({ threadId: request.threadId, requestId: request.requestId, choice })
  }, [sender])

  return { requests, support, elsewhere, status, answer }
}
