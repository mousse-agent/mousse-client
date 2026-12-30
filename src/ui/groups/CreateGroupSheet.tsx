import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Button, Field, Notice } from '../components/primitives'
import { Sheet } from '../components/Sheet'
import { NAME_REFUSED, operationId, validName, type GroupSummary } from './contract'
import { bounded, trustedHost, verifyCreated, type CreationSession, type GroupCreateRequest, type ServerCandidate, type Usage } from './creation'
import type { Directory } from './useGroups'

type Step =
  | { kind: 'link' }
  | { kind: 'review'; server: ServerCandidate }
  | { kind: 'draft'; target: GroupCreateRequest['target']; host: string }
  | { kind: 'submitted'; request: GroupCreateRequest }

const titles = { link: 'Connect your server', review: 'Confirm your server', draft: 'Create a new Group', submitted: 'Creating your Group' }

export function CreateGroupSheet({ directory, session, close, select }: {
  directory: Directory
  session: CreationSession
  close(): void
  select(group: GroupSummary, channelId: string): void
}) {
  const { port } = session
  const start: Step = port.kind === 'hosted' ? { kind: 'draft', target: 'hosted', host: 'Mousse servers' } : { kind: 'link' }
  const [step, setStep] = useState<Step>(session.pending ? { kind: 'submitted', request: session.pending.request } : start)
  const [name, setName] = useState('')
  const [display, setDisplay] = useState('')
  const [usage, setUsage] = useState<Usage>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const link = useRef<HTMLInputElement>(null)
  const live = useRef(true)
  const blocked = busy || directory.status !== 'ready'
  useLayoutEffect(() => {
    live.current = true
    return () => { live.current = false }
  }, [session])
  useEffect(() => {
    if (port.kind !== 'hosted' || step.kind !== 'draft') return
    let active = true
    void port.usage().then(value => { if (active) setUsage(value) }).catch(() => {})
    return () => { active = false }
  }, [port, step.kind])

  async function run(task: () => Promise<void>) {
    if (blocked || !directory.current()) return
    setBusy(true)
    setError('')
    try {
      await task()
    } catch {
      if (live.current) setError(session.pending ? 'Check the status of your Group before trying again.' : 'Could not verify this server. Check the link and try again.')
    } finally {
      if (live.current) setBusy(false)
    }
  }

  async function submit(request: GroupCreateRequest, cancel = false) {
    session.pending = { request }
    setStep({ kind: 'submitted', request })
    const result = await bounded(cancel && port.kind === 'hosted' ? port['groups.cancel'](request) : port['groups.create'](request))
    if (!live.current || !directory.current()) return
    if (result.state === 'failed') {
      session.pending = undefined
      if (result.errorCode === 'cancelled') return close()
      setStep(start)
      setError(result.errorCode === 'group_limit' ? 'Group limit reached'
        : result.errorCode === 'expired' ? 'Group creation expired. Try again.'
        : result.errorCode === 'not_plus' ? 'Your plan does not include hosted Groups.'
        : result.errorCode === 'invalid_name' ? NAME_REFUSED
        : 'Could not create this Group. Try again.')
    } else if (result.state === 'created') {
      const view = await verifyCreated(directory, result, () => live.current)
      if (!view?.current()) throw new Error()
      session.pending = undefined
      close()
      select(view.summary, view.channelId)
    } else if (result.state === 'cancelling') setError('Cancellation requested. Check status to confirm.')
  }

  const groupName = validName(name, directory.session.longNames)
  const displayName = validName(display, directory.session.longNames)
  const back = () => {
    if (step.kind === 'review' && !busy) setStep({ kind: 'link' })
    else close()
  }
  return (
    <Sheet open title={titles[step.kind]} onClose={close} onBack={back}>
      <div className="mg-sheet mg-stack">
        {step.kind === 'link' && port.kind === 'private' && (
          <form className="mg-stack" autoComplete="off" onSubmit={event => {
            event.preventDefault()
            const value = link.current?.value.trim()
            if (!value || !link.current) return
            link.current.value = ''
            void run(async () => {
              const server = await bounded(port.review(value))
              const host = trustedHost(server)
              if (!host) throw new Error()
              if (live.current && directory.current()) setStep({ kind: 'review', server: { ...server, host } })
            })
          }}>
            <Field label="Server link" hint="Paste the setup link and code from your administrator.">
              <input className="m-input" type="password" ref={link} autoComplete="off" spellCheck={false} disabled={blocked} />
            </Field>
            <Button type="submit" disabled={blocked}>Review server</Button>
          </form>
        )}
        {step.kind === 'review' && port.kind === 'private' && <>
          <strong>{step.server.host}</strong><code>{step.server.fingerprint}</code>
          <Button disabled={blocked} onClick={back}>Back</Button>
          <Button disabled={blocked} onClick={() => void run(async () => {
            const result = await bounded(port.confirm(step.server.candidateId))
            if (result.state !== 'ready' || !result.serverHandle) throw new Error()
            if (live.current && directory.current()) setStep({ kind: 'draft', target: { serverHandle: result.serverHandle }, host: step.server.host })
          })}>Connect</Button>
        </>}
        {step.kind === 'draft' && (
          <form className="mg-stack" onSubmit={event => {
            event.preventDefault()
            if (groupName && displayName) void run(() => submit(Object.freeze({ opId: operationId(), name: groupName, displayName, target: step.target })))
          }}>
            <Field label="Group name"><input className="m-input" value={name} disabled={busy} onChange={e => setName(e.target.value)} /></Field>
            <Field label="Your display name"><input className="m-input" value={display} disabled={busy} onChange={e => setDisplay(e.target.value)} /></Field>
            <p>Messages are stored on {step.host}. Operators can read them.</p>
            {usage && <p>{usage.used} of {usage.limit} hosted Groups used</p>}
            <Button variant="primary" type="submit" disabled={blocked || !groupName || !displayName}>Create Group</Button>
          </form>
        )}
        {step.kind === 'submitted' && <>
          <strong>{step.request.name}</strong>
          <Button disabled={blocked} onClick={() => void run(() => submit(step.request))}>Check status</Button>
          {port.kind === 'hosted' && <Button disabled={blocked} onClick={() => void run(() => submit(step.request, true))}>Cancel creation</Button>}
        </>}
        {busy && <p role="status">Working…</p>}
        {error && <Notice>{error}</Notice>}
        {directory.status === 'failed' && <Button onClick={directory.refresh}>Try loading Groups again</Button>}
      </div>
    </Sheet>
  )
}
