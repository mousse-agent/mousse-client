import { useLayoutEffect, useRef, useState } from 'react'
import { operationId, validName, type GroupSummary } from './contract'
import {
  bounded, trustedHost, verifyCreated, type CreationResult, type CreationSession, type GroupCreateRequest, type ServerCandidate,
} from './creation'
import type { Directory } from './useGroups'

export type CreationProps = {
  directory: Directory
  session: CreationSession
  close(): void
  select(group: GroupSummary, channelId: string): void
}

type Step = 'draft' | 'link' | 'review' | 'signIn' | 'check' | 'consent'
type Active = () => boolean
type Created = Extract<CreationResult, { state: 'created' }>

function failure(code?: string) {
  return code === 'limit' || code === 'group_limit' ? 'Group limit reached' : 'Could not create this Group. Try again.'
}

export function useGroupCreation({ directory, session, close, select }: CreationProps) {
  const { port } = session
  const [step, setStep] = useState<Step>(session.pending ? 'check' : 'draft')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [candidate, setCandidate] = useState<ServerCandidate>()
  const [server, setServer] = useState<{ host: string; serverHandle: string }>()
  const [draft, setDraft] = useState<GroupCreateRequest>()
  const [confirmed, setConfirmed] = useState<{
    receipt: Created; view: NonNullable<Awaited<ReturnType<typeof verifyCreated>>>
  }>()
  const field = useRef<HTMLInputElement>(null)
  const preparing = useRef<{ id: string; port: CreationSession['port'] }>()
  const generation = useRef(0)
  const running = useRef(false)
  const latest = useRef(directory)
  const waitingForList = useRef<() => void>()
  useLayoutEffect(() => {
    latest.current = directory
    if (directory.current() && directory.status !== 'loading') waitingForList.current?.()
  }, [directory])

  function cancel(explicit = false) {
    ++generation.current
    const preparation = preparing.current
    preparing.current = undefined
    waitingForList.current?.()
    waitingForList.current = undefined
    running.current = false
    if (field.current) field.current.value = ''
    session.clearInput?.()
    // Back and Close can release a preparation while foreground checks block
    // writes. Only its original session gets the cancellation, never a retry.
    if (preparation && (explicit || latest.current.canWrite())) {
      void preparation.port['groups.cancel']({ operationId: preparation.id }).catch(() => {})
    }
  }
  useLayoutEffect(() => () => cancel(), [session])
  useLayoutEffect(() => {
    if (directory.status !== 'ready' || directory.canWrite()) return
    cancel()
    setBusy(false)
    setCandidate(undefined)
    setDraft(undefined)
    setConfirmed(undefined)
    setStep(session.pending ? 'check' : server ? 'link' : 'draft')
    setServer(undefined)
  }, [directory])

  function dismiss() {
    cancel(true)
    close()
  }

  function back(explicit = false) {
    cancel(explicit)
    setError('')
    setBusy(false)
    setCandidate(undefined)
    setDraft(undefined)
    setStep(step === 'review' ? 'link' : 'draft')
  }

  function takeInput() {
    const input = field.current
    if (!input?.value.trim()) {
      input?.focus()
      throw new Error()
    }
    try {
      const handle = port.protectInput(input.value.trim())
      if (!handle) throw new Error()
      return handle
    } finally {
      input.value = ''
    }
  }

  async function run(task: (active: Active) => Promise<void>) {
    if (running.current || !directory.canWrite()) return
    const token = ++generation.current
    const active = () => token === generation.current
    running.current = true
    setBusy(true)
    setError('')
    try {
      await task(active)
    } catch {
      if (!active()) return
      session.clearInput?.()
      if (session.pending) setError('Check the status of your Group before trying again.')
      else if (step === 'link' || step === 'review') setError('Could not verify this server. Check the link and try again.')
      else if (step === 'signIn') setError('Sign-in unavailable. Try again.')
      else setError('Could not prepare your Group. Try again.')
    } finally {
      if (active()) {
        running.current = false
        setBusy(false)
      }
    }
  }

  const review = () => run(async active => {
    const result = await bounded(port['groups.connect']({
      intent: 'create', locator: 'server_link', codeHandle: takeInput(),
    }))
    if (!active()) return
    const host = trustedHost(result)
    if (!directory.canWrite() || !host) {
      setError('Use a verified server link with permission to create Groups.')
      return
    }
    setCandidate({ ...result, host })
    setStep('review')
  })

  const connect = () => run(async active => {
    if (!candidate || !trustedHost(candidate)) return
    const preparation = preparing.current ??= { id: operationId(), port }
    const result = await bounded(port['groups.confirm']({
      operationId: preparation.id, decision: 'connect', candidateId: candidate.candidateId,
    }))
    if (!active()) return
    if (!directory.canWrite() || result.state !== 'ready' || !result.serverHandle) throw new Error()
    preparing.current = undefined
    setServer({ host: candidate.host, serverHandle: result.serverHandle })
    setCandidate(undefined)
    setStep('draft')
  })

  function open(view: NonNullable<Awaited<ReturnType<typeof verifyCreated>>>) {
    if (!view.current()) {
      setStep('check')
      return
    }
    session.pending = undefined
    dismiss()
    select(view.summary, view.channelId)
  }

  async function verify(receipt: Created, active: Active) {
    const view = await verifyCreated(latest.current, receipt, active)
    if (!active()) return
    if (!view?.current()) {
      setError('Your Group is not available yet. Check again to open it.')
      return
    }
    if (session.pending?.request.agentIds?.length && !session.pending.decided) {
      setConfirmed({ receipt, view })
      setStep('consent')
    } else open(view)
  }

  async function submit(request: GroupCreateRequest, active: Active, checking = false) {
    if (!latest.current.canWrite()) throw new Error()
    if (!checking) {
      preparing.current = undefined
      session.pending = { request, host: server?.host }
      setStep('check')
    }
    let result = checking
      ? await bounded(port['groups.status']({ operationId: request.opId }))
      : await bounded(port['groups.create'](request))
    if (!active()) return
    // Never infer permission to replay from a timeout or a missing list row.
    if (checking && result.state === 'retry') {
      if (!directory.canWrite() || session.pending?.request !== request) throw new Error()
      result = await bounded(port['groups.create'](request))
      if (!active()) return
    }
    if (result.state === 'failed') {
      session.pending = undefined
      setStep('draft')
      setError(failure(result.errorCode))
    } else if (result.state === 'created') await verify(result, active)
  }

  const create = (name: string, projectId: string, agents: string[]) => run(async active => {
    const normalized = validName(name)
    if (session.pending || !normalized) return
    const opId = operationId()
    const request: GroupCreateRequest = {
      opId, name: normalized, displayName: port.displayName,
      target: server ? Object.freeze({ serverHandle: server.serverHandle }) : 'hosted',
      ...(projectId ? { projectId } : {}),
      ...(agents.length ? { agentIds: [...agents] } : {}),
    }
    if (request.agentIds) Object.freeze(request.agentIds)
    Object.freeze(request)
    if (!server) {
      preparing.current = { id: opId, port }
      const result = await bounded(port['groups.prepare']({ draftId: opId, target: 'hosted' }))
      if (!active()) return
      if (!directory.canWrite()) throw new Error()
      if (result.state === 'sign_in') {
        setDraft(request)
        setStep('signIn')
        return
      }
      if (result.state !== 'ready') {
        preparing.current = undefined
        setError(failure(result.errorCode))
        return
      }
    }
    await submit(request, active)
  })

  const signIn = (paste: boolean) => run(async active => {
    if (!draft) return
    const result = await bounded(port['groups.confirm']({
      operationId: draft.opId, decision: 'sign_in', ...(paste ? { codeHandle: takeInput() } : {}),
    }))
    if (!active()) return
    if (result.state !== 'ready' || result.serverHandle) throw new Error()
    // The browser can return while foreground identity or list checks are
    // replacing the directory. Keep this run busy and wake it once on commit.
    const view = latest.current
    if (!directory.signInInterrupted?.() && (!view.current() || view.status === 'loading')) {
      try {
        await bounded(new Promise<void>(resolve => { waitingForList.current = resolve }))
      } catch {
        if (active()) {
          back()
          setError('Checking access took too long. Try creating your Group again.')
        }
        return
      }
      if (!active()) return
      waitingForList.current = undefined
    }
    // Only a matching profile, login, capability and choices retain this creation session.
    const fresh = latest.current
    if (!fresh.canWrite() || fresh.session.creation !== session || directory.signInInterrupted?.()) {
      back()
      return
    }
    await submit(draft, active)
  })

  const check = () => run(async active => {
    if (session.pending) await submit(session.pending.request, active, true)
  })

  const consent = (add: boolean) => run(async active => {
    const pending = session.pending
    if (!confirmed || !pending || !confirmed.view.current()) {
      setStep('check')
      return
    }
    if (!add) return open(confirmed.view)
    const result = await bounded(port['groups.confirm']({ operationId: pending.request.opId, decision: 'add_agents' }))
    if (!active()) return
    if (result.state !== 'ready') {
      setError('Your Group is ready. Could not add agents.')
      return
    }
    pending.decided = true
    setStep('check')
    await verify(confirmed.receipt, active)
  })

  return {
    step, error, busy, candidate, server, field, back: () => back(true), dismiss, review, connect, create, signIn, check, consent,
    chooseServer() {
      setServer(undefined)
      setError('')
      setStep('link')
    },
  }
}
